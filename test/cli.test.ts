import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { CliUsageError, parseArgs } from "../src/cli/args.js";
import { main } from "../src/cli/index.js";
import { createUi, type CliUi } from "../src/cli/ui.js";
import type { DownloadResult } from "../src/downloader.js";
import { DownloadError, GitHubApiError } from "../src/errors.js";
import type { FetchLike, GitHubApi } from "../src/github/api.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PACKAGE_VERSION = (
  JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8")) as {
    version: string;
  }
).version;

function memoryStream(): {
  stream: NodeJS.WritableStream;
  text(): string;
} {
  const chunks: string[] = [];
  const stream = {
    write(chunk: string | Uint8Array): boolean {
      chunks.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
      );
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  return {
    stream,
    text: () => chunks.join(""),
  };
}

function fakeUi(): {
  ui: CliUi;
  events: string[];
  closeCount(): number;
  summaryResult(): DownloadResult | undefined;
} {
  const events: string[] = [];
  let closeCalls = 0;
  let lastSummary: DownloadResult | undefined;
  const ui: CliUi = {
    printHelp() {
      events.push("help");
    },
    printVersion(version) {
      events.push(`version:${version}`);
    },
    error(message) {
      events.push(`error:${message}`);
    },
    summary(result) {
      lastSummary = result;
      events.push(`summary:${result.downloaded}:${result.failed.length}`);
    },
    progress(progress) {
      events.push(`progress:${progress.completed}/${progress.total}`);
    },
    close() {
      closeCalls += 1;
    },
  };
  return {
    ui,
    events,
    closeCount: () => closeCalls,
    summaryResult: () => lastSummary,
  };
}

async function makeTempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "ghcp-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function directoryResult(
  overrides: Partial<DownloadResult> = {},
): DownloadResult {
  return {
    downloaded: 2,
    failed: [],
    skipped: 0,
    destination: "/tmp/example",
    elapsedMs: 150,
    ...overrides,
  };
}

function assertNoControlChars(text: string): void {
  assert.doesNotMatch(text, /\u001b/);
  assert.doesNotMatch(text, /[\u0000-\u0008\u000b-\u001f\u007f]/);
}

