import { statSync } from "node:fs";
import path from "node:path";

import type { DownloadResult, DownloadUi } from "../downloader.js";

export interface CliUi extends DownloadUi {
  printHelp(): void;
  printVersion(version: string): void;
  error(message: string): void;
  summary(result: DownloadResult): void;
  close(): void;
}

export interface CreateUiOptions {
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  isTTY: boolean;
  env: NodeJS.ProcessEnv;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL_MS = 80;
const MAX_INDIVIDUAL_FAILURES = 5;

function plainText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}

function formatTime(elapsedMs: number): string {
  const seconds = Math.max(0, elapsedMs) / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

function fileLabel(count: number): string {
  return count === 1 ? "file" : "files";
}

export function createUi(options: CreateUiOptions): CliUi {
  const { stdout, stderr, isTTY, env } = options;
  const colored =
    isTTY &&
    env.CI === undefined &&
    env.NO_COLOR === undefined &&
    env.TERM !== "dumb";
  const cyan = (text: string) =>
    colored ? `\u001b[36m${text}\u001b[0m` : text;
  const green = (text: string) =>
    colored ? `\u001b[32m${text}\u001b[0m` : text;
  const red = (text: string) => (colored ? `\u001b[31m${text}\u001b[0m` : text);

  let closed = false;
  let spinner: NodeJS.Timeout | undefined;
  let spinnerFrame = 0;
  let startedAt: number | undefined;
  let currentFile: string | null = null;
  let total = 0;
  let completed = 0;
  let lastPlainCompleted = -1;
  let cursorHidden = false;

  const writeLine = (
    stream: NodeJS.WritableStream,
    text: string,
    color?: (text: string) => string,
  ) => {
    const safe = plainText(text);
    stream.write(`${color ? color(safe) : safe}\n`);
  };

  const stopSpinner = () => {
    if (spinner !== undefined) {
      clearInterval(spinner);
      spinner = undefined;
    }
    if (cursorHidden) {
      stderr.write("\u001b[?25h");
      cursorHidden = false;
    }
  };

  const renderSpinner = () => {
    if (!colored || startedAt === undefined) {
      return;
    }
    const frame = SPINNER_FRAMES[spinnerFrame % SPINNER_FRAMES.length]!;
    spinnerFrame += 1;
    const elapsed = formatTime(performance.now() - startedAt);
    const file = currentFile === null ? "" : ` ${currentFile}`;
    stderr.write(
      `\r\u001b[2K${cyan(`${frame} ${completed}/${total} files${file} (${elapsed})`)}`,
    );
  };

  const progress: NonNullable<DownloadUi["progress"]> = (update) => {
    if (closed) {
      return;
    }
    total = update.total;
    completed = update.completed;
    currentFile = update.currentFile;

    if (!colored) {
      if (update.completed > lastPlainCompleted) {
        lastPlainCompleted = update.completed;
        const file =
          update.currentFile === null ? "" : ` ${update.currentFile}`;
        writeLine(
          stderr,
          `[${update.completed}/${update.total}]${file || " Complete"}`,
        );
      }
      return;
    }

    if (startedAt === undefined) {
      startedAt = performance.now();
      stderr.write("\u001b[?25l");
      cursorHidden = true;
      spinner = setInterval(renderSpinner, SPINNER_INTERVAL_MS);
      spinner.unref();
    }
    renderSpinner();
  };

  return {
    progress,

    printHelp() {
      writeLine(stdout, "Usage");
      writeLine(stdout, "  ghcp <github-url> [output]");
      writeLine(stdout, "");
      writeLine(stdout, "Options");
      writeLine(stdout, "  --token <token>  GitHub token for API requests");
      writeLine(stdout, "  -h, --help       Show this help");
      writeLine(stdout, "  -V, --version    Show the version");
      writeLine(stdout, "");
      writeLine(stdout, "Authentication");
      writeLine(
        stdout,
        "  Use --token or GITHUB_TOKEN. A token is optional for public repositories.",
      );
      writeLine(stdout, "");
      writeLine(stdout, "Examples");
      writeLine(stdout, "  ghcp https://github.com/owner/repo/tree/main/src");
      writeLine(
        stdout,
        "  ghcp https://github.com/owner/repo/blob/main/README.md README.md",
      );
      writeLine(stdout, "  ghcp https://github.com/owner/repo ./downloads");
    },

    printVersion(version) {
      writeLine(stdout, version);
    },

    error(message) {
      stopSpinner();
      writeLine(stderr, `✘ ${message}`, red);
    },

    summary(result) {
      stopSpinner();
      const elapsed = formatTime(result.elapsedMs);
      const destination = plainText(result.destination);
      let singleFile: { name: string; size: number } | undefined;
      if (result.downloaded === 1 && result.failed.length === 0) {
        try {
          const stats = statSync(result.destination);
          if (stats.isFile()) {
            singleFile = {
              name: path.basename(result.destination),
              size: stats.size,
            };
          }
        } catch {
          // The summary remains useful if the destination disappeared.
        }
      }

      if (result.failed.length > 0) {
        writeLine(
          stdout,
          `✘ ${result.failed.length} ${fileLabel(result.failed.length)} failed to ${destination} in ${elapsed}`,
          red,
        );
        for (const failure of result.failed.slice(0, MAX_INDIVIDUAL_FAILURES)) {
          writeLine(stdout, `  ${failure.path}: ${failure.message}`, red);
        }
        const remaining = result.failed.length - MAX_INDIVIDUAL_FAILURES;
        if (remaining > 0) {
          writeLine(
            stdout,
            `  ... and ${remaining} more ${fileLabel(remaining)} failed`,
            red,
          );
        }
      } else if (singleFile !== undefined) {
        writeLine(
          stdout,
          `✔ Downloaded ${singleFile.name} to ${destination} (${formatSize(singleFile.size)}, ${elapsed})`,
          green,
        );
      } else {
        writeLine(
          stdout,
          `✔ Downloaded ${result.downloaded} ${fileLabel(result.downloaded)} to ${destination} in ${elapsed}`,
          green,
        );
      }

      if (result.skipped > 0) {
        writeLine(
          stdout,
          `Skipped ${result.skipped} unsupported ${result.skipped === 1 ? "entry" : "entries"}.`,
        );
      }
    },

    close() {
      if (closed) {
        return;
      }
      closed = true;
      stopSpinner();
      if (colored && startedAt !== undefined) {
        stderr.write("\r\u001b[2K");
      }
    },
  };
}
