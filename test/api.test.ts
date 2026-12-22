import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DownloadError,
  exitCodeForError,
  GitHubApiError,
  InvalidGitHubUrlError,
} from "../src/errors.js";
import { createGitHubApi, type FetchLike } from "../src/github/api.js";

const TEST_TOKEN = "test_token_secret";
const API_VERSION = "2022-11-28";
const PACKAGE_VERSION = (
  JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as {
    version: string;
  }
).version;

const FILE_JSON = {
  name: "example.txt",
  path: "path/to/example.txt",
  size: 1024,
  url: "https://api.github.com/repos/owner/repo/contents/path/to/example.txt?ref=main",
  download_url:
    "https://raw.githubusercontent.com/owner/repo/main/path/to/example.txt",
  type: "file",
};

const DIRECTORY_JSON = [
  {
    name: "file1.txt",
    path: "dir1/file1.txt",
    type: "file",
    download_url:
      "https://raw.githubusercontent.com/owner/repo/main/dir1/file1.txt",
    size: 10,
    url: "https://api.github.com/repos/owner/repo/contents/dir1/file1.txt?ref=main",
  },
  {
    name: "nested",
    path: "dir1/nested",
    type: "dir",
    url: "https://api.github.com/repos/owner/repo/contents/dir1/nested?ref=main",
    size: 0,
    download_url: null,
  },
  {
    name: "submodule",
    path: "dir1/submodule",
    type: "submodule",
    url: "https://api.github.com/repos/owner/repo/contents/dir1/submodule?ref=main",
  },
];

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(
  handler: (
    url: string,
    init: RequestInit | undefined,
  ) => Response | Promise<Response>,
): { fetchImpl: FetchLike; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return await handler(url, init);
  };
  return { fetchImpl, calls };
}

function header(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

async function captureApiError(
  promise: Promise<unknown>,
): Promise<GitHubApiError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof GitHubApiError);
    return error;
  }
  assert.fail("Expected GitHub API request to fail");
}

test("getContent returns a single file model from an object response", async () => {
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse(FILE_JSON));
  const api = createGitHubApi({
    token: TEST_TOKEN,
    version: "1.2.3",
    fetchImpl,
  });

  const content = await api.getContent(FILE_JSON.url);

  assert.equal(Array.isArray(content), false);
  assert.deepEqual(content, {
    name: "example.txt",
    path: "path/to/example.txt",
    size: 1024,
    url: FILE_JSON.url,
    downloadUrl: FILE_JSON.download_url,
    type: "file",
  });

  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.url, FILE_JSON.url);
  assert.equal(call.init?.method, "GET");
  assert.equal(header(call.init, "accept"), "application/vnd.github+json");
  assert.equal(header(call.init, "user-agent"), "ghcp/1.2.3");
  assert.equal(header(call.init, "x-github-api-version"), API_VERSION);
  assert.equal(header(call.init, "authorization"), `Bearer ${TEST_TOKEN}`);
  assert.ok(call.init?.signal instanceof AbortSignal);
});

test("getContent returns a directory listing array and tolerates sparse entries", async () => {
  const { fetchImpl } = fakeFetch(() => jsonResponse(DIRECTORY_JSON));
  const api = createGitHubApi({ version: "1.2.3", fetchImpl });

  const content = await api.getContent(
    "https://api.github.com/repos/owner/repo/contents/dir1?ref=main",
  );

  assert.ok(Array.isArray(content));
  assert.deepEqual(content, [
    {
      name: "file1.txt",
      path: "dir1/file1.txt",
      size: 10,
      url: DIRECTORY_JSON[0]!.url,
      downloadUrl: DIRECTORY_JSON[0]!.download_url,
      type: "file",
    },
    {
      name: "nested",
      path: "dir1/nested",
      size: 0,
      url: DIRECTORY_JSON[1]!.url,
      downloadUrl: null,
      type: "dir",
    },
    {
      name: "submodule",
      path: "dir1/submodule",
      size: 0,
      url: DIRECTORY_JSON[2]!.url,
      downloadUrl: null,
      type: "submodule",
    },
  ]);
});

test("getContent returns an empty array for an empty directory", async () => {
  const { fetchImpl } = fakeFetch(() => jsonResponse([]));
  const api = createGitHubApi({ version: "1.2.3", fetchImpl });

  const content = await api.getContent(
    "/repos/owner/repo/contents/empty?ref=main",
  );

  assert.deepEqual(content, []);
});

