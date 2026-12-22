import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { mkdir, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import path from "node:path";

import { DownloadError } from "./errors.js";
import type { GitHubApi, GitHubContent } from "./github/api.js";
import type { GitHubUrlInfo } from "./github/url.js";

const MAX_CONCURRENCY = 6;
const MAX_DIRECTORY_ENTRIES = 1_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MESSAGE =
  "GitHub API request timed out after 30 seconds while downloading file content. Check your connection and try again.";

export interface DownloadFailure {
  path: string;
  message: string;
}

export interface DownloadProgress {
  total: number;
  completed: number;
  currentFile: string | null;
}

export interface DownloadUi {
  progress?(progress: DownloadProgress): void;
}

export interface DownloadResult {
  downloaded: number;
  failed: DownloadFailure[];
  skipped: number;
  destination: string;
  elapsedMs: number;
}

interface PendingFile {
  relativePath: string;
  url: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

function assertSafeRelativePath(relativePath: string): void {
  const display = JSON.stringify(relativePath);
  if (
    relativePath.length === 0 ||
    relativePath.includes("\\") ||
    relativePath.includes("\0") ||
    relativePath.startsWith("/") ||
    /^[A-Za-z]:/.test(relativePath)
  ) {
    throw new DownloadError(`Unsafe path from GitHub API: ${display}`);
  }
  for (const segment of relativePath.split("/")) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new DownloadError(`Unsafe path from GitHub API: ${display}`);
    }
  }
}

export function safeJoin(root: string, relativePath: string): string {
  assertSafeRelativePath(relativePath);
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, ...relativePath.split("/"));
  const relative = path.relative(resolvedRoot, target);
  if (
    relative.length === 0 ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw new DownloadError(
      `Unsafe path from GitHub API: ${JSON.stringify(relativePath)}`,
    );
  }
  return target;
}

function deriveRelativePath(rootPrefix: string, apiPath: string): string {
  let relative: string;
  if (rootPrefix.length === 0) {
    relative = apiPath;
  } else {
    const prefix = `${rootPrefix}/`;
    if (!apiPath.startsWith(prefix)) {
      throw new DownloadError(
        `GitHub API returned path ${JSON.stringify(apiPath)} outside requested target ${JSON.stringify(rootPrefix)}.`,
      );
    }
    relative = apiPath.slice(prefix.length);
  }
  assertSafeRelativePath(relative);
  return relative;
}