function fileFetch(
  body: string,
  calls: { url: string; authorization: string | null }[],
): FetchLike {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: input,
      authorization: headers.get("authorization"),
    });
    if (input.includes("/contents/")) {
      return new Response(
        JSON.stringify({
          name: "file.txt",
          path: "file.txt",
          size: body.length,
          url: "https://api.github.com/repos/owner/repo/git/blobs/abc",
          download_url: null,
          type: "file",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(body, { status: 200 });
  };
}

test("parseArgs parses url, output directory, and token in either order", () => {
  assert.deepEqual(
    parseArgs(["https://github.com/o/r/blob/main/a.txt", "out"]),
    { url: "https://github.com/o/r/blob/main/a.txt", outputDir: "out" },
  );
  assert.deepEqual(
    parseArgs([
      "--token",
      "secret",
      "https://github.com/o/r/blob/main/a.txt",
      "out",
    ]),
    {
      url: "https://github.com/o/r/blob/main/a.txt",
      outputDir: "out",
      token: "secret",
    },
  );
  assert.deepEqual(
    parseArgs([
      "https://github.com/o/r/blob/main/a.txt",
      "out",
      "--token",
      "secret",
    ]),
    {
      url: "https://github.com/o/r/blob/main/a.txt",
      outputDir: "out",
      token: "secret",
    },
  );
  assert.deepEqual(
    parseArgs(["https://github.com/o/r/blob/main/a.txt", "--token=secret"]),
    { url: "https://github.com/o/r/blob/main/a.txt", token: "secret" },
  );
  assert.deepEqual(
    parseArgs(["https://github.com/o/r/blob/main/a.txt", "--token="]),
    { url: "https://github.com/o/r/blob/main/a.txt", token: "" },
  );
});

test("parseArgs supports help, version, and the -- terminator", () => {
  assert.deepEqual(parseArgs(["-h"]), { help: true });
  assert.deepEqual(parseArgs(["--help"]), { help: true });
  assert.deepEqual(
    parseArgs(["https://github.com/o/r/blob/main/a.txt", "--help"]),
    {
      help: true,
    },
  );
  assert.deepEqual(parseArgs(["-V"]), { version: true });
  assert.deepEqual(parseArgs(["--version"]), { version: true });
  assert.deepEqual(
    parseArgs(["--", "https://github.com/o/r/blob/main/a.txt", "out"]),
    { url: "https://github.com/o/r/blob/main/a.txt", outputDir: "out" },
  );
  assert.deepEqual(parseArgs(["--", "--help"]), { url: "--help" });
});

test("parseArgs rejects missing URL, extra positionals, and unknown options", () => {
  assert.throws(
    () => parseArgs([]),
    (error: unknown) =>
      error instanceof CliUsageError &&
      error.exitCode === 64 &&
      /GitHub URL is required/.test(error.message),
  );
  assert.throws(
    () => parseArgs(["https://github.com/o/r/blob/main/a.txt", "out", "extra"]),
    (error: unknown) =>
      error instanceof CliUsageError &&
      /Unexpected argument/.test(error.message),
  );
  assert.throws(
    () => parseArgs(["--unknown", "https://github.com/o/r/blob/main/a.txt"]),
    (error: unknown) => error instanceof CliUsageError && error.exitCode === 64,
  );
  assert.throws(
    () => parseArgs(["https://github.com/o/r/blob/main/a.txt", "--token"]),
    (error: unknown) => error instanceof CliUsageError && error.exitCode === 64,
  );
});

test("main handles help, version, no args, and invalid URL with exit codes", async () => {
  {
    const fake = fakeUi();
    assert.equal(await main(["--help"], { ui: fake.ui }), 0);
    assert.deepEqual(fake.events, ["help"]);
    assert.equal(fake.closeCount(), 1);
  }
  {
    const fake = fakeUi();
    assert.equal(await main(["-V"], { ui: fake.ui }), 0);
    assert.deepEqual(fake.events, [`version:${PACKAGE_VERSION}`]);
    assert.equal(fake.closeCount(), 1);
  }
  {
    const fake = fakeUi();
    assert.equal(await main([], { ui: fake.ui }), 64);
    assert.equal(fake.events[0], "error:GitHub URL is required.");
    assert.equal(fake.events[1], "help");
    assert.equal(fake.closeCount(), 1);
  }
  {
    const fake = fakeUi();
    const code = await main(["https://example.com/owner/repo/tree/main"], {
      ui: fake.ui,
    });
    assert.equal(code, 64);
    assert.ok(fake.events.some((event) => event.startsWith("error:")));
    assert.ok(fake.events.includes("help"));
    assert.equal(fake.closeCount(), 1);
  }
});

test("main maps GitHub API errors to exit code 69 and download failures to 1", async (t) => {
  {
    const fake = fakeUi();
    const api: GitHubApi = {
      async getContent() {
        throw new GitHubApiError("GitHub denied access (HTTP 403)", {
          statusCode: 403,
        });
      },
      async openDownload() {
        throw new Error("not called");
      },
    };
    const code = await main(
      ["https://github.com/owner/repo/blob/main/file.txt"],
      { ui: fake.ui, api },
    );
    assert.equal(code, 69);
    assert.ok(
      fake.events.some((event) =>
        event.includes("GitHub denied access (HTTP 403)"),
      ),
    );
    assert.equal(fake.closeCount(), 1);
  }
  {
    const outDir = await makeTempDir(t);
    const fake = fakeUi();
    const api: GitHubApi = {
      async getContent() {
        return {
          name: "file.txt",
          path: "file.txt",
          size: 5,
          url: "https://api.github.com/repos/owner/repo/git/blobs/abc",
          downloadUrl: null,
          type: "file",
        };
      },
      async openDownload() {
        throw new DownloadError("disk full");
      },
    };
    const code = await main(
      ["https://github.com/owner/repo/blob/main/file.txt", outDir],
      { ui: fake.ui, api },
    );
    assert.equal(code, 1);
    assert.ok(fake.events.includes("summary:0:1"));
    assert.equal(fake.summaryResult()?.failed[0]?.message, "disk full");
    assert.equal(fake.closeCount(), 1);
  }
  {
    const outDir = await makeTempDir(t);
    const fake = fakeUi();
    const api: GitHubApi = {
      async getContent() {
        return [
          {
            name: "ok.txt",
            path: "ok.txt",
            size: 2,
            url: "https://api.github.com/ok",
            downloadUrl: null,
            type: "file",
          },
          {
            name: "bad.txt",
            path: "bad.txt",
            size: 3,
            url: "https://api.github.com/bad",
            downloadUrl: null,
            type: "file",
          },
        ];
      },
      async openDownload(url) {
        if (url.endsWith("/bad")) {
          throw new DownloadError("stream failed");
        }
        return new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("ok"));
            controller.close();
          },
        });
      },
    };
    const code = await main(
      ["https://github.com/owner/repo/tree/main", outDir],
      { ui: fake.ui, api },
    );
    assert.equal(code, 1);
    assert.ok(fake.events.includes("summary:1:1"));
    assert.equal(fake.summaryResult()?.failed[0]?.path, "bad.txt");
    assert.equal(fake.closeCount(), 1);
  }
});

