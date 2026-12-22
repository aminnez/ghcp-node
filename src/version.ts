import { readFileSync } from "node:fs";

let cachedPackageVersion: string | undefined;

export function packageVersion(): string {
  if (cachedPackageVersion !== undefined) {
    return cachedPackageVersion;
  }
  const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  const parsed = JSON.parse(raw) as { version?: unknown };
  if (typeof parsed.version !== "string" || parsed.version.length === 0) {
    throw new Error("package.json is missing a version");
  }
  cachedPackageVersion = parsed.version;
  return cachedPackageVersion;
}
