# Migration and recovery · 迁移与恢复

For `v0.1.0-rc.1` with `byeclaude-kit` installed. `byeclaude` is the same command. Run examples from the project root. Replace uppercase placeholders and example filenames with your own.

适用于已安装 CLI 的 `v0.1.0-rc.1`。`byeclaude` 是同一命令的简写。在项目根目录运行，按实际情况替换大写占位符和示例文件名。

## First session · 先试一个会话

```sh
byeclaude migrate --source ../private/session.jsonl --dry-run
byeclaude migrate --source ../private/session.jsonl --apply
codex resume SESSION_ID
```

Read the preview before applying. Keep the **snapshot ID** for rollback. Use the **session ID** printed with `codex resume` to continue in the recorded project. A successful Codex import checks visible message text and nonempty turns with a local app-server on isolated copies, then checks the registered index. Verification sends no model prompt. Continuing in a client can send history to its configured provider and change local files.

先检查预览，再执行写入。记下用于回退的**快照 ID**。回到原项目，使用输出里 `codex resume` 后的**会话 ID** 续聊，或直接运行 `codex resume` 打开选择器。导入时，本机 Codex 在隔离副本上核对消息和非空轮次，随后检查索引登记。验收不发起模型推理。真正续聊可能把历史交给目标客户端的模型服务，也可能修改本地文件。

## Choose the scope · 选择范围

These commands preview changes. Add `--apply` after review. Use `--json` for machine-readable results. Keep previews private because filenames, hashes and identifiers can identify work.

以下命令默认预览，检查后再加 `--apply`。`--json` 输出便于脚本处理。预览含文件名、摘要和标识符，请勿公开。

```sh
byeclaude migrate
byeclaude migrate --sessions-only --all-projects
byeclaude migrate --source ../private/one.jsonl --source ../private/two.jsonl --all-history
byeclaude migrate --source ../private/moved.jsonl --project . --relocate
byeclaude migrate --assets-only --to codex,gemini,cursor
```

| Selection · 选项 | Effect · 行为 |
| --- | --- |
| Default · 默认 | Current project’s Claude Code sessions to Codex, plus user and project assets. 当前项目会话迁入 Codex，同时处理用户和项目配置。 |
| `--source FILE` | Repeat for explicit transcripts. `--source` and `--archive` exclude assets unless `--include-assets` is set. 可重复指定文件。显式输入默认跳过配置，需一起迁移时加 `--include-assets`。 |
| `--relocate` | With `--source`, bind to the selected `--project` directory. 指定源文件后可重新绑定到现有项目目录，历史正文中的旧路径保持原样。 |
| `--all-projects` | Discover across Claude project folders. Missing or unknown directories are skipped. Cannot combine with `--source`. 扫描各项目会话，跳过无法确定或已不存在的目录。与 `--source` 互斥。 |
| `--all-history` | Follow available parent links past compaction. The default stops at the latest boundary. 沿可用父链继续回溯压缩前的历史，默认停在最近的压缩边界。旁支、已删除和缺失记录无法保证重建。 |
| `--sessions-only` / `--assets-only` | Select only history or only configuration. Assets include memory notes from **all** Claude project folders. 分别仅迁移历史或仅迁移配置。配置包含**所有** Claude 项目的私有记忆笔记。 |

## Destination formats · 目标格式

