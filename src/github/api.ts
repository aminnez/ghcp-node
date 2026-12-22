import { GitHubApiError } from "../errors.js";
import { packageVersion } from "../version.js";

const API_ORIGIN = "https://api.github.com";
const JSON_ACCEPT = "application/vnd.github+json";
const RAW_ACCEPT = "application/vnd.github.raw+json";
const REQUEST_TIMEOUT_MS = 30_000;
const GITHUB_API_VERSION = "2022-11-28";

export interface GitHubContent {
  name: string;
  path: string;
  size: number;
  url: string;
  downloadUrl: string | null;
  type: string;
}

export interface GitHubApi {
  getContent(path: string): Promise<GitHubContent | GitHubContent[]>;
  openDownload(url: string): Promise<ReadableStream<Uint8Array>>;
}

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface CreateGitHubApiOptions {
  token?: string;
  version?: string;
  fetchImpl?: FetchLike;
}

function normalizeToken(token: string | undefined): string | undefined {
  if (token === undefined) {
    return undefined;
  }
  const trimmed = token.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function redact(text: string, token: string | undefined): string {
  if (!token) {
    return text;
  }
  return text.split(token).join("[REDACTED]");
}

function resolveApiUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value, API_ORIGIN);
  } catch {
    throw new GitHubApiError("Invalid GitHub API URL.");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "api.github.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== ""
  ) {
    throw new GitHubApiError(
      "Refusing to request a non-GitHub API URL (expected https://api.github.com).",
    );
  }
  return url;
}

function requestHeaders(
  accept: string,
  token: string | undefined,
  version: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    "User-Agent": `ghcp/${version}`,
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

function networkError(
  error: unknown,
  token: string | undefined,
  action: string,
): GitHubApiError {
  if (isAbortError(error)) {
    return new GitHubApiError(
      `GitHub API request timed out after 30 seconds while ${action}. Check your connection and try again.`,
    );
  }
  const detail = error instanceof Error ? error.message : String(error);
  const safeDetail = redact(detail, token).replace(/\.$/, "");
  return new GitHubApiError(
    `Network error while ${action}: ${safeDetail || "request failed"}. Check your connection and try again.`,
  );
}

async function request(
  url: URL,
  accept: string,
  token: string | undefined,
  version: string,
  fetchImpl: FetchLike,
  action: string,
  bodyTimeout: boolean,
): Promise<Response> {
  let response: Response;
  let timer: NodeJS.Timeout | undefined;
  let signal: AbortSignal;
  if (bodyTimeout) {
    signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  } else {
    const controller = new AbortController();
    timer = setTimeout(() => {
      controller.abort(
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
      );
    }, REQUEST_TIMEOUT_MS);
    signal = controller.signal;
  }
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: requestHeaders(accept, token, version),
      signal,
    });
  } catch (error) {
    throw networkError(error, token, action);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
  if (!response.ok) {
    throw await responseError(response, token, action);
  }
  return response;
}

async function readApiMessage(response: Response): Promise<string | undefined> {
  try {
    const text = await response.text();
    if (!text) {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        "message" in parsed &&
        typeof parsed.message === "string"
      ) {
        const message = parsed.message.replace(/\s+/g, " ").trim();
        return message.length > 0 ? message.slice(0, 200) : undefined;
      }
    } catch {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isRateLimited(
  response: Response,
  apiMessage: string | undefined,
): boolean {
  if (response.status === 429) {
    return true;
  }
  if (response.status !== 403) {
    return false;
  }
  return (
    response.headers.get("x-ratelimit-remaining") === "0" ||
    response.headers.has("retry-after") ||
    (apiMessage !== undefined && /rate limit/i.test(apiMessage))
  );
}

function rateLimitMessage(
  status: number,
  response: Response,
  action: string,
): string {
  const base = `GitHub API rate limit exceeded (HTTP ${status}) while ${action}.`;
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return `${base} Try again in ${Math.ceil(seconds)} seconds or use a GitHub token with remaining quota.`;
    }
  }
  const reset = response.headers.get("x-ratelimit-reset");
  if (reset !== null) {
    const epoch = Number(reset);
    if (Number.isFinite(epoch) && epoch > 0) {
      const when = new Date(epoch * 1000).toISOString();
      return `${base} Try again after ${when} or use a GitHub token with remaining quota.`;
    }
  }
  return `${base} Try again later or use a GitHub token with remaining quota.`;
}

