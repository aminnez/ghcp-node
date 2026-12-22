import { InvalidGitHubUrlError } from "../errors.js";

export type GitHubTargetKind = "file" | "dir";

export interface GitHubUrlInfo {
  owner: string;
  repo: string;
  branch: string;
  targetPath: string;
  target: string;
  kind: GitHubTargetKind;
}

const INVALID_FORMAT_MESSAGE =
  "Invalid GitHub URL format. Expected format: https://github.com/owner/repo/tree/branch/path";

export function parseGitHubUrl(input: string): GitHubUrlInfo {
  const trimmed = input.trim();
  if (/[\s\\]/.test(trimmed) || /(^|\/)\.\.?(\/|$)/.test(trimmed)) {
    throw new InvalidGitHubUrlError("Not a valid GitHub URL");
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new InvalidGitHubUrlError("Not a valid GitHub URL");
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new InvalidGitHubUrlError("Not a valid GitHub URL");
  }

  const parts = url.pathname.split("/").filter((part) => part.length > 0);
  if (parts.length < 4) {
    throw new InvalidGitHubUrlError(INVALID_FORMAT_MESSAGE);
  }

  const [owner, repo, route, branch, ...pathParts] = parts;
  const kind = route === "tree" ? "dir" : route === "blob" ? "file" : null;
  if (!owner || !repo || !branch || kind === null) {
    throw new InvalidGitHubUrlError(INVALID_FORMAT_MESSAGE);
  }

  const target = pathParts.at(-1) ?? "";
  const targetPath = pathParts.slice(0, -1).join("/");

  return { owner, repo, branch, targetPath, target, kind };
}