| Input → target · 输入与目标 | Output · 交付物 |
| --- | --- |
| Claude Code → Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-…-ID.jsonl`, `session_index.jsonl` and `threads` in the compatible `state_*.sqlite`. UTC directory, visible events and model context. 按 UTC 归档，分别保留可见历史与模型上下文，登记标题和项目目录。 |
| Codex → Claude Code | `~/.claude/projects/SLUG/ID.jsonl` with new linked record IDs. Requires an explicit Codex rollout. 按指定的 Codex 日志生成新的父子记录链，客户端中的续聊效果需自行核验。 |
| Claude Code → OpenCode | `STATE/exports/opencode/ses_….json` by default. Import the generated file with the matching client. 默认生成 v2 文件，需用对应版本的客户端导入。 |
| Desktop / Web → offline · 离线 | `STATE/exports/archive/index.html` plus Markdown, `MEMORY.md` and `capsules/` where applicable. 可全文检索，保留本地档案并生成记忆审阅稿和续聊胶囊。 |

```sh
byeclaude migrate --to claude --source ../private/rollout.jsonl
byeclaude migrate --to opencode --source ../private/session.jsonl --opencode-format v2 --out ../private/oc2
byeclaude migrate --to opencode --source ../private/session.jsonl --opencode-format v1 --out ../private/oc1
```

After applying, run the matching import from the destination project. Replace `ses_ID.json` with the generated filename.

执行写入后，在目标项目中选用对应的导入命令。将 `ses_ID.json` 换成实际文件名。两种格式使用各自的输出目录。

```sh
opencode session import ../private/oc2/ses_ID.json --standalone
opencode import ../private/oc1/ses_ID.json
```

Source times are retained where available. Missing times use nearby records or file modification time. Some media, encrypted reasoning and vendor-specific events cannot be represented across clients. Keep all original files.

优先保留原始时间，缺失时参考相邻记录或文件修改时间。部分媒体、加密推理和专有事件无法跨客户端等价表示。请保留源文件和私有恢复数据。

### Desktop / Web

```sh
byeclaude migrate --archive ../private/part-1.zip --archive ../private/part-2.zip --out ../private/archive
byeclaude migrate --archive ../private/conversations.json --archive ../private/memory.md
```

Choose one example. Open `index.html` locally. Review the cited preferences and any capsule before copying it into a new chat. Closed or empty chats have no capsule. No cloud chat list is modified. Choose a fresh folder for changed exports.

任选一组输入。写入后在本机打开 `index.html`。复制胶囊到新会话前，先核对偏好来源和敏感内容。已关闭或空白的会话不会生成胶囊。云端聊天列表保持原样。导出内容变化后，选用空目录或先回退旧档案。

## Assets and trust · 配置与权限

| Source · 来源 | Codex | Gemini CLI | Cursor |
| --- | --- | --- | --- |
| `CLAUDE.md`, `.claude/CLAUDE.md`, `.claude/rules/*.md` | `AGENTS.md` | `GEMINI.md` | `.cursor/rules/*.mdc` |
| `.claude/skills/` | `.agents/skills/` | `.gemini/skills/` | `.cursor/skills/` |
| `.claude/commands/*.md` | Explicit skills · 手动调用的技能 | `.gemini/commands/*.toml` | `.cursor/commands/*.md` |
| MCP servers · 服务 | `.codex/config.toml` | `.gemini/settings.json` | `.cursor/mcp.json` |

- **Scope · 作用域** — Rows show project paths for a single target. Global rules go to `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md` or a Cursor draft for manual import. File-specific triggers can become conditional references. Existing or edited content may require review. 表中为单目标项目路径。全局规则写入对应用户目录，Cursor 全局规则需手动导入。文件级触发条件可能转为条件引用，需核对范围与冲突。
- **Skills · 技能** — Multiple asset targets share `.agents/skills/`, or `~/.agents/skills/` for user skills. Selecting Codex turns portable commands into explicit skills. Check discovery and invocation policies in every client. 多目标共用技能目录。选中 Codex 时，兼容命令转成需显式调用的技能。请检查各客户端是否能发现技能并遵守调用限制。
- **MCP** — Sources include `~/.claude.json`, its matching project entry, `.mcp.json` and `.claude/settings*.json`. Local definitions take precedence over shared and user definitions. Supported private or disabled entries go to `STATE/mcp-review/`. Suspected secrets are blocked. Codex entries start disabled. Gemini and Cursor may launch servers on open. 先核对命令、参数、环境变量引用和权限。优先级为项目本地、项目共享、用户全局。疑似明文凭证会被拦截，可映射的私有或禁用项进入私有审阅目录。Codex 新增服务默认禁用，Gemini 和 Cursor 打开项目时可能启动服务。钩子和授权策略需单独配置。
- **Memory · 记忆** — `~/.claude/projects/*/memory/*.md` stays separated by project under `STATE/assets/memory/`. Start with `STATE/assets/MEMORY.md`. Inspect private drafts under `STATE/assets/review/`. 原始笔记按项目隔离，先查阅私有索引。检查草稿后再决定是否启用。

## Paths · 路径

`~` means `%USERPROFILE%` on Windows or the macOS, Linux or WSL home. `STATE` denotes private kit storage. Use native paths for `--source`, `--archive` and `--out`. Relative paths resolve from the shell’s current directory.

`~` 表示 Windows 用户目录或 macOS、Linux、WSL 的主目录。`STATE` 指工具私有状态目录。输入输出文件使用当前系统路径，相对路径以命令执行目录为准。

| Default · 默认 | Environment · 环境变量 | Override · 命令行 |
| --- | --- | --- |
| `~` | `USERPROFILE` / `HOME` | `--home` |
| Current directory · 当前目录 | — | `--project` |
| `~/.claude` | `CLAUDE_CONFIG_DIR` | `--claude-home` |
| Claude project folder name · 项目目录名 | `CLAUDE_CODE_PROJECT_DIR_NAME` | `--project-slug` |
| `~/.codex` | `CODEX_HOME` | `--codex-home` |
| Codex home · Codex 目录 | `CODEX_SQLITE_HOME` | `--sqlite-home` |
| `~/.gemini` | `GEMINI_CLI_HOME` + `/.gemini` | `--gemini-home` |
| `~/.cursor` | — | `--cursor-home` |
| `~/.byeclaude-kit` | `BYECLAUDE_HOME` | `--state-dir` |
| Codex on PATH · 本机 Codex | `CODEX_BIN` | `--codex-bin` |

`--home` ignores application directory environment overrides. For a separate test profile, also pass `--project`. Codex session imports require a local Codex executable. Supply an absolute binary path if needed, an `.exe` on Windows. Use `--provider ID` for a configured Codex provider other than the default `openai`.

`--home` 会忽略应用目录环境变量。测试隔离配置时也应指定 `--project`。迁入 Codex 会话需要本机客户端，可指定绝对可执行文件路径，Windows 使用 `.exe`。如使用自定义 Codex 服务，传入已配置的 `--provider ID`。在 WSL 和 Windows 间搬家时，请核对映射后的工作目录，必要时用 `--relocate`。

## Recover or undo · 恢复原文或撤销写入

**Recover · 提取原文** — Before resuming or reverting, use the generated session ID and the exact generated file. Replace `../private/unchanged.jsonl` with its path. `--out` must be a **new file**. This restores the input bytes from `STATE/recovery/SESSION_ID.json` after digest checks.

在续聊或回退前，用**生成的会话 ID** 和未改动的目标文件提取源字节。把示例源路径替换为目标文件路径。`--out` 必须指向**新文件**。摘要不符时停止。

```sh
byeclaude recover --id SESSION_ID --source ../private/unchanged.jsonl --out ../private/original.jsonl --dry-run
byeclaude recover --id SESSION_ID --source ../private/unchanged.jsonl --out ../private/original.jsonl --apply
```

**Revert · 回退快照** — Use a **snapshot ID** from `revert --list`. Reuse the same profile, project and state paths. For an external export or site, pass its original **directory** as `--out`. Omit `--out` for default locations. Without an ID, the latest active snapshot is selected.

使用 `revert --list` 列出的**快照 ID**。沿用原配置目录、项目和状态目录。自定义导出或站点路径用 `--out` 指向原来的**目录**，默认位置可省略。未指定 ID 时选取最近的活动快照。

```sh
byeclaude revert --list
byeclaude revert --id SNAPSHOT_ID --out ../private/archive --dry-run
byeclaude revert --id SNAPSHOT_ID --out ../private/archive --apply
```

Undo overlapping changes newest first. Edited files, renamed sessions or changed thread rows can block rollback. Save later work separately and inspect the conflict. A newly initialized SQLite database may remain empty to protect other sessions. Keep `STATE`, chat exports and backups private. Local recovery copies contain original data and are **unencrypted**.

重叠写入按时间倒序回退。文件编辑、会话改名或索引记录变化会触发保护。先另存后续工作并排查冲突。首次创建的 SQLite 数据库可能保留空库，以保护其他会话。私有状态、导出和备份均可能含敏感内容，恢复副本含原文且**未加密**。
