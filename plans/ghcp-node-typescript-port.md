---
feature: "ghcp Node.js/TypeScript Port & npm Release"
status: done
created: 2026-12-22
source_interview: null
plannotator_reviewed: false
---

# Feature Plan: ghcp Node.js/TypeScript Port & npm Release

## 1. Overview & Objectives

- **Feature Summary**: Port the Dart `ghcp` GitHub content downloader to a zero-runtime-dependency Node.js/TypeScript CLI, improve its terminal output, and publish the unscoped npm package `ghcp` so users can run `npm install -g ghcp`, `ghcp <url>`, or `npx ghcp <url>`.
- **Goals & Acceptance Criteria**:
  - [ ] Preserve the Dart CLI's public command shape: `ghcp <github-url> [output-dir] [--token <token>]`, `GITHUB_TOKEN` fallback, file/directory downloads, custom output paths, help, and documented exit codes.
  - [ ] Add `--version` / `-V` and robust option parsing, including options before or after positionals and `--token=value`.
  - [ ] Publish package `ghcp` version `1.0.0` with a valid `bin` entry, ESM output, Node `>=24`, and no runtime dependencies.
  - [ ] Verify global install and `npx ghcp` from the packed tarball and from the published registry package.
  - [ ] Provide a purposeful CLI UI: clear help, TTY-only progress, deterministic non-TTY logs, color/accessibility fallbacks, concise success summaries, and actionable errors.
  - [ ] Replace live-network tests with deterministic unit/integration tests and add CI for Linux, macOS, and Windows.
  - [ ] Document installation, authentication, examples, limitations, exit codes, development, and release steps.
- **Key Decisions**:
  - New repository: keep the Dart project as reference and publish the Node port from `https://github.com/aminnez/ghcp-node`; npm homepage and README links point there.
  - Unscoped npm name `ghcp` was unclaimed on 2026-12-22; recheck immediately before first publish because availability is not reservable.
  - Node `>=24`: Node 24 and 26 are the supported LTS lines at planning time; Node 22 reaches EOL in April 2027.
  - ESM, `tsc` build, Node built-ins (`fetch`, `node:test`, `node:fs/promises`, `node:util.parseArgs`), and zero runtime dependencies.
  - Intentional parity fixes: strict `tree`/`blob` URL validation, distinguish file vs directory by API response shape, return nonzero on partial directory failure, validate safe output paths, add request timeouts, use bounded download concurrency, and send required/recommended GitHub headers.
  - Download file bytes through the documented Contents API raw media type on `api.github.com` rather than `download_url`; this keeps bearer auth on the API host and avoids expiring raw URLs.
  - UI is an improved line-oriented CLI, not a full-screen TUI and not interactive.
- **Non-Goals / Out of Scope**:
  - GitHub Enterprise, arbitrary Git hosts, interactive login/token storage, config files, clone/sparse-checkout behavior, resume, retries, or a public library API.
  - Git LFS resolution, submodules, symlink materialization, pagination beyond the Contents API's capabilities, or branch names containing `/` beyond the existing parser's ambiguity.
  - Directories at the Contents API's 1,000-entry limit and files above its 100 MB limit; fail clearly rather than silently downloading incomplete content.
  - Native binaries; Node.js is the only runtime prerequisite.

---

## 2. Codebase Investigation & Reusability Analysis