async function responseError(
  response: Response,
  token: string | undefined,
  action: string,
): Promise<GitHubApiError> {
  const status = response.status;
  const rawApiMessage = await readApiMessage(response);
  const apiMessage = rawApiMessage ? redact(rawApiMessage, token) : undefined;
  const suffix = apiMessage ? ` GitHub says: ${apiMessage}` : "";

  if (isRateLimited(response, rawApiMessage)) {
    return new GitHubApiError(rateLimitMessage(status, response, action), {
      statusCode: status,
    });
  }
  if (status === 401) {
    return new GitHubApiError(
      `GitHub authentication failed (HTTP 401) while ${action}. Check that your token is valid and not expired.${suffix}`,
      { statusCode: status },
    );
  }
  if (status === 403) {
    return new GitHubApiError(
      `GitHub denied access (HTTP 403) while ${action}. Check that your token has permission to read this repository and path.${suffix}`,
      { statusCode: status },
    );
  }
  if (status === 404) {
    return new GitHubApiError(
      `GitHub content was not found (HTTP 404) while ${action}. Check the repository URL, branch, and path; private repositories require a valid token.${suffix}`,
      { statusCode: status },
    );
  }
  if (status >= 500) {
    return new GitHubApiError(
      `GitHub API server error (HTTP ${status}) while ${action}. Try again later.${suffix}`,
      { statusCode: status },
    );
  }
  return new GitHubApiError(
    `GitHub API request failed (HTTP ${status}) while ${action}.${suffix}`,
    { statusCode: status },
  );
}

async function readBodyText(
  response: Response,
  token: string | undefined,
  action: string,
): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    throw networkError(error, token, action);
  }
}

function parseContentItem(value: unknown, index?: number): GitHubContent {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new GitHubApiError(
      "Invalid GitHub API response: content entry is not an object.",
    );
  }
  const item = value as Record<string, unknown>;
  const where = index === undefined ? "content" : `content entry ${index}`;
  for (const field of ["name", "path", "url", "type"] as const) {
    if (typeof item[field] !== "string") {
      throw new GitHubApiError(
        `Invalid GitHub API response: ${where} is missing a string "${field}" field.`,
      );
    }
  }
  const size =
    typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0;
  const downloadUrl =
    typeof item.download_url === "string" ? item.download_url : null;
  return {
    name: item.name as string,
    path: item.path as string,
    size,
    url: item.url as string,
    downloadUrl,
    type: item.type as string,
  };
}

export function createGitHubApi(
  options: CreateGitHubApiOptions = {},
): GitHubApi {
  const token = normalizeToken(options.token);
  const version = options.version?.trim() || packageVersion();
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async getContent(path: string): Promise<GitHubContent | GitHubContent[]> {
      const action = "fetching repository content";
      const url = resolveApiUrl(path);
      const response = await request(
        url,
        JSON_ACCEPT,
        token,
        version,
        fetchImpl,
        action,
        true,
      );
      const body = await readBodyText(response, token, action);

      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        throw new GitHubApiError(
          "Failed to parse GitHub API response as JSON.",
          {
            statusCode: response.status,
          },
        );
      }

      if (Array.isArray(payload)) {
        return payload.map((item, index) => parseContentItem(item, index));
      }
      if (payload !== null && typeof payload === "object") {
        return parseContentItem(payload);
      }
      throw new GitHubApiError(
        "Unexpected GitHub API response: expected a content object or directory array.",
        { statusCode: response.status },
      );
    },

    async openDownload(url: string): Promise<ReadableStream<Uint8Array>> {
      const requestUrl = resolveApiUrl(url);
      const response = await request(
        requestUrl,
        RAW_ACCEPT,
        token,
        version,
        fetchImpl,
        "downloading file content",
        false,
      );
      if (!response.body) {
        throw new GitHubApiError(
          "GitHub API returned an empty response body.",
          {
            statusCode: response.status,
          },
        );
      }
      return response.body;
    },
  };
}
