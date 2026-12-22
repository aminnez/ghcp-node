import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import {
  downloadTarget,
  safeJoin,
  type DownloadProgress,
} from "../src/downloader.js";
import { DownloadError, GitHubApiError } from "../src/errors.js";
import type { GitHubApi, GitHubContent } from "../src/github/api.js";
import { parseGitHubUrl } from "../src/github/url.js";

const MAX_FILE_BYTES = 100 * 1024 * 1024;

async function makeTempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ghcp-downloader-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function failingStream(): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(new TextEncoder().encode("partial"));
        controller.error(new Error("stream failed"));
      }
    },
  });
}

function entry(
  entryPath: string,
  type: string,
  options: { url?: string; size?: number; name?: string } = {},
): GitHubContent {
  const name = options.name ?? entryPath.split("/").at(-1) ?? entryPath;
  const url = options.url ?? `https://api.github.com/contents/${entryPath}`;
  return {
    name,
    path: entryPath,
    size: options.size ?? 0,
    url,
    downloadUrl: null,
    type,
  };
}

function fileEntry(
  entryPath: string,
  options: { url?: string; size?: number; name?: string } = {},
): GitHubContent {
  return entry(entryPath, "file", options);
}

function dirEntry(entryPath: string, url?: string): GitHubContent {
  return entry(entryPath, "dir", { url });
}

interface FakeApi extends GitHubApi {
  contentCalls: string[];
  downloadCalls: string[];
}

function makeApi(
  contents: Record<
    string,
    | GitHubContent
    | GitHubContent[]
    | Error
    | (() => Promise<GitHubContent | GitHubContent[]>)
  >,
  downloads: Record<string, ReadableStream<Uint8Array> | Error>,
): FakeApi {
  const contentCalls: string[] = [];
  const downloadCalls: string[] = [];
  return {
    contentCalls,
    downloadCalls,
    async getContent(contentPath: string) {
      contentCalls.push(contentPath);
      const value = contents[contentPath];
      if (value === undefined) {
        throw new Error(`Unexpected getContent call: ${contentPath}`);
      }
      if (value instanceof Error) {
        throw value;
      }
      return typeof value === "function" ? value() : value;
    },
    async openDownload(url: string) {
      downloadCalls.push(url);
      const value = downloads[url];
      if (value === undefined) {
        throw new Error(`Unexpected openDownload call: ${url}`);
      }
      if (value instanceof Error) {
        throw value;
      }
      return value;
    },
  };
}

test("safeJoin resolves nested paths inside the root", async (t) => {
  const root = await makeTempDir(t);
  assert.equal(safeJoin(root, "a/b/c.txt"), path.join(root, "a", "b", "c.txt"));
});

test("safeJoin rejects absolute paths, traversal, and backslashes", () => {
  const root = path.resolve("/tmp/ghcp-root");
  const badPaths = [
    "",
    "../escape.txt",
    "a/../../escape.txt",
    "a/../b.txt",
    "/etc/passwd",
    "C:/Windows/system.ini",
    "C:relative.txt",
    "a\\b.txt",
    "a//b.txt",
    "a/./b.txt",
    "a\0b.txt",
  ];
  for (const bad of badPaths) {
    assert.throws(
      () => safeJoin(root, bad),
      (error: unknown) => {
        assert.ok(error instanceof DownloadError);
        assert.match(error.message, /Unsafe path from GitHub API/);
        return true;
      },
      `expected rejection for ${JSON.stringify(bad)}`,
    );
  }
});