- **Key Files Inspected** (via RepoExplorer):
  - `github-copy/pubspec.yaml`: Dart package metadata, version `1.0.0`, MIT license, executable name, dependencies, and platform intent.
  - `github-copy/bin/ghcp.dart`: CLI entry point and process exit propagation.
  - `github-copy/lib/cli/cli_runner.dart`: usage text, argument parsing, token precedence, help behavior, and exit-code mapping.
  - `github-copy/lib/github/github_repository_info.dart`: GitHub URL parsing and current branch/path ambiguity.
  - `github-copy/lib/github/github_api_client.dart`: Contents API requests, headers, authentication, recursion, and error wrapping.
  - `github-copy/lib/github/models/github_content.dart`: API response model.
  - `github-copy/lib/github_content_downloader.dart`: single-file/directory flow, output path rules, concurrency, spinners, and swallowed directory failures.
  - `github-copy/lib/file_system_helper.dart`: recursive parent creation and byte writes.
  - `github-copy/lib/exceptions.dart`: domain exceptions and exit-code categories.
  - `github-copy/test/**`: 22 Dart tests, including URL/model/API fixtures and four live-network integration tests.
  - `github-copy/README.md`, `CHANGELOG.md`, `scripts/release.sh`, `.github/workflows/**`: documented behavior and release assumptions.
  - Source baseline is the committed Dart `v1.0.0`; unrelated uncommitted edits in the Dart release script and integration test are not part of this port.
  - Target `/home/amin/Documents/projects/tmp/ghcp_node`: empty; no existing code, package scaffolding, tests, or conventions.
- **Existing Code Reuse (DRY)**:
  - Reuse the Dart README examples and test fixtures as the parity corpus rather than inventing new behavior.
  - Use Node built-ins instead of adding runtime packages: `fetch` for HTTP, `node:fs/promises` for files, `node:path` for cross-platform paths, `node:util.parseArgs` for arguments, and `node:test` for tests.
  - Keep one URL parser, one API client, one downloader, and one UI module; do not create a framework or plugin system.
- **Scope & Simplicity Boundaries (YAGNI)**:
  - No runtime dependencies, library exports, plugin hooks, config system, cache, resume metadata, or generic downloader abstraction.
  - No separate linter in v1; strict TypeScript plus Prettier provides the static-quality gate.
  - No automatic retries; surface a clear error so users retain control.
- **Architectural & Design Notes (SOLID)**:
  - `cli/args.ts` owns syntax only; `github/url.ts` owns GitHub URL semantics; `github/api.ts` owns HTTP and API errors; `downloader.ts` owns traversal/concurrency/filesystem policy; `cli/ui.ts` owns rendering; `cli/index.ts` composes them and maps errors to exit codes.
  - Inject fetch and UI/stream dependencies internally for tests; do not expose a library API.
  - Data flow: parse args -> parse URL -> create API client -> fetch target metadata -> download one file or recursively list/download files -> render summary -> set exit code.
  - Authentication precedence remains `--token` over `GITHUB_TOKEN`; never persist or log tokens.
- **Dependencies & Prerequisites**:
  - Node `>=24`, npm, GitHub.com access, optional `GITHUB_TOKEN` or `--token` for private repos/higher rate limits.
  - Dev dependencies only: `typescript`, `tsx`, `@types/node`, `prettier`.
  - New GitHub repository `aminnez/ghcp-node` and the `aminnez` npm account with publish access to `ghcp`.

### External Research (via RepoExplorer)

- **Sources**:
  - Node release schedule: https://nodejs.org/about/releases and https://github.com/nodejs/Release/blob/main/schedule.json
  - npm `package.json` fields: https://docs.npmjs.com/cli/v11/configuring-npm/package-json
  - npm lifecycle order: https://docs.npmjs.com/cli/v11/using-npm/scripts#life-cycle-operation-order
  - npm publish/provenance: https://docs.npmjs.com/cli/v11/commands/npm-publish and https://docs.npmjs.com/generating-provenance-statements/
  - npm trusted publishing: https://docs.npmjs.com/trusted-publishers
  - GitHub Contents API: https://docs.github.com/en/rest/repos/contents
  - GitHub REST headers: https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api
  - GitHub rate limits: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
  - GitHub API versions: https://docs.github.com/en/rest/about-the-rest-api/api-versions
  - npm registry check: `https://registry.npmjs.org/ghcp` returned 404 on 2026-12-22.
