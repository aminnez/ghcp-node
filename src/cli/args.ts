import { parseArgs as parseNodeArgs } from "node:util";

export interface CliOptions {
  url: string;
  outputDir?: string;
  token?: string;
}

export class CliUsageError extends Error {
  readonly exitCode = 64;

  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export type ParsedCliArgs = CliOptions | { help: true } | { version: true };

export function parseArgs(argv: string[]): ParsedCliArgs {
  let parsed: ReturnType<typeof parseNodeArgs>;
  try {
    parsed = parseNodeArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        token: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "V" },
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliUsageError(message);
  }

  const { values, positionals } = parsed;
  if (values.help === true) {
    return { help: true };
  }
  if (values.version === true) {
    return { version: true };
  }

  const [url, outputDir, ...extra] = positionals;
  if (url === undefined || url.length === 0) {
    throw new CliUsageError("GitHub URL is required.");
  }
  if (extra.length > 0) {
    throw new CliUsageError(`Unexpected argument: ${extra[0]}`);
  }

  const options: CliOptions = { url };
  if (outputDir !== undefined && outputDir.length > 0) {
    options.outputDir = outputDir;
  }
  if (typeof values.token === "string") {
    options.token = values.token;
  }
  return options;
}