test("single file defaults to the current directory", async (t) => {
  const dir = await makeTempDir(t);
  const parsed = parseGitHubUrl(
    "https://github.com/owner/repo/blob/main/path/to/file.txt",
  );
  const api = makeApi(
    {
      "/repos/owner/repo/contents/path/to/file.txt?ref=main": fileEntry(
        "path/to/file.txt",
        { url: "https://api.github.com/file-url" },
      ),
    },
    { "https://api.github.com/file-url": streamOf("hello") },
  );
  const previousCwd = process.cwd();
  process.chdir(dir);
  try {
    const result = await downloadTarget(api, parsed, undefined);
    assert.equal(result.downloaded, 1);
    assert.deepEqual(result.failed, []);
    assert.equal(result.skipped, 0);
    assert.equal(
      await realpath(result.destination),
      await realpath(path.join(dir, "file.txt")),
    );
    assert.ok(result.elapsedMs >= 0);
    assert.equal(await readFile(path.join(dir, "file.txt"), "utf8"), "hello");
    assert.deepEqual(api.contentCalls, [
      "/repos/owner/repo/contents/path/to/file.txt?ref=main",
    ]);
    assert.deepEqual(api.downloadCalls, ["https://api.github.com/file-url"]);
  } finally {
    process.chdir(previousCwd);
  }
});

test("single file uses custom filename when output has an extension and no trailing separator", async (t) => {
  const root = await makeTempDir(t);
  const outputPath = path.join(root, "nested", "custom.bin");
  const parsed = parseGitHubUrl(
    "https://github.com/owner/repo/blob/main/dir/source.txt",
  );
  const api = makeApi(
    {
      "/repos/owner/repo/contents/dir/source.txt?ref=main": fileEntry(
        "dir/source.txt",
        { url: "https://api.github.com/source" },
      ),
    },
    { "https://api.github.com/source": streamOf("custom") },
  );

  const result = await downloadTarget(api, parsed, outputPath);
  assert.equal(result.downloaded, 1);
  assert.equal(result.destination, outputPath);
  assert.equal(await readFile(outputPath, "utf8"), "custom");
});

test("single file treats output without an extension or with trailing separator as a directory", async (t) => {
  const root = await makeTempDir(t);
  const parsed = parseGitHubUrl(
    "https://github.com/owner/repo/blob/main/source.txt",
  );

  for (const outputPath of [
    path.join(root, "out"),
    `${path.join(root, "out.with.dot")}${path.sep}`,
  ]) {
    const api = makeApi(
      {
        "/repos/owner/repo/contents/source.txt?ref=main": fileEntry(
          "source.txt",
          { url: "https://api.github.com/source" },
        ),
      },
      { "https://api.github.com/source": streamOf("data") },
    );
    const result = await downloadTarget(api, parsed, outputPath);
    const expected = path.join(path.resolve(outputPath), "source.txt");
    assert.equal(result.destination, expected);
    assert.equal(await readFile(expected, "utf8"), "data");
  }
});

test("single file overwrites an existing destination", async (t) => {
  const root = await makeTempDir(t);
  const outputPath = path.join(root, "out.txt");
  await writeFile(outputPath, "old");
  const parsed = parseGitHubUrl(
    "https://github.com/owner/repo/blob/main/file.txt",
  );
  const api = makeApi(
    {
      "/repos/owner/repo/contents/file.txt?ref=main": fileEntry("file.txt", {
        url: "https://api.github.com/file",
      }),
    },
    { "https://api.github.com/file": streamOf("new") },
  );

  const result = await downloadTarget(api, parsed, outputPath);
  assert.equal(result.downloaded, 1);
  assert.equal(await readFile(outputPath, "utf8"), "new");
});