- **Relevant APIs, Versions & Gotchas**:
  - `bin` must point to a real file beginning with `#!/usr/bin/env node`; npm creates global shims and `npx` infers the command from the single matching bin entry.
  - `prepare` is the recommended TypeScript build hook and also supports local/git installs; `prepublishOnly` is the final publish-only test gate.
  - `files: ["dist", "README.md", "LICENSE"]` keeps source/tests/config out of the tarball; README/LICENSE and bin files are always included.
  - `engines.node` is advisory unless consumers enable `engine-strict`; unscoped packages are always public.
  - Published versions are immutable; bump the version before retrying a failed publish.
  - `npx` prefers an already installed local/global `ghcp` binary; use `npx ghcp@latest` or `npx ghcp@<version>` to pin the registry package.
  - Provenance/trusted publishing uses GitHub Actions OIDC (`id-token: write`) and a matching public `repository` field; no long-lived npm token is needed.
  - GitHub requires `User-Agent`; use `ghcp/<version>` and pin `X-GitHub-Api-Version` to `2022-11-28`. The Contents API returns an object for a file and an array for a directory, caps directory listings at 1,000 entries, and supports raw media only through 100 MB.
  - Use `Accept: application/vnd.github.raw+json` on the API content URL for authenticated raw bytes; `download_url` is nullable, expires, and its auth behavior is not officially guaranteed.
  - Handle rate-limit headers and both older `file` and newer `submodule` directory-entry representations defensively.

---

## 3. Planned File Changes (Blast Radius)

| Action   | Path                                 | Purpose                                                                 |
| :------- | :----------------------------------- | :---------------------------------------------------------------------- |
| `Create` | `package.json`                       | npm metadata, bin, scripts, engines, publish config.                    |
| `Create` | `package-lock.json`                  | Reproducible dev dependency installs; generated by `npm install`.       |
| `Create` | `tsconfig.json`                      | Strict typecheck configuration for source and tests.                    |
| `Create` | `tsconfig.build.json`                | Production emit to `dist/` only.                                        |
| `Create` | `.gitignore`                         | Ignore `node_modules`, `dist`, coverage, and tarballs.                  |
| `Create` | `.prettierignore`                    | Exclude generated/build artifacts from formatting.                      |
| `Create` | `src/cli/index.ts`                   | Executable entry point, orchestration, exit codes, version.             |
| `Create` | `src/cli/args.ts`                    | Typed argument parsing and usage errors.                                |
| `Create` | `src/cli/ui.ts`                      | TTY progress, non-TTY logs, colors, summaries, errors.                  |
| `Create` | `src/github/url.ts`                  | GitHub URL parser and validation.                                       |
| `Create` | `src/github/api.ts`                  | Contents API/raw download client and typed models.                      |
| `Create` | `src/downloader.ts`                  | File/directory detection, traversal, bounded concurrency, safe writes.  |
| `Create` | `src/errors.ts`                      | Domain errors and exit-code classification.                             |
| `Create` | `test/url.test.ts`                   | URL parity and edge-case tests.                                         |
| `Create` | `test/api.test.ts`                   | Header/auth/error/response-shape tests with fake fetch.                 |
| `Create` | `test/downloader.test.ts`            | Temp-directory tests for files, directories, failures, and path safety. |
| `Create` | `test/cli.test.ts`                   | Help/version/parsing/exit-code/non-TTY output tests.                    |
| `Create` | `README.md`                          | npm/global/npx docs, usage, auth, limits, development, release.         |
| `Create` | `LICENSE`                            | MIT license matching the Dart project.                                  |
| `Create` | `.github/workflows/ci.yml`           | Cross-platform Node 24/26 verification.                                 |
| `Create` | `.github/workflows/publish.yml`      | Tag-triggered npm publish with provenance.                              |
| `Create` | `plans/ghcp-node-typescript-port.md` | This implementation plan.                                               |

---

## 4. Step-by-Step Implementation Strategy

> [!NOTE]
> No production code here—use pseudocode, interface sketches, or logical descriptions.
> Each step is scoped for `Orchestrator` (`@amin-execute-plan`) to delegate cleanly to `CodeBuilder` (`fixer`) or `UIDesigner` (`designer`).

### - [x] Step 4.1: Package & Build Foundation

