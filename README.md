# ByeClaude Kit

**Move a Claude Code conversation into `codex resume`. Keep the original.**

[简体中文](https://github.com/cookiesheep/byeclaude-kit/blob/main/README.zh-CN.md) · [Migration guide](https://github.com/cookiesheep/byeclaude-kit/blob/main/docs/migration.md) · [Audit & Shield](https://github.com/cookiesheep/byeclaude-kit/blob/main/docs/shield.md) · [Live Observatory](https://github.com/cookiesheep/byeclaude-kit/blob/main/docs/observatory.md)

[![CI](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/toolkit-MIT-333333)](https://github.com/cookiesheep/byeclaude-kit/blob/main/LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-24.14%2B-237a51)

<img align="right" width="224" alt="Illustrative thermal receipt, marked PREVIEW. All values are examples." src="https://raw.githubusercontent.com/cookiesheep/byeclaude-kit/main/docs/receipt.svg">

Pick up the last working turn, including tool results. Preview changes on disk, verify that Codex can read the imported history, and take a private rollback snapshot. Generate a shareable receipt with five counts and no project name.

```sh
byeclaude migrate --dry-run
byeclaude migrate --apply
codex resume
```

Run these **after installation**, inside your own project. Check the preview first. The default includes user and project configuration plus locally stored memory from all Claude project folders. Start with `--sessions-only` to move just this project's history. The illustration uses manual example values.

**Local by default** · No runtime npm dependencies · No model call for verification · No automatic reporting

<br clear="both">

## Install the release candidate

Use Git, Node.js 24.14+ and npm. Native Codex import also requires a [local Codex CLI](https://developers.openai.com/codex/cli/) installation. This candidate is built from the Git tag. The npm package has **not been published by this project**. Avoid fetching an unverified namesake.

```sh
git clone --branch v0.1.0-rc.1 --depth 1 https://github.com/cookiesheep/byeclaude-kit.git
cd byeclaude-kit
npm ci --ignore-scripts
npm run build
npm install --global --ignore-scripts ./packages/cli --install-links
byeclaude-kit --version
byeclaude --help
```

Both names run the same CLI. The expected package version is `0.1.0`. Return to the project you want to migrate. Run `byeclaude` in a terminal for the four-step wizard, or add `--json` to a subcommand for scripts.

## Choose what travels

| What you have | What you get | What to check |
| --- | --- | --- |
| Claude Code JSONL | A native Codex thread, its title, project, source timestamps, visible events and model context | A local app-server checks nonempty turns and text on isolated copies. Resume only after successful verification. |
| Codex rollout | A new Claude Code transcript with linked records | Some provider-specific events have no equivalent. `recover` can restore original bytes from an unchanged projection. |
| Code session for OpenCode | Importable v1 or v2 JSON | Match the client and run its import command. |
| Claude Web / Desktop exports | Offline searchable HTML, Markdown, memory review and continuation capsules | Read the excerpts before reuse. Cloud chat lists stay untouched. |
| Rules, skills, commands, MCP, memory | Codex, Gemini CLI and Cursor assets or review drafts | Check scopes, commands and permissions. New Codex MCP entries start disabled. |

The [mapping and recovery guide](https://github.com/cookiesheep/byeclaude-kit/blob/main/docs/migration.md) covers Windows, WSL, macOS and Linux profiles, changed project paths, alternate clients and multi-part exports. The public test suite uses synthetic histories. A successful readback establishes local compatibility with the tested client and input.

## Four steps, each optional

**1 · Migrate.** Pause active writers, back up important data and review the proposed files. To try one session without importing unrelated settings, use a private copy. Keep the snapshot ID for rollback. `codex resume` uses the separate session ID.

```sh
byeclaude migrate --source ../private/session.jsonl --dry-run
byeclaude migrate --source ../private/session.jsonl --apply
codex resume
```

**2 · Audit.** Look for local Desktop traces, worker-start evidence, telemetry settings, suspicious instructions and possible secrets. A configuration value cannot establish that data was transmitted. A clean report cannot establish that nothing happened.

```sh
byeclaude audit --json
```

**3 · Shield.** For maintainers with the necessary rights, preview a separately owned directory. Keep existing upstream grants intact. [MITNC-1.1](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE) restricts use and may affect redistribution. This toolkit is MIT-licensed. A separate site preview generates crawler policies for a hostname you control. Repository files cannot set policy on `github.com`.

```sh
byeclaude shield --scope packages/owned --holder "Example Team" --dry-run
byeclaude shield --site ./site --edge-only --dry-run
```

Read the [rights, packaging and edge guide](https://github.com/cookiesheep/byeclaude-kit/blob/main/docs/shield.md) before applying anything. It includes the [GitHub Action](https://github.com/cookiesheep/byeclaude-kit/blob/main/action.yml) for new headers and dependency license changes, plus [agent skill](https://github.com/cookiesheep/byeclaude-kit/blob/main/skills/byeclaude-kit/SKILL.md) setup.

**4 · Print.** By default the receipt covers the latest committed migration. Pass both `--id MIGRATION_SNAPSHOT --shield-id SHIELD_SNAPSHOT` to combine two batches. Passing only `--shield-id` produces a Shield-only receipt. The CLI writes SVG, 2280 × 3300 PNG and text locally. The stamp refers to local processing. Clipboard actions only copy text.

```sh
byeclaude receipt --out ../private/receipt
byeclaude receipt --copy x
```

Other copy targets are `xiaohongshu`, `v2ex` and `hn`. The five fields are newly registered Codex sessions, skills, MCP configurations, memory characters and lines covered by the selected Shield run. Counts can still be identifying. Review the card before sharing.

## Undo safely

```sh
byeclaude revert --list
byeclaude revert --id SNAPSHOT_ID --dry-run
byeclaude revert --id SNAPSHOT_ID --apply
```

Reuse the same project and profile. For external exports or sites, also supply the original directory via `--out`. Undo overlapping batches newest first. Later edits or resumed threads can block rollback. Preserve those changes before resolving a conflict. A newly initialized SQLite store can remain empty after rollback.

**Keep local state private.** The default `~/.byeclaude-kit` contains unencrypted snapshots and originals. Never commit it, a chat export, diagnostic output or a generated archive. Treat imported text and executable skills as untrusted. Gemini and Cursor may start configured servers on open. Continuing in another client may send history to that client's provider.

## Live Observatory

From the built checkout run `npm run dev`, then visit `http://127.0.0.1:43103`. The local database starts empty. Browse the methodology and try the receipt studio offline from any reporting service. Manual previews never add to totals.

| Signal | Source | Limit |
| --- | --- | --- |
| Public repositories and stars | Full license text at a pinned public GitHub commit, linked from the evidence page | Partial search coverage. A scoped license may cover only one directory. |
| Sessions and skills | Explicitly confirmed, deduplicated voluntary reports | Self-reported counts. No unique-user claim. |
| ClaudeBot blocks | Signed reports from participating sites matching the user agent and official IP ranges | A signature identifies a reporting site. The API cannot independently observe its traffic. |

The [deployment and reporting guide](https://github.com/cookiesheep/byeclaude-kit/blob/main/docs/observatory.md) covers Pages, Workers, D1, repository verification and badges. `receipt --preview-report` shows the receiving origin, random batch ID, version and two counts. Only a matching `--confirm-report` sends them. The receiver can see your network address.

## Develop and verify

Use a full clone for history checks. `npm run prepare` enables the project pre-commit scanner when no hook path is already configured. The [CI workflow](https://github.com/cookiesheep/byeclaude-kit/blob/main/.github/workflows/ci.yml) checks Ubuntu, Windows and macOS against a pinned native Codex client.

```sh
npm ci --ignore-scripts
npm run prepare
npm run verify
npm run test:codex
npm run test:workerd
npm run preflight
npm run guard:history
```

`test:codex` uses an installed local executable and a synthetic profile. `test:workerd` can download the pinned Wrangler test tool. `preflight` checks the tarball against tracked sources, performs isolated installs and tests both aliases, including rollback. It never publishes. [MIT license](https://github.com/cookiesheep/byeclaude-kit/blob/main/LICENSE) · Independent project, unaffiliated with Anthropic or OpenAI.