test("root directory listing uses API paths unchanged and skips unsupported entries", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const api = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": [
        fileEntry("README.md", {
          name: "ignored-display-name.md",
          url: "https://api.github.com/readme",
        }),
        dirEntry("src", "https://api.github.com/src"),
        entry("vendor", "submodule", { url: "https://api.github.com/vendor" }),
        entry("link", "symlink", { url: "https://api.github.com/link" }),
        fileEntry("ghost.txt", { url: "" }),
      ],
      "https://api.github.com/src": [
        fileEntry("src/index.ts", { url: "https://api.github.com/index" }),
        dirEntry("src/lib", "https://api.github.com/lib"),
      ],
      "https://api.github.com/lib": [
        fileEntry("src/lib/a.ts", { url: "https://api.github.com/a" }),
      ],
    },
    {
      "https://api.github.com/readme": streamOf("readme"),
      "https://api.github.com/index": streamOf("index"),
      "https://api.github.com/a": streamOf("a"),
    },
  );

  const result = await downloadTarget(api, parsed, outputDir);
  assert.equal(result.downloaded, 3);
  assert.equal(result.skipped, 3);
  assert.deepEqual(result.failed, []);
  assert.equal(result.destination, outputDir);
  assert.equal(
    await readFile(path.join(outputDir, "README.md"), "utf8"),
    "readme",
  );
  assert.equal(
    await readFile(path.join(outputDir, "src", "index.ts"), "utf8"),
    "index",
  );
  assert.equal(
    await readFile(path.join(outputDir, "src", "lib", "a.ts"), "utf8"),
    "a",
  );
  const topLevel = (await readdir(outputDir)).sort();
  assert.deepEqual(topLevel, ["README.md", "src"]);
});

test("one-file directory downloads the file into the output directory", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main/solo");
  const api = makeApi(
    {
      "/repos/owner/repo/contents/solo?ref=main": [
        fileEntry("solo/only.txt", { url: "https://api.github.com/only" }),
      ],
    },
    { "https://api.github.com/only": streamOf("only") },
  );

  const result = await downloadTarget(api, parsed, outputDir);
  assert.equal(result.downloaded, 1);
  assert.deepEqual(result.failed, []);
  assert.equal(result.skipped, 0);
  assert.equal(result.destination, outputDir);
  assert.equal(
    await readFile(path.join(outputDir, "only.txt"), "utf8"),
    "only",
  );
  assert.deepEqual((await readdir(outputDir)).sort(), ["only.txt"]);
});

test("non-root directory strips the requested target prefix from API paths", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl(
    "https://github.com/owner/repo/tree/main/path/to/dir",
  );
  const api = makeApi(
    {
      "/repos/owner/repo/contents/path/to/dir?ref=main": [
        fileEntry("path/to/dir/a.txt", { url: "https://api.github.com/a" }),
        dirEntry("path/to/dir/sub", "https://api.github.com/sub"),
        fileEntry("path/to/other/bad.txt", {
          url: "https://api.github.com/other",
        }),
      ],
      "https://api.github.com/sub": [
        fileEntry("path/to/dir/sub/b.txt", { url: "https://api.github.com/b" }),
      ],
    },
    {
      "https://api.github.com/a": streamOf("a"),
      "https://api.github.com/b": streamOf("b"),
    },
  );

  const result = await downloadTarget(api, parsed, outputDir);
  assert.equal(result.downloaded, 2);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0]!.message, /outside requested target/);
  assert.equal(await readFile(path.join(outputDir, "a.txt"), "utf8"), "a");
  assert.equal(
    await readFile(path.join(outputDir, "sub", "b.txt"), "utf8"),
    "b",
  );
  assert.deepEqual((await readdir(outputDir)).sort(), ["a.txt", "sub"]);
});

test("directory listing rejects unsafe API paths without writing outside the output root", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const api = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": [
        fileEntry("../escape.txt", { url: "https://api.github.com/escape" }),
        fileEntry("/abs.txt", { url: "https://api.github.com/abs" }),
        fileEntry("dir\\bad.txt", { url: "https://api.github.com/bad" }),
        fileEntry("safe.txt", { url: "https://api.github.com/safe" }),
      ],
    },
    { "https://api.github.com/safe": streamOf("safe") },
  );

  const result = await downloadTarget(api, parsed, outputDir);
  assert.equal(result.downloaded, 1);
  assert.equal(result.failed.length, 3);
  for (const failure of result.failed) {
    assert.match(failure.message, /Unsafe path from GitHub API/);
  }
  assert.deepEqual(api.downloadCalls, ["https://api.github.com/safe"]);
  assert.equal(
    await readFile(path.join(outputDir, "safe.txt"), "utf8"),
    "safe",
  );
  assert.deepEqual((await readdir(outputDir)).sort(), ["safe.txt"]);
  await assert.rejects(readFile(path.join(root, "escape.txt"), "utf8"), {
    code: "ENOENT",
  });
});