- **Owner**: `CodeBuilder`
- **Depends On**: None
- **Target Files**: `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.build.json`, `.gitignore`, `.prettierignore`, `LICENSE`
- **Actions**:
  - Initialize an ESM package named `ghcp`, version `1.0.0`, MIT, Node `>=24`, with `repository` set to `https://github.com/aminnez/ghcp-node`.
  - Add `bin: { "ghcp": "dist/cli/index.js" }`, `files`, `publishConfig.access: public`, and scripts for build/typecheck/test/format/format:check/prepare/prepublishOnly.
  - Configure strict NodeNext TypeScript with `rootDir: src`, `outDir: dist`, and no declarations/source maps for the build.
  - Keep runtime dependencies empty; add only the four dev dependencies listed above.
- **Pseudocode / Signatures**:
  - `scripts.build = "tsc -p tsconfig.build.json"`
  - `scripts.typecheck = "tsc --noEmit"`
  - `scripts.test = "tsx --test test/url.test.ts test/api.test.ts test/downloader.test.ts test/cli.test.ts"`
  - `scripts.format = "prettier --write ."`
  - `scripts.format:check = "prettier --check ."`
  - `scripts.prepare = "npm run build"`
  - `scripts.prepublishOnly = "npm run format:check && npm run typecheck && npm test"`
- **Verify**: `npm install && npm run typecheck && npm run build`

### - [x] Step 4.2: URL, Errors & GitHub API Client

- **Owner**: `CodeBuilder`
- **Depends On**: Step 4.1
- **Target Files**: `src/errors.ts`, `src/github/url.ts`, `src/github/api.ts`
- **Actions**:
  - Port URL fixtures and validation: HTTPS `github.com`, owner/repo, `tree` or `blob`, branch, optional path; trim whitespace and reject malformed/non-GitHub URLs.
  - Define typed content models and API errors carrying HTTP status.
  - Implement Contents API GET and raw download with `fetch`, a 30-second timeout, `Accept: application/vnd.github+json`, `User-Agent: ghcp/<version>`, `X-GitHub-Api-Version: 2022-11-28`, and bearer auth when present.
  - Use the documented `Accept: application/vnd.github.raw+json` on the content's API `url` for file bytes; do not send credentials to `download_url`.
  - Preserve response shape: object means one file; array means directory listing.
  - Map 401/403/404/rate-limit/network failures to actionable messages without leaking tokens.
- **Pseudocode / Signatures**:
  - `parseGitHubUrl(input: string): { owner; repo; branch; targetPath; target; kind: "file" | "dir" }`
  - `interface GitHubApi { getContent(path: string): Promise<GitHubContent | GitHubContent[]>; openDownload(url: string): Promise<ReadableStream<Uint8Array>>; }`
  - `createGitHubApi({ token, version, fetchImpl }): GitHubApi` where `version` is read once from the root package and used in `User-Agent`.
- **Verify**: `npx tsx --test test/url.test.ts test/api.test.ts`

### - [x] Step 4.3: Downloader & Filesystem Safety

- **Owner**: `CodeBuilder`
- **Depends On**: Step 4.2
- **Target Files**: `src/downloader.ts`
- **Actions**:
  - Preserve output rules: default current directory; custom filename when output has an extension and no trailing separator; directory contents extract directly into the chosen output directory.
  - Recursively list directories and download only `type === "file"` entries with an API `url`; skip submodules and unresolved symlinks with a visible skipped count.
  - Derive each output-relative path from the API `path` by stripping the requested target prefix; never accumulate display names. For a root target, use `content.path` unchanged.
  - Fail clearly if a directory listing reaches 1,000 entries or a file exceeds the Contents API's 100 MB limit rather than silently producing incomplete output.
  - Use a fixed bounded concurrency of six; no user-facing tuning flag.
  - Validate every API-derived relative path stays inside the output root; reject absolute paths, `..`, and backslashes before converting `/` to platform separators.
  - Create parent directories, stream bytes to a same-directory temp file, atomically rename on success, and clean up the temp file on failure; preserve overwrite behavior.
  - Continue after individual directory failures, collect them, and return a result that causes a nonzero exit.
