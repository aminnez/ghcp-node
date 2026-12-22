# ghcp

Download files and directories from GitHub repositories without cloning. Zero runtime dependencies; Node.js built-ins only.

## Requirements

- Node.js `>=24`

## Install

```sh
npm install -g @aminnez/ghcp
ghcp https://github.com/owner/repo/tree/main/src
```

Or run without a global install:

```sh
npx @aminnez/ghcp https://github.com/owner/repo/blob/main/README.md
```

### Alternative: Dart version

If you prefer the original Dart implementation, see [aminnez/ghcp](https://github.com/aminnez/ghcp) or install it from [pub.dev/packages/ghcp](https://pub.dev/packages/ghcp) (Dart SDK `>=3.8.1`):

```sh
dart pub global activate ghcp
```

## Usage

```text
ghcp <github-url> [output] [--token <token>]
```

Options may appear before or after positionals. Use `--` to end option parsing.

- `-h`, `--help` — show help and exit `0`
- `-V`, `--version` — show the package version and exit `0`
- `--token <token>` or `--token=<token>` — GitHub token for API requests

### Authentication

Token precedence: `--token` overrides `GITHUB_TOKEN`. A token is optional for public repositories; it raises rate limits and enables private repository access.

```sh
ghcp https://github.com/owner/repo/tree/main/src --token "$GITHUB_TOKEN"
export GITHUB_TOKEN=... # then omit --token
```

### Examples

```sh
# One file into the current directory
ghcp https://github.com/owner/repo/blob/main/README.md

# One file with a custom filename
ghcp https://github.com/owner/repo/blob/main/docs/guide.md guide.md

# A directory into ./downloads
ghcp https://github.com/owner/repo/tree/main/src ./downloads

# Repository root
ghcp https://github.com/owner/repo/tree/main ./repo
```

Output rules:

- A file defaults to the current directory and keeps its repository name.
- A file output path with an extension and no trailing separator is treated as the destination filename.
- Otherwise, the output path is a directory and file contents are extracted directly into it.

Use `tree` URLs for directories and `blob` URLs for files.

## Output behavior

- **TTY:** aggregate progress spinner on stderr with elapsed time and current file; color is enabled unless disabled.
- **Non-TTY, `CI=true`, `NO_COLOR`, or `TERM=dumb`:** plain deterministic lines with no ANSI or control characters.
- Success summaries: `✔ Downloaded <name> to <path> (<size>, <time>)` for one file, or `✔ Downloaded N files to <dest> in <time>` for directories.
- Partial failures list up to five individual failures, then a count of the remainder.

## Exit codes

| Code | Meaning                                                    |
| :--- | :--------------------------------------------------------- |
| `0`  | Success, help, or version                                  |
| `1`  | Filesystem error or partial directory failure              |
| `64` | Usage error or invalid GitHub URL                          |
| `69` | GitHub API, authentication, rate-limit, or network failure |

## Limitations

- GitHub.com only; no GitHub Enterprise or arbitrary Git hosts.
- Public Contents API limits apply: directories with 1,000 or more entries and files over 100 MB fail clearly rather than downloading incomplete content.
- No Git LFS resolution, submodule materialization, or symlink materialization. Unsupported directory entries are skipped and counted.
- Branch names containing `/` are not supported beyond the parser's existing ambiguity.
- No retries, resume, config files, interactive login, or public library API.
- HTTPS only.

## Security notes

- Tokens are read only from `--token` or `GITHUB_TOKEN`; they are never written to disk or logs and are redacted from errors.
- File bytes are downloaded with the raw media type from `api.github.com`; credentials are never sent to `download_url` or raw GitHub hosts.
- API-derived paths are validated against traversal, absolute paths, drive paths, and backslashes before writing inside the output root.
- Symlinks and submodules are not materialized.

## Development

```sh
npm install
npm test
npm run format:check
npm run typecheck
npm run build
npm run format
```

Tests are deterministic and offline: fake `fetch` responses and temporary directories only.

## Releasing

Do not publish without human approval after tarball validation, diff review, and terminal UI review.

1. Recheck npm name availability immediately before first publish (`npm view @aminnez/ghcp version` should return 404). Names cannot be reserved.
2. Run `npm run format:check && npm run typecheck && npm test && npm run build`.
3. Inspect package contents with `npm pack --dry-run`, then `npm pack`.
4. Smoke-test the packed tarball in a clean temp prefix:
   - `npm install -g --prefix "$TMP" ./aminnez-ghcp-1.0.0.tgz`
   - `"$TMP/bin/ghcp" --help` and `"$TMP/bin/ghcp" --version` (or Windows shim equivalents)
   - `npx --yes --package ./aminnez-ghcp-1.0.0.tgz ghcp --help`
5. Note the binary-name conflict: another scoped npm package also exports a `ghcp` bin, so simultaneous global installs can fail with `EEXIST`. Use a clean temp prefix for smoke tests and pin `@aminnez/ghcp@1.0.0` for registry checks.
6. Configure npm trusted publishing/OIDC for the `aminnez/ghcp-node` repository and publish workflow, then publish via the tag-triggered workflow (`npm publish --provenance`).
7. After publication, smoke-test in a clean temp project: `npx --yes @aminnez/ghcp@1.0.0 --help`, install `@aminnez/ghcp@1.0.0` globally, run `ghcp --version`, and verify `npm view @aminnez/ghcp version bin engines`.

## License

MIT © Amin Nezampour — see [LICENSE](LICENSE).