test("directory traversal continues after a subdirectory failure", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const api = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": [
        fileEntry("ok.txt", { url: "https://api.github.com/ok" }),
        dirEntry("bad", "https://api.github.com/bad-dir"),
      ],
      "https://api.github.com/bad-dir": new Error("directory failed"),
    },
    { "https://api.github.com/ok": streamOf("ok") },
  );

  const result = await downloadTarget(api, parsed, outputDir);
  assert.equal(result.downloaded, 1);
  assert.deepEqual(result.failed, [
    { path: "bad", message: "directory failed" },
  ]);
  assert.equal(await readFile(path.join(outputDir, "ok.txt"), "utf8"), "ok");
});

test("directory listing that reaches 1,000 entries fails clearly", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const thousand = Array.from({ length: 1000 }, (_, index) =>
    fileEntry(`f${index}.txt`),
  );

  const rootApi = makeApi(
    { "/repos/owner/repo/contents?ref=main": thousand },
    {},
  );
  await assert.rejects(downloadTarget(rootApi, parsed, outputDir), (error) => {
    assert.ok(error instanceof DownloadError);
    assert.match(error.message, /1,000 entries/);
    return true;
  });

  const nestedApi = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": [
        fileEntry("ok.txt", { url: "https://api.github.com/ok" }),
        dirEntry("flat", "https://api.github.com/flat"),
      ],
      "https://api.github.com/flat": thousand.map((item, index) =>
        fileEntry(`flat/f${index}.txt`, {
          url: `https://api.github.com/f${index}`,
        }),
      ),
    },
    { "https://api.github.com/ok": streamOf("ok") },
  );
  const nestedResult = await downloadTarget(nestedApi, parsed, outputDir);
  assert.equal(nestedResult.downloaded, 1);
  assert.equal(nestedResult.failed.length, 1);
  assert.equal(nestedResult.failed[0]!.path, "flat");
  assert.match(nestedResult.failed[0]!.message, /1,000 entries/);
});

test("files over the 100 MB Contents API limit fail without downloading", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsedDir = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const api = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": [
        fileEntry("large.bin", {
          url: "https://api.github.com/large",
          size: MAX_FILE_BYTES + 1,
        }),
        fileEntry("small.txt", { url: "https://api.github.com/small" }),
      ],
    },
    { "https://api.github.com/small": streamOf("small") },
  );
  const dirResult = await downloadTarget(api, parsedDir, outputDir);
  assert.equal(dirResult.downloaded, 1);
  assert.equal(dirResult.failed.length, 1);
  assert.equal(dirResult.failed[0]!.path, "large.bin");
  assert.match(dirResult.failed[0]!.message, /100 MB/);
  assert.deepEqual(api.downloadCalls, ["https://api.github.com/small"]);

  const parsedFile = parseGitHubUrl(
    "https://github.com/owner/repo/blob/main/large.bin",
  );
  const fileApi = makeApi(
    {
      "/repos/owner/repo/contents/large.bin?ref=main": fileEntry("large.bin", {
        url: "https://api.github.com/large",
        size: MAX_FILE_BYTES + 1,
      }),
    },
    {},
  );
  const fileResult = await downloadTarget(fileApi, parsedFile, outputDir);
  assert.equal(fileResult.downloaded, 0);
  assert.equal(fileResult.failed.length, 1);
  assert.match(fileResult.failed[0]!.message, /100 MB/);
  assert.deepEqual(fileApi.downloadCalls, []);
});