- **Pseudocode / Signatures**:
  - `interface DownloadResult { downloaded: number; failed: DownloadFailure[]; skipped: number; destination: string; elapsedMs: number; }`
  - `downloadTarget(api, parsed, outputPath, ui): Promise<DownloadResult>`
  - `safeJoin(root, relativePath): string`
- **Verify**: `npx tsx --test test/downloader.test.ts`

### - [x] Step 4.4: CLI Composition & Terminal UI

- **Owner**: `CodeBuilder` / `UIDesigner`
- **Depends On**: Step 4.3
- **Target Files**: `src/cli/args.ts`, `src/cli/ui.ts`, `src/cli/index.ts`
- **Actions**:
  - Parse arguments with `node:util.parseArgs`; support positionals, `--token`, `--token=`, `-h/--help`, `-V/--version`, and `--` terminator.
  - Preserve exit codes: `0` success/help/version, `64` usage/invalid URL, `69` GitHub API/network, `1` filesystem/download/partial failure.
  - Read package version from the root `package.json` at runtime; do not duplicate the version string.
  - Implement TTY-only spinner/progress with elapsed time and current file; hide/restore cursor in `finally`.
  - Implement deterministic non-TTY output with no ANSI/control characters. Rendering precedence: non-TTY or `CI` -> plain lines; TTY with `NO_COLOR` or `TERM=dumb` -> static plain lines; otherwise colored TTY output.
  - Use an 80ms spinner cadence, cyan progress, green success, and red failures; show at most five individual failures before a count of the remainder.
  - Help contains Usage, Options, Authentication, and Examples sections. Success summaries use `✔ Downloaded N files to <dest> in <time>` or `✔ Downloaded <name> to <path> (<size>, <time>)`; failures start with `✘ N file(s) failed`.
- **Pseudocode / Signatures**:
  - `parseArgs(argv: string[]): CliOptions | { help: true } | { version: true }`
  - `createUi({ stdout, stderr, isTTY, env }): Ui`
  - `main(argv = process.argv.slice(2)): Promise<number>`
- **Verify**: `npx tsx --test test/cli.test.ts && node dist/cli/index.js --help && node dist/cli/index.js --version`

### - [x] Step 4.5: Deterministic Tests & Documentation

- **Owner**: `CodeBuilder`
- **Depends On**: Step 4.4
- **Target Files**: `test/**`, `README.md`
- **Actions**:
  - Port Dart URL/model/API fixtures; replace live integration tests with fake fetch and temp directories.
  - Cover single file, nested directory, one-file directory, empty directory, custom filename, auth precedence, headers, 404/403/network errors, partial failure, traversal rejection, and non-TTY output.
  - Cover `--token=value`, options before/after positionals, `--` terminator, `NO_COLOR`, `TERM=dumb`, CI plain output, TTY spinner rendering, skipped submodules/symlinks, API limits, and Windows path separators.
  - Add CLI process tests for help/version/no args/invalid URL and exit codes.
  - Write npm-first README with global/npx install, token precedence, examples, output behavior, exit codes, limitations, security notes, development, and release instructions.
- **Pseudocode / Signatures**:
  - Use `node:test`, `node:assert/strict`, `mkdtemp`, and fake `Response` objects; no default test may require network access.
- **Verify**: `npm test && npm run format:check && npm run typecheck`

### - [x] Step 4.6: CI, Tarball Validation & npm Publication

- **Owner**: `CodeBuilder` / `Validator`
- **Depends On**: Step 4.5
- **Target Files**: `.github/workflows/ci.yml`, `.github/workflows/publish.yml`, `README.md`
- **Actions**:
  - Add CI matrix for Ubuntu/macOS/Windows and Node 24/26; run format, typecheck, tests, build, and `npm pack --dry-run`.
  - Add publish workflow triggered by tags matching `v*.*.*`; require CI success, use npm trusted publishing/OIDC, and run `npm publish --provenance` with no long-lived token.
  - Create `aminnez/ghcp-node`, push the port, configure the `aminnez` npm account's trusted publisher for that repository/workflow, and recheck `ghcp` availability.
  - Stop after tarball validation until the human approves the plan, intentional behavior changes, and terminal UI; only then publish `1.0.0` to `latest` and smoke-test the registry package.