function encodeRepoPath(value: string): string {
  return value
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function contentApiPath(parsed: GitHubUrlInfo, targetPath: string): string {
  const owner = encodeURIComponent(parsed.owner);
  const repo = encodeURIComponent(parsed.repo);
  const suffix = targetPath.length > 0 ? `/${encodeRepoPath(targetPath)}` : "";
  return `/repos/${owner}/${repo}/contents${suffix}?ref=${encodeURIComponent(parsed.branch)}`;
}

function fullTargetPath(parsed: GitHubUrlInfo): string {
  return [parsed.targetPath, parsed.target]
    .filter((part) => part.length > 0)
    .join("/");
}

function hasTrailingSeparator(value: string): boolean {
  return (
    value.endsWith("/") || value.endsWith("\\") || value.endsWith(path.sep)
  );
}

function hasExtension(value: string): boolean {
  return path.extname(value).length > 0;
}

function resolveFileDestination(
  outputPath: string | undefined,
  relativePath: string,
): string {
  if (outputPath === undefined || outputPath.length === 0) {
    return safeJoin(process.cwd(), relativePath);
  }
  if (!hasTrailingSeparator(outputPath) && hasExtension(outputPath)) {
    return path.resolve(outputPath);
  }
  return safeJoin(path.resolve(outputPath), relativePath);
}

async function downloadFile(
  api: GitHubApi,
  url: string,
  destination: string,
): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true });
  const tempPath = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${randomUUID()}.tmp`,
  );
  let clearIdleTimer = (): void => {};
  try {
    const stream = await api.openDownload(url);
    let bytes = 0;
    let idleTimer: NodeJS.Timeout | undefined;
    clearIdleTimer = (): void => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    };
    let limiter: Transform;
    const resetIdleTimer = (): void => {
      clearIdleTimer();
      idleTimer = setTimeout(() => {
        limiter.destroy(new DownloadError(DOWNLOAD_TIMEOUT_MESSAGE));
      }, DOWNLOAD_IDLE_TIMEOUT_MS);
    };
    limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        resetIdleTimer();
        bytes += chunk.length;
        if (bytes > MAX_FILE_BYTES) {
          callback(
            new DownloadError(
              "File exceeds the 100 MB GitHub Contents API limit.",
            ),
          );
          return;
        }
        callback(null, chunk);
      },
      flush(callback) {
        clearIdleTimer();
        callback();
      },
      destroy(error, callback) {
        clearIdleTimer();
        callback(error);
      },
    });
    resetIdleTimer();
    await pipeline(
      Readable.fromWeb(stream as NodeReadableStream<Uint8Array>),
      limiter,
      createWriteStream(tempPath),
    );
    clearIdleTimer();
    await rename(tempPath, destination);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    if (isAbortError(error)) {
      throw new DownloadError(DOWNLOAD_TIMEOUT_MESSAGE);
    }
    throw error;
  } finally {
    clearIdleTimer();
  }
}

export async function downloadTarget(
  api: GitHubApi,
  parsed: GitHubUrlInfo,
  outputPath: string | undefined,
  ui: DownloadUi = {},
): Promise<DownloadResult> {
  const startedAt = performance.now();
  const failures: DownloadFailure[] = [];
  let skipped = 0;
  const targetPath = fullTargetPath(parsed);
  const rootPrefix = parsed.kind === "file" ? parsed.targetPath : targetPath;
  const rootApiPath = contentApiPath(parsed, targetPath);

  if (parsed.kind === "file") {
    const content = await api.getContent(rootApiPath);
    if (Array.isArray(content)) {
      throw new DownloadError(
        `Expected a file but GitHub API returned a directory listing for ${JSON.stringify(targetPath)}.`,
      );
    }
    const relativePath = deriveRelativePath(rootPrefix, content.path);
    const destination = resolveFileDestination(outputPath, relativePath);
    let downloaded = 0;
    ui.progress?.({ total: 1, completed: 0, currentFile: relativePath });
    if (content.size > MAX_FILE_BYTES) {
      failures.push({
        path: relativePath,
        message: `File "${relativePath}" is ${content.size} bytes, exceeding the 100 MB GitHub Contents API limit.`,
      });
    } else {
      try {
        await downloadFile(api, content.url, destination);
        downloaded = 1;
      } catch (error) {
        failures.push({ path: relativePath, message: errorMessage(error) });
      }
    }
    ui.progress?.({ total: 1, completed: 1, currentFile: null });
    return {
      downloaded,
      failed: failures,
      skipped,
      destination,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  }

  const outputDir = path.resolve(
    outputPath === undefined || outputPath.length === 0
      ? process.cwd()
      : outputPath,
  );
  const files: PendingFile[] = [];

  const collectEntries = async (
    entries: GitHubContent[],
    dirLabel: string,
    isRoot: boolean,
  ): Promise<void> => {
    if (entries.length >= MAX_DIRECTORY_ENTRIES) {
      const message = `Directory ${JSON.stringify(dirLabel)} has reached 1,000 entries; GitHub may truncate this listing.`;
      if (isRoot) {
        throw new DownloadError(message);
      }
      failures.push({ path: dirLabel, message });
      return;
    }
    for (const entry of entries) {
      if (entry.type === "dir") {
        if (entry.url.length === 0) {
          skipped += 1;
          continue;
        }
        let relativeDir: string;
        try {
          relativeDir = deriveRelativePath(rootPrefix, entry.path);
        } catch (error) {
          failures.push({ path: entry.path, message: errorMessage(error) });
          continue;
        }
        await collectDirectory(entry.url, relativeDir);
      } else if (entry.type === "file") {
        if (entry.url.length === 0) {
          skipped += 1;
          continue;
        }
        let relativeFile: string;
        try {
          relativeFile = deriveRelativePath(rootPrefix, entry.path);
        } catch (error) {
          failures.push({ path: entry.path, message: errorMessage(error) });
          continue;
        }
        if (entry.size > MAX_FILE_BYTES) {
          failures.push({
            path: relativeFile,
            message: `File "${relativeFile}" is ${entry.size} bytes, exceeding the 100 MB GitHub Contents API limit.`,
          });
          continue;
        }
        files.push({ relativePath: relativeFile, url: entry.url });
      } else {
        skipped += 1;
      }
    }
  };

  const collectDirectory = async (
    url: string,
    relativeDir: string,
  ): Promise<void> => {
    let entries: GitHubContent | GitHubContent[];
    try {
      entries = await api.getContent(url);
    } catch (error) {
      failures.push({ path: relativeDir, message: errorMessage(error) });
      return;
    }
    if (!Array.isArray(entries)) {
      failures.push({
        path: relativeDir,
        message: "Expected a directory listing from GitHub API.",
      });
      return;
    }
    await collectEntries(entries, relativeDir, false);
  };

  const rootContent = await api.getContent(rootApiPath);
  if (!Array.isArray(rootContent)) {
    throw new DownloadError(
      `Expected a directory listing but GitHub API returned a single file for ${JSON.stringify(targetPath || "repository root")}.`,
    );
  }
  await collectEntries(rootContent, targetPath || "repository root", true);

  const total = files.length;
  let downloaded = 0;
  let completed = 0;
  let nextIndex = 0;
  ui.progress?.({ total, completed: 0, currentFile: null });

  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= files.length) {
        return;
      }
      const file = files[index]!;
      ui.progress?.({ total, completed, currentFile: file.relativePath });
      try {
        const destination = safeJoin(outputDir, file.relativePath);
        await downloadFile(api, file.url, destination);
        downloaded += 1;
      } catch (error) {
        failures.push({
          path: file.relativePath,
          message: errorMessage(error),
        });
      }
      completed += 1;
      ui.progress?.({ total, completed, currentFile: file.relativePath });
    }
  };

  const workers = Array.from(
    { length: Math.min(MAX_CONCURRENCY, files.length) },
    () => worker(),
  );
  await Promise.all(workers);
  ui.progress?.({ total, completed, currentFile: null });

  return {
    downloaded,
    failed: failures,
    skipped,
    destination: outputDir,
    elapsedMs: Math.round(performance.now() - startedAt),
  };
}