test("stream failure cleans up temp files and preserves an existing destination", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  await mkdir(outputDir, { recursive: true });
  await writeFile(path.join(outputDir, "broken.txt"), "old");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const api = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": [
        fileEntry("broken.txt", { url: "https://api.github.com/broken" }),
        fileEntry("fine.txt", { url: "https://api.github.com/fine" }),
      ],
    },
    {
      "https://api.github.com/broken": failingStream(),
      "https://api.github.com/fine": streamOf("fine"),
    },
  );

  const result = await downloadTarget(api, parsed, outputDir);
  assert.equal(result.downloaded, 1);
  assert.equal(result.failed.length, 1);
  assert.deepEqual(result.failed[0]!.path, "broken.txt");
  assert.match(result.failed[0]!.message, /stream failed/);
  assert.equal(
    await readFile(path.join(outputDir, "broken.txt"), "utf8"),
    "old",
  );
  assert.equal(
    await readFile(path.join(outputDir, "fine.txt"), "utf8"),
    "fine",
  );
  assert.deepEqual((await readdir(outputDir)).sort(), [
    "broken.txt",
    "fine.txt",
  ]);
});

test("maps streaming TimeoutError to an actionable timeout message", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  let sent = false;
  const timeoutStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(new TextEncoder().encode("chunk"));
        return;
      }
      controller.error(
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
      );
    },
  });
  const api = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": [
        fileEntry("stalled.txt", { url: "https://api.github.com/stalled" }),
      ],
    },
    { "https://api.github.com/stalled": timeoutStream },
  );

  const result = await downloadTarget(api, parsed, outputDir);
  assert.equal(result.downloaded, 0);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0]!.path, "stalled.txt");
  assert.match(result.failed[0]!.message, /timed out after 30 seconds/i);
  assert.match(result.failed[0]!.message, /Check your connection/i);
  assert.equal(
    result.failed[0]!.message.includes("The operation was aborted"),
    false,
  );
  assert.deepEqual(await readdir(outputDir), []);
});

test("downloads run with a fixed concurrency of six and report progress", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const files = Array.from({ length: 12 }, (_, index) =>
    fileEntry(`f${index}.txt`, { url: `https://api.github.com/${index}` }),
  );
  let active = 0;
  let maxActive = 0;
  const downloaded: string[] = [];
  const progress: DownloadProgress[] = [];
  const api: GitHubApi = {
    async getContent() {
      return files;
    },
    async openDownload(url: string) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      const id = url.split("/").at(-1)!;
      downloaded.push(id);
      return streamOf(`data-${id}`);
    },
  };

  const result = await downloadTarget(api, parsed, outputDir, {
    progress(update) {
      progress.push(update);
    },
  });
  assert.equal(result.downloaded, 12);
  assert.deepEqual(result.failed, []);
  assert.equal(maxActive, 6);
  assert.equal(progress[0]!.total, 12);
  assert.equal(progress[0]!.completed, 0);
  assert.equal(progress.at(-1)!.completed, 12);
  assert.equal(progress.at(-1)!.currentFile, null);
  assert.equal(downloaded.length, 12);
  for (let index = 0; index < 12; index += 1) {
    assert.equal(
      await readFile(path.join(outputDir, `f${index}.txt`), "utf8"),
      `data-${index}`,
    );
  }
});

test("root API errors propagate and empty directories return a clean result", async (t) => {
  const root = await makeTempDir(t);
  const outputDir = path.join(root, "out");
  const parsed = parseGitHubUrl("https://github.com/owner/repo/tree/main");
  const failingApi = makeApi(
    {
      "/repos/owner/repo/contents?ref=main": new GitHubApiError("not found", {
        statusCode: 404,
      }),
    },
    {},
  );
  await assert.rejects(
    downloadTarget(failingApi, parsed, outputDir),
    (error: unknown) => {
      assert.ok(error instanceof GitHubApiError);
      assert.equal(error.statusCode, 404);
      return true;
    },
  );

  const emptyApi = makeApi({ "/repos/owner/repo/contents?ref=main": [] }, {});
  const result = await downloadTarget(emptyApi, parsed, outputDir);
  assert.equal(result.downloaded, 0);
  assert.deepEqual(result.failed, []);
  assert.equal(result.skipped, 0);
  assert.equal(result.destination, outputDir);
});