test("main prefers --token over GITHUB_TOKEN and downloads a file offline", async (t) => {
  const outDir = await makeTempDir(t);
  const calls: { url: string; authorization: string | null }[] = [];
  const stdout = memoryStream();
  const stderr = memoryStream();
  const ui = createUi({
    stdout: stdout.stream,
    stderr: stderr.stream,
    isTTY: false,
    env: {},
  });
  const code = await main(
    [
      "--token=flag-token",
      "https://github.com/owner/repo/blob/main/file.txt",
      outDir,
    ],
    {
      ui,
      env: { GITHUB_TOKEN: "env-token" },
      fetchImpl: fileFetch("hello", calls),
    },
  );
  assert.equal(code, 0);
  assert.equal(await readFile(path.join(outDir, "file.txt"), "utf8"), "hello");
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.authorization, "Bearer flag-token");
  assert.match(stdout.text(), /✔ Downloaded file\.txt to /);
  assert.match(stderr.text(), /\[1\/1\]/);
  assertNoControlChars(stdout.text());
  assertNoControlChars(stderr.text());
});

test("main falls back to GITHUB_TOKEN when --token is absent", async (t) => {
  const outDir = await makeTempDir(t);
  const calls: { url: string; authorization: string | null }[] = [];
  const fake = fakeUi();
  const api = await main(
    ["https://github.com/owner/repo/blob/main/file.txt", outDir],
    {
      ui: fake.ui,
      env: { GITHUB_TOKEN: "env-token" },
      fetchImpl: fileFetch("world", calls),
    },
  );
  assert.equal(api, 0);
  assert.equal(calls[0]?.authorization, "Bearer env-token");
});

test("non-TTY output is plain and deterministic", () => {
  const outDir = "/tmp/ghcp-cli-out";
  const stdout = memoryStream();
  const stderr = memoryStream();
  const ui = createUi({
    stdout: stdout.stream,
    stderr: stderr.stream,
    isTTY: false,
    env: {},
  });
  ui.printHelp();
  ui.printVersion("1.2.3");
  ui.progress?.({ total: 2, completed: 0, currentFile: "a.txt" });
  ui.progress?.({ total: 2, completed: 1, currentFile: "b.txt" });
  ui.summary(directoryResult({ destination: outDir }));
  ui.error("something failed");
  ui.close();

  assert.match(stdout.text(), /Usage/);
  assert.match(stdout.text(), /^1\.2\.3$/m);
  assert.match(
    stdout.text(),
    /✔ Downloaded 2 files to \/tmp\/ghcp-cli-out in \d+\.\ds/,
  );
  assert.match(stderr.text(), /\[0\/2\] a\.txt/);
  assert.match(stderr.text(), /\[1\/2\] b\.txt/);
  assert.match(stderr.text(), /✘ something failed/);
  assertNoControlChars(stdout.text());
  assertNoControlChars(stderr.text());
});

test("NO_COLOR, TERM=dumb, and CI produce plain output instead of a spinner", () => {
  for (const env of [{ NO_COLOR: "1" }, { TERM: "dumb" }, { CI: "true" }]) {
    const stdout = memoryStream();
    const stderr = memoryStream();
    const ui = createUi({
      stdout: stdout.stream,
      stderr: stderr.stream,
      isTTY: true,
      env,
    });
    ui.progress?.({ total: 1, completed: 0, currentFile: "a.txt" });
    ui.progress?.({ total: 1, completed: 1, currentFile: null });
    ui.summary(directoryResult());
    ui.close();
    assertNoControlChars(stdout.text());
    assertNoControlChars(stderr.text());
    assert.match(stderr.text(), /\[0\/1\] a\.txt/);
    assert.match(stderr.text(), /\[1\/1\] Complete/);
  }
});

