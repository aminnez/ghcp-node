#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { downloadTarget } from "../downloader.js";
import { exitCodeForError, InvalidGitHubUrlError } from "../errors.js";
import {
  createGitHubApi,
  type FetchLike,
  type GitHubApi,
} from "../github/api.js";
import { parseGitHubUrl } from "../github/url.js";
import { packageVersion } from "../version.js";
import { CliUsageError, parseArgs } from "./args.js";
import { createUi, type CliUi } from "./ui.js";

export interface MainOptions {
  ui?: CliUi;
  env?: NodeJS.ProcessEnv;
  api?: GitHubApi;
  fetchImpl?: FetchLike;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function main(
  argv: string[] = process.argv.slice(2),
  options: MainOptions = {},
): Promise<number> {
  const env = options.env ?? process.env;
  const ui =
    options.ui ??
    createUi({
      stdout: process.stdout,
      stderr: process.stderr,
      isTTY: process.stdout.isTTY === true,
      env,
    });

  try {
    let parsedArgs: ReturnType<typeof parseArgs>;
    try {
      parsedArgs = parseArgs(argv);
    } catch (error) {
      if (error instanceof CliUsageError) {
        ui.error(error.message);
        ui.printHelp();
        return error.exitCode;
      }
      throw error;
    }

    if ("help" in parsedArgs) {
      ui.printHelp();
      return 0;
    }
    if ("version" in parsedArgs) {
      ui.printVersion(packageVersion());
      return 0;
    }

    try {
      const parsedUrl = parseGitHubUrl(parsedArgs.url);
      const token = parsedArgs.token ?? env.GITHUB_TOKEN;
      const api =
        options.api ??
        createGitHubApi({
          token,
          version: packageVersion(),
          fetchImpl: options.fetchImpl,
        });
      const result = await downloadTarget(
        api,
        parsedUrl,
        parsedArgs.outputDir,
        ui,
      );
      ui.summary(result);
      return result.failed.length > 0 ? 1 : 0;
    } catch (error) {
      ui.error(errorMessage(error));
      if (error instanceof InvalidGitHubUrlError) {
        ui.printHelp();
      }
      return exitCodeForError(error);
    }
  } catch (error) {
    ui.error(errorMessage(error));
    return 1;
  } finally {
    ui.close();
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`Error: ${errorMessage(error)}\n`);
      process.exitCode = 1;
    },
  );
}