- **Pseudocode / Signatures**:
  - `npm pack --dry-run`
  - `npm install -g --prefix <temp-prefix> ./ghcp-1.0.0.tgz`
  - `<temp-prefix>/bin/ghcp --help` (or the Windows shim equivalent)
  - `npx --yes --package ./ghcp-1.0.0.tgz ghcp --help`
  - `npm publish --provenance`
- **Verify**: CI green, tarball contains only intended files, global/npx smoke tests pass, and `npm view ghcp version bin engines` matches the package.

---

## 5. Edge Cases, Risks & Mitigations

- **Potential Failure Modes**:
  - Malformed URLs, branch names containing `/`, private paths, expired tokens, rate limits, network timeouts, truncated large directories, invalid API payloads, unwritable output paths, disk-full, and partial directory failures.
  - Mitigate with typed validation, status-specific hints, timeout/abort handling, bounded concurrency, safe path checks, temp-file cleanup, and explicit partial-failure exit codes.
- **Backward Compatibility & Breaking Changes**:
  - Command shape, auth precedence, output layout, and exit codes remain compatible with Dart `1.0.0`.
  - Intentional changes requiring release-note visibility: robust option ordering, `--version`, strict `tree`/`blob` URL validation, one-file directories handled correctly, partial failures return nonzero, safer writes, and TTY-aware output.
  - Existing users relying on swallowed directory errors or ANSI output in pipes will observe improved behavior.
- **Performance & Memory Considerations**:
  - Stream each raw response to a same-directory temp file instead of buffering whole files; bounded concurrency limits open files and network connections.
  - Avoid rendering one spinner per file; render only aggregate progress and the current file on TTYs.
- **Security & Privacy**:
  - HTTPS only; tokens are read from flag/env, never written to disk or logs, and redacted from errors.
  - Reject path traversal from API data; do not follow symlinks or materialize submodules.
- **Release Risks**:
  - npm name availability can change before first publish; recheck and stop if claimed.
  - A scoped package already exports a `ghcp` binary, so simultaneous global installs can conflict with `EEXIST` unless npm is forced; `npx ghcp` remains unambiguous for the unscoped package.
  - `npx` may prefer an existing local/global binary; release smoke tests must run in a clean temp project/prefix and pin `ghcp@1.0.0` when testing the registry artifact.
  - Provenance/trusted publishing setup is repository-specific; verify npm's GitHub Actions configuration before tagging.

---

## 6. Final Verification & Review Gate

- [x] **Formatter**: `npm run format:check`
- [x] **Typecheck**: `npm run typecheck`
- [x] **Unit & Integration Tests**: `npm test`
- [x] **Build**: `npm run build`
- [x] **Package Dry Run**: `npm pack --dry-run`
- [x] **Tarball Smoke**: install the packed tarball globally in a clean temp prefix and run `<temp-prefix>/bin/ghcp --help`, `<temp-prefix>/bin/ghcp --version` (or Windows shim equivalents), and `npx --yes --package ./ghcp-1.0.0.tgz ghcp --help`
- [ ] **Registry Smoke**: in a clean temp project/prefix, run `npx --yes ghcp@1.0.0 --help`, install `ghcp@1.0.0` globally, run `ghcp --version`, and inspect `npm view ghcp version bin engines`
- [ ] **Cross-Platform CI**: Linux, macOS, Windows on Node 24 and 26
- [x] **AI Review**: `OracleReviewer` (`requesting-code-review` + `simplify`)
- [ ] **Human Diff Review**: `/plannotator-review`

### Verification Ownership

- **FeaturePlanner**: plan is grounded in the Dart source and covers npm/global/npx, parity, UI, tests, and release.
- **CodeBuilder**: implements behavior and leaves deterministic tests for each changed branch.
- **Validator**: runs the final evidence path and reports pass/fail with concise logs.
- **Human**: approves intentional behavior changes and the terminal UI before publication.