test("TTY output renders a spinner and restores the cursor on close", () => {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const ui = createUi({
    stdout: stdout.stream,
    stderr: stderr.stream,
    isTTY: true,
    env: {},
  });
  ui.progress?.({ total: 2, completed: 0, currentFile: "a.txt" });
  assert.match(stderr.text(), /\u001b\[\?25l/);
  assert.match(stderr.text(), /\u001b\[36m/);
  assert.match(stderr.text(), /a\.txt/);
  ui.progress?.({ total: 2, completed: 1, currentFile: "b.txt" });
  assert.match(stderr.text(), /1\/2/);
  ui.close();
  assert.match(stderr.text(), /\u001b\[\?25h/);
  ui.progress?.({ total: 2, completed: 2, currentFile: null });
  assert.doesNotMatch(stderr.text(), /2\/2/);
});

test("summary formats successful single-file and failed downloads", async (t) => {
  const dir = await makeTempDir(t);
  const filePath = path.join(dir, "a.txt");
  await writeFile(filePath, "hello");
  {
    const stdout = memoryStream();
    const stderr = memoryStream();
    const ui = createUi({
      stdout: stdout.stream,
      stderr: stderr.stream,
      isTTY: false,
      env: {},
    });
    ui.summary({
      downloaded: 1,
      failed: [],
      skipped: 0,
      destination: filePath,
      elapsedMs: 150,
    });
    ui.close();
    assert.match(
      stdout.text(),
      /✔ Downloaded a\.txt to .*a\.txt \(5 B, \d+\.\ds\)/,
    );
  }
  {
    const stdout = memoryStream();
    const stderr = memoryStream();
    const ui = createUi({
      stdout: stdout.stream,
      stderr: stderr.stream,
      isTTY: false,
      env: {},
    });
    ui.summary({
      downloaded: 0,
      failed: Array.from({ length: 7 }, (_, index) => ({
        path: `file-${index}.txt`,
        message: "boom",
      })),
      skipped: 1,
      destination: dir,
      elapsedMs: 150,
    });
    ui.close();
    const output = stdout.text();
    assert.match(output, /✘ 7 files failed/);
    assert.match(output, /\.\.\. and 2 more files failed/);
    assert.doesNotMatch(output, /file-5\.txt/);
    assert.match(output, /Skipped 1 unsupported entry\./);
  }
});

function runCliProcess(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", TERM: "dumb" };
  delete env.GITHUB_TOKEN;
  delete env.NO_COLOR;
  return spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(ROOT, "src/cli/index.ts"), ...args],
    { cwd: ROOT, encoding: "utf8", env },
  );
}

test("CLI process handles help, version, no args, and invalid URL", () => {
  {
    const result = runCliProcess(["--help"]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage/);
    assert.match(result.stdout, /Options/);
    assert.match(result.stdout, /Authentication/);
    assert.match(result.stdout, /Examples/);
    assert.equal(result.stderr, "");
    assertNoControlChars(result.stdout);
  }
  {
    const result = runCliProcess(["--version"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), PACKAGE_VERSION);
    assert.equal(result.stderr, "");
  }
  {
    const result = runCliProcess(["-V"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), PACKAGE_VERSION);
  }
  {
    const result = runCliProcess([]);
    assert.equal(result.status, 64);
    assert.match(result.stderr, /GitHub URL is required/);
    assert.match(result.stdout, /Usage/);
  }
  {
    const result = runCliProcess(["https://example.com/owner/repo/tree/main"]);
    assert.equal(result.status, 64);
    assert.match(result.stderr, /Not a valid GitHub URL/);
    assert.match(result.stdout, /Usage/);
    assertNoControlChars(result.stderr);
  }
  {
    const result = runCliProcess(["--bogus"]);
    assert.equal(result.status, 64);
    assert.match(result.stderr, /Unknown option/);
    assert.match(result.stdout, /Usage/);
  }
});