test("getContent accepts an API path and omits auth without a token", async () => {
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse([]));
  const api = createGitHubApi({ version: "1.2.3", fetchImpl });

  await api.getContent("/repos/owner/repo/contents/dir1?ref=main");

  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(
    call.url,
    "https://api.github.com/repos/owner/repo/contents/dir1?ref=main",
  );
  assert.equal(header(call.init, "accept"), "application/vnd.github+json");
  assert.equal(header(call.init, "user-agent"), "ghcp/1.2.3");
  assert.equal(header(call.init, "x-github-api-version"), API_VERSION);
  assert.equal(header(call.init, "authorization"), null);
});

test("getContent treats a blank token as absent", async () => {
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse([]));
  const api = createGitHubApi({ token: "   ", version: "1.2.3", fetchImpl });

  await api.getContent("/repos/owner/repo/contents/file.txt");

  assert.equal(header(calls[0]!.init, "authorization"), null);
});

test("createGitHubApi defaults User-Agent version to package.json", async () => {
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse([]));
  const api = createGitHubApi({ fetchImpl });

  await api.getContent("/repos/owner/repo/contents/file.txt");

  assert.equal(header(calls[0]!.init, "user-agent"), `ghcp/${PACKAGE_VERSION}`);
});

test("getContent refuses non-GitHub API URLs without calling fetch", async () => {
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse(FILE_JSON));
  const api = createGitHubApi({
    token: TEST_TOKEN,
    version: "1.2.3",
    fetchImpl,
  });

  const error = await captureApiError(
    api.getContent("https://evil.example/repos/owner/repo/contents/file.txt"),
  );

  assert.match(error.message, /non-GitHub API URL/);
  assert.equal(error.message.includes(TEST_TOKEN), false);
  assert.equal(calls.length, 0);
});

test("openDownload requests raw media from the content API URL", async () => {
  const rawBytes = new Uint8Array([0, 1, 2, 255]);
  const { fetchImpl, calls } = fakeFetch(
    () => new Response(rawBytes, { status: 200 }),
  );
  const api = createGitHubApi({
    token: TEST_TOKEN,
    version: "1.2.3",
    fetchImpl,
  });

  const stream = await api.openDownload(FILE_JSON.url);
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());

  assert.deepEqual(Array.from(bytes), Array.from(rawBytes));
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.url, FILE_JSON.url);
  assert.equal(call.init?.method, "GET");
  assert.equal(header(call.init, "accept"), "application/vnd.github.raw+json");
  assert.equal(header(call.init, "user-agent"), "ghcp/1.2.3");
  assert.equal(header(call.init, "x-github-api-version"), API_VERSION);
  assert.equal(header(call.init, "authorization"), `Bearer ${TEST_TOKEN}`);
});

test("openDownload refuses download_url and never sends credentials", async () => {
  const { fetchImpl, calls } = fakeFetch(
    () => new Response("should not be fetched"),
  );
  const api = createGitHubApi({
    token: TEST_TOKEN,
    version: "1.2.3",
    fetchImpl,
  });

  const error = await captureApiError(
    api.openDownload(FILE_JSON.download_url!),
  );

  assert.match(error.message, /non-GitHub API URL/);
  assert.equal(error.message.includes(TEST_TOKEN), false);
  assert.equal(calls.length, 0);
});

test("openDownload omits auth without a token", async () => {
  const { fetchImpl, calls } = fakeFetch(() => new Response("ok"));
  const api = createGitHubApi({ version: "1.2.3", fetchImpl });

  await api.openDownload(FILE_JSON.url);

  assert.equal(
    header(calls[0]!.init, "accept"),
    "application/vnd.github.raw+json",
  );
  assert.equal(header(calls[0]!.init, "authorization"), null);
});

async function getContentError(
  response: Response,
  token: string | undefined = TEST_TOKEN,
): Promise<GitHubApiError> {
  const { fetchImpl } = fakeFetch(() => response);
  const api = createGitHubApi({ token, version: "1.2.3", fetchImpl });
  return captureApiError(api.getContent(FILE_JSON.url));
}

test("maps 401 responses to an actionable auth error and redacts the token", async () => {
  const error = await getContentError(
    jsonResponse({ message: `Bad credentials for ${TEST_TOKEN}` }, 401),
  );

  assert.equal(error.statusCode, 401);
  assert.match(error.message, /authentication failed/i);
  assert.match(error.message, /401/);
  assert.match(error.message, /token/i);
  assert.equal(error.message.includes(TEST_TOKEN), false);
  assert.match(error.message, /\[REDACTED\]/);
});

