import assert from "node:assert/strict";
import test from "node:test";

import { InvalidGitHubUrlError } from "../src/errors.js";
import { parseGitHubUrl } from "../src/github/url.js";

const INVALID_FORMAT =
  "Invalid GitHub URL format. Expected format: https://github.com/owner/repo/tree/branch/path";

function assertInvalidUrl(input: string, expectedMessage: string): void {
  assert.throws(
    () => parseGitHubUrl(input),
    (error: unknown) => {
      assert.ok(error instanceof InvalidGitHubUrlError);
      assert.equal(error.message, expectedMessage);
      return true;
    },
  );
}

test("parses a standard tree URL with a path", () => {
  const info = parseGitHubUrl(
    "https://github.com/owner/repo/tree/main/path/to/target",
  );

  assert.deepEqual(info, {
    owner: "owner",
    repo: "repo",
    branch: "main",
    targetPath: "path/to",
    target: "target",
    kind: "dir",
  });
});

test("parses a blob URL as a file", () => {
  const info = parseGitHubUrl(
    "https://github.com/owner/repo/blob/main/path/to/file.txt",
  );

  assert.deepEqual(info, {
    owner: "owner",
    repo: "repo",
    branch: "main",
    targetPath: "path/to",
    target: "file.txt",
    kind: "file",
  });
});

test("parses a repository root URL with no path", () => {
  const info = parseGitHubUrl("https://github.com/owner/repo/tree/main");

  assert.deepEqual(info, {
    owner: "owner",
    repo: "repo",
    branch: "main",
    targetPath: "",
    target: "",
    kind: "dir",
  });
});

test("trims surrounding whitespace and trailing slashes", () => {
  const trimmed = parseGitHubUrl(
    "  https://github.com/owner/repo/tree/main/path  ",
  );
  const trailing = parseGitHubUrl(
    "https://github.com/owner/repo/tree/main/path/",
  );

  assert.equal(trimmed.target, "path");
  assert.equal(trimmed.targetPath, "");
  assert.deepEqual(trailing, trimmed);
});

test("rejects non-GitHub URLs with the Dart-compatible message", () => {
  assertInvalidUrl(
    "https://gitlab.com/owner/repo/tree/main/path",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "https://www.github.com/owner/repo/tree/main/path",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "https://github.com.evil.example/owner/repo/tree/main/path",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "http://github.com/owner/repo/tree/main/path",
    "Not a valid GitHub URL",
  );
});

test("rejects invalid GitHub URL shapes", () => {
  assertInvalidUrl("https://github.com/owner", INVALID_FORMAT);
  assertInvalidUrl("https://github.com/owner/repo/tree", INVALID_FORMAT);
  assertInvalidUrl("https://github.com/owner/repo/issues/main", INVALID_FORMAT);
});

test("rejects malformed URLs and extra URL components", () => {
  assertInvalidUrl("", "Not a valid GitHub URL");
  assertInvalidUrl("not a url", "Not a valid GitHub URL");
  assertInvalidUrl(
    "https://github.com/owner/repo/tree/main/file name.txt",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "https://github.com/owner/repo/tree/main/path?ref=main",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "https://github.com/owner/repo/tree/main/path#section",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "https://u:p@github.com/owner/repo/tree/main/path",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "https://github.com:8443/owner/repo/tree/main/path",
    "Not a valid GitHub URL",
  );
});

test("rejects dot segments and backslashes", () => {
  assertInvalidUrl(
    "https://github.com/owner/repo/tree/main/../secret",
    "Not a valid GitHub URL",
  );
  assertInvalidUrl(
    "https://github.com/owner/repo/tree/main/path\\file",
    "Not a valid GitHub URL",
  );
});
