export class InvalidGitHubUrlError extends Error {
  readonly exitCode = 64;

  constructor(message: string) {
    super(message);
    this.name = "InvalidGitHubUrlError";
  }
}

export interface GitHubApiErrorOptions {
  statusCode?: number;
}

export class GitHubApiError extends Error {
  readonly exitCode = 69;
  readonly statusCode?: number;

  constructor(message: string, options: GitHubApiErrorOptions = {}) {
    super(message);
    this.name = "GitHubApiError";
    this.statusCode = options.statusCode;
  }
}

export class DownloadError extends Error {
  readonly exitCode = 1;

  constructor(message: string) {
    super(message);
    this.name = "DownloadError";
  }
}

export function exitCodeForError(error: unknown): number {
  if (
    error instanceof InvalidGitHubUrlError ||
    error instanceof GitHubApiError ||
    error instanceof DownloadError
  ) {
    return error.exitCode;
  }
  return 1;
}