test("maps non-rate-limit 403 responses", async () => {
  const error = await getContentError(
    jsonResponse(
      { message: "Resource not accessible by personal access token" },
      403,
    ),
  );

  assert.equal(error.statusCode, 403);
  assert.match(error.message, /denied access/i);
  assert.match(error.message, /403/);
  assert.match(error.message, /permission/i);
});

test("maps 403 rate limits using rate-limit headers", async () => {
  const resetEpoch = 1_766_400_000;
  const error = await getContentError(
    jsonResponse({ message: "API rate limit exceeded" }, 403, {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(resetEpoch),
    }),
  );

  assert.equal(error.statusCode, 403);
  assert.match(error.message, /rate limit/i);
  assert.ok(error.message.includes(new Date(resetEpoch * 1000).toISOString()));
});

test("maps 429 rate limits using retry-after", async () => {
  const error = await getContentError(
    jsonResponse({ message: "Slow down" }, 429, { "retry-after": "30" }),
  );

  assert.equal(error.statusCode, 429);
  assert.match(error.message, /rate limit/i);
  assert.match(error.message, /30 seconds/);
});

test("maps 404 responses with path and token guidance", async () => {
  const error = await getContentError(
    jsonResponse({ message: "Not Found" }, 404),
  );

  assert.equal(error.statusCode, 404);
  assert.match(error.message, /not found/i);
  assert.match(error.message, /404/);
  assert.match(error.message, /branch/);
  assert.match(error.message, /token/);
});

test("maps 500 responses to a server error", async () => {
  const error = await getContentError(
    new Response("Internal Server Error", { status: 500 }),
  );

  assert.equal(error.statusCode, 500);
  assert.match(error.message, /server error/i);
  assert.match(error.message, /500/);
});

test("maps network failures and redacts tokens from details", async () => {
  const { fetchImpl } = fakeFetch(() => {
    throw new TypeError(`fetch failed for ${TEST_TOKEN}`);
  });
  const api = createGitHubApi({
    token: TEST_TOKEN,
    version: "1.2.3",
    fetchImpl,
  });

  const error = await captureApiError(api.getContent(FILE_JSON.url));

  assert.equal(error.statusCode, undefined);
  assert.match(error.message, /network error/i);
  assert.match(error.message, /fetch failed/);
  assert.equal(error.message.includes(TEST_TOKEN), false);
  assert.match(error.message, /\[REDACTED\]/);
});

test("maps timeout failures to an actionable message", async () => {
  const { fetchImpl } = fakeFetch(() => {
    throw new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
  });
  const api = createGitHubApi({ version: "1.2.3", fetchImpl });

  const error = await captureApiError(api.getContent(FILE_JSON.url));

  assert.equal(error.statusCode, undefined);
  assert.match(error.message, /timed out after 30 seconds/i);
});

test("maps invalid JSON responses to a parse error", async () => {
  const error = await getContentError(
    new Response("not json", { status: 200 }),
  );

  assert.equal(error.statusCode, 200);
  assert.match(error.message, /parse.*JSON/i);
});

test("rejects unexpected JSON response shapes", async () => {
  const error = await getContentError(jsonResponse("unexpected"));

  assert.match(error.message, /unexpected/i);
  assert.match(error.message, /object or directory array/i);
});

test("rejects malformed content entries", async () => {
  const error = await getContentError(jsonResponse([{ name: "file.txt" }]));

  assert.match(error.message, /invalid GitHub API response/i);
  assert.match(error.message, /"path"/);
});

test("maps openDownload HTTP failures", async () => {
  const { fetchImpl } = fakeFetch(() =>
    jsonResponse({ message: "Not Found" }, 404),
  );
  const api = createGitHubApi({ version: "1.2.3", fetchImpl });

  const error = await captureApiError(api.openDownload(FILE_JSON.url));

  assert.equal(error.statusCode, 404);
  assert.match(error.message, /not found/i);
  assert.match(error.message, /404/);
});

test("classifies domain errors for CLI exit codes", () => {
  assert.equal(exitCodeForError(new InvalidGitHubUrlError("bad URL")), 64);
  assert.equal(
    exitCodeForError(new GitHubApiError("bad response", { statusCode: 404 })),
    69,
  );
  assert.equal(exitCodeForError(new DownloadError("write failed")), 1);
  assert.equal(exitCodeForError(new Error("unknown")), 1);
});
