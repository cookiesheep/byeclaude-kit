# <img src="https://raw.githubusercontent.com/cookiesheep/byeclaude-kit/v0.1.0-rc.2/docs/hero.svg" width="100%" alt="ByeClaude Kit · Leave Claude with your sessions, skills, MCP and memory">

**I’m leaving Claude. My work comes with me.**

Move local sessions to **Codex or OpenCode**. Take your setup to **Codex, Gemini CLI or Cursor**.

[![CI](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/toolkit-MIT-333333)](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-%5E22.13.0%20%7C%7C%20%3E%3D24.0.0-237a51)
[简体中文](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/README.zh-CN.md)

## Quick Start

Run the **RC wizard** in your project with npm and Node.js 22.13+ LTS or 24+. Save `npx byeclaude-kit` for the official npm release.

```sh
npx --yes --ignore-scripts https://codeload.github.com/cookiesheep/byeclaude-kit/tar.gz/v0.1.0-rc.2
```

<img align="right" width="158" alt="PREVIEW exit receipt with example counts" src="https://raw.githubusercontent.com/cookiesheep/byeclaude-kit/v0.1.0-rc.2/docs/receipt.svg">

The wizard runs once from the GitHub tag. Review the files before typing `yes`. Your originals stay put.

**For native Codex sessions**, [install the RC](#install-the-rc) and [Codex CLI](https://developers.openai.com/codex/cli/). Review the first command’s preview before applying. Resume after verification.

```sh
byeclaude migrate --dry-run
byeclaude migrate --apply
codex resume
```

The default includes this project’s sessions, user and project settings, and memory notes from **all local Claude projects**. For this project’s history alone, add `--sessions-only` to both migration commands. The PREVIEW receipt uses example counts.

<br clear="both">

You already found the failing test, tried two fixes and ruled one out. No company should get to make you explain all that again. Open the imported thread in `codex resume` and pick up from the last exchange, including supported tool results.

**Local migration · Zero runtime npm dependencies · No model call during verification · No automatic CLI reports**

## Install the RC

**The RC is distributed via GitHub.** For both permanent commands, build the pinned tag in a separate directory with Node.js `^22.13.0 || >=24.0.0`.

```sh
git clone --branch v0.1.0-rc.2 --depth 1 https://github.com/cookiesheep/byeclaude-kit.git
cd byeclaude-kit
npm ci --ignore-scripts
npm run build:cli
npm install --global --ignore-scripts --install-links ./packages/cli
byeclaude-kit --version
byeclaude --help
```

Expect `0.1.0-rc.2`. Node 22 may warn about experimental `node:sqlite` or TypeScript support. Both `byeclaude-kit` and `byeclaude` run the same CLI. Switch back to your project and run either name alone for the wizard, or add `--json` to a subcommand for scripts.

## What can I take with me?

| What you have | Where it goes | What to check |
| --- | --- | --- |
| Claude Code JSONL | A native Codex thread with title, project path, available timestamps, visible history and model context | Open the thread from the original project after local verification. |
| Codex rollout | A Claude Code transcript with linked records | Some vendor events have no equivalent. Keep the originals for recovery. |
| Claude Code session for OpenCode | An importable v1 or v2 JSON file | Run the matching client’s import command. |
| Claude Web or Desktop exports | Searchable offline HTML, Markdown, memory drafts and continuation capsules | Review excerpts before reuse. Cloud chat lists stay untouched. |
| Rules, skills, commands, MCP and memory | Codex, Gemini CLI or Cursor configuration, plus private review files | Check permissions and scope. New Codex MCP entries start disabled. |

The [migration and recovery guide](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/docs/migration.md) covers Windows, WSL, macOS and Linux, moved projects, custom profiles, multi-part exports and other clients.

## Run just the parts you want

### 1. Try one conversation

Pause clients writing to the project or profile and back up important data. Point `--source` at a private copy of one transcript. This skips unrelated settings. Review the preview, apply, then replace `SESSION_ID` with the ID printed after verification. Save the separate **snapshot ID** for rollback.

```sh
byeclaude migrate --source ../private/session.jsonl --dry-run
byeclaude migrate --source ../private/session.jsonl --apply
codex resume SESSION_ID
```

### 2. Audit local traces

Check Desktop files, worker startup logs, telemetry settings, suspicious instructions and possible plaintext secrets. The audit is read-only and offline.

```sh
byeclaude audit --json
```

### 3. Preview Shield

Choose a directory you have the rights to license. For crawler rules on a site you control, use the second preview separately.

```sh
byeclaude shield --scope packages/owned --holder "Example Team" --dry-run
byeclaude shield --site ./site --edge-only --dry-run
```

Read the [rights, packaging and edge guide](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/docs/shield.md) before applying. The [GitHub Action](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/action.yml) runs on Node 24 and checks Git history for new file headers and dependency license changes. An [agent skill](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/skills/byeclaude-kit/SKILL.md) is also available.

### 4. Print your exit receipt

Save an SVG, a 2280 × 3300 PNG and share text locally. Pick one `--copy` command for X, Hacker News or V2EX. It only copies text to your clipboard. You choose whether to post.

```sh
byeclaude receipt --out ../private/receipt
byeclaude receipt --copy x
byeclaude receipt --copy hn
byeclaude receipt --copy v2ex
```

The receipt shows five counts — newly registered Codex sessions, skills, MCP configurations, memory characters and lines covered by Shield. It leaves out conversations, paths and project names. The stamp records a local run. Review the counts before sharing, since even numbers can identify a project.

By default you get the latest committed migration. Pass `--id MIGRATION_SNAPSHOT --shield-id SHIELD_SNAPSHOT` to combine batches or just `--shield-id SHIELD_SNAPSHOT` for Shield alone.

## Safety, Rollback & Boundaries

**Keep private files private.** The default `~/.byeclaude-kit` directory holds unencrypted snapshots and originals. Keep it, transcripts, previews, diagnostics and archives out of Git. Review imported instructions and executable skills. Gemini and Cursor may launch configured servers on open.

**Know what was verified.** A local Codex app-server reads isolated copies and checks for nonempty turns and matching message text. The kit checks index registration. Public tests use synthetic histories. A successful check covers that input and client version. Some media and vendor-specific events cannot carry over. Continuing in a client may send history to its configured provider.

**Keep your way back.** With an unchanged generated transcript, `recover` can restore source bytes from the private recovery copy. To undo a batch instead, use its snapshot ID. Inspect the preview before applying.

```sh
byeclaude revert --list
byeclaude revert --id SNAPSHOT_ID --dry-run
byeclaude revert --id SNAPSHOT_ID --apply
```

Use the same project, profile and state directory. For external exports or sites, pass the original directory with `--out`. Undo overlapping batches newest first. Later edits and resumed threads can block rollback. Save that work separately before resolving conflicts. A newly created SQLite database can remain empty after rollback.

**Check evidence and rights.** A telemetry setting cannot establish that data was transmitted. A clean audit cannot rule out past activity. Preserve upstream grants. Optional [MITNC-1.1](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE) restricts use and may affect redistribution. The kit itself uses MIT. Site policies only apply on hosts you control. Repository files cannot set policy on `github.com`.

## Live Observatory

[![Static local sample from 2026-12-29 at 07:29 UTC. 14 verified public repositories and 5,330 stars.](https://raw.githubusercontent.com/cookiesheep/byeclaude-kit/v0.1.0-rc.2/docs/observatory-card.svg)](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/docs/observatory-sample.json)

The [sample data](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/docs/observatory-sample.json) comes from a partial local scan of real public repositories on **2026-12-29 at 07:29 UTC**. This static card contains no production aggregates. Each deployment counts three sources separately.

| Signal | Source | Limit |
| --- | --- | --- |
| Public repositories and stars | Full MITNC-1.1 text checked at a pinned GitHub commit | Search coverage is partial. A match can cover a single directory. |
| Sessions and skills | Voluntary reports deduplicated by batch | Self-reported counts cannot establish unique users. |
| ClaudeBot blocks | Signed site reports matching user agent and official IP ranges | Signatures identify a key holder. Only the site observes the traffic. |

From the toolkit checkout after `npm ci`, run `npm run build` and `npm run dev`. Open [127.0.0.1:43103](http://127.0.0.1:43103). The local database starts empty with collection off. The dashboard polls its API while visible. Manual edits in the browser receipt studio stay local and never increase totals.

**CLI reporting is opt-in.** With a trusted `--observatory` origin, `receipt --preview-report` shows the destination, random batch ID, protocol version and two counts. Only a matching `--confirm-report` sends them. The receiver can see your network address. Local rollback cannot retract an accepted report. See the [Pages, Workers, D1 and reporting guide](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/docs/observatory.md) for deployments, badges and verification.

## Develop and verify

Use a full clone for history checks. `npm run prepare` enables the pre-commit scanner if no hook path is set. [CI](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/.github/workflows/ci.yml) covers Ubuntu, Windows and macOS with Node 22.13.0 and 24.19.0 and a pinned Codex client.

```sh
npm ci --ignore-scripts
npm run prepare
npm run verify
npm run test:codex
npm run test:archive
npm run test:workerd
npm run preflight
npm run guard:history
```

`test:codex` uses a local executable and a synthetic profile. `test:archive` exercises the source runner over loopback. `test:workerd` can download the pinned Wrangler tool, which requires Node 22.19+ and runs on Node 24 in CI. `preflight` checks the tarball against tracked sources, tests isolated installs, both aliases and rollback, and never publishes.

To regenerate the logo, both illustrations and the preview receipt, run `npm run build` followed by `npm run art`. The 2280 × 3300 PNG goes to `output/release/rc.2/receipt.png`.

[MIT license](https://github.com/cookiesheep/byeclaude-kit/blob/v0.1.0-rc.2/LICENSE) · Independent community project, unaffiliated with Anthropic or OpenAI.
