# ByeClaude Kit

**换掉 Claude，接着上一句写代码。**

[English](README.md) · [迁移与恢复](docs/migration.md) · [体检与 Shield](docs/shield.md) · [观测站部署](docs/observatory.md)

[![CI](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/toolkit-MIT-333333)](LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-24.14%2B-237a51)

<img align="right" width="224" alt="热敏纸交割单示意图，标有 PREVIEW，数字均为演示输入" src="docs/receipt.svg">

把 Claude Code 的历史对话、工具结果和工作规则搬进 Codex。先看哪些文件会变，再用本机客户端验证历史能读出来。源文件保留在原处，写入可以按批次回退。

```sh
byeclaude migrate --dry-run
byeclaude migrate --apply
codex resume
```

请先安装，再回到要迁移的项目中运行。**看完预览再执行第二行。** 默认处理当前项目的会话、项目与全局配置，还会按项目整理所有本地记忆。第一次只想搬当前项目的对话，两条迁移命令都加 `--sessions-only`。

**本地优先 · 运行时零 npm 依赖 · 验收不调用模型 · 默认不上报**

右侧小票标有 PREVIEW，数字仅用于演示。

<br clear="both">

## 安装候选版

准备 Git、Node.js 24.14+ 和 npm。迁入 Codex 原生会话还需要安装 [Codex CLI](https://developers.openai.com/codex/cli/)。目前从 Git 标签构建。**本项目尚未发布到 npm**，请避免直接执行来源未经核实的同名包。

```sh
git clone --branch v0.1.0-rc.1 --depth 1 https://github.com/cookiesheep/byeclaude-kit.git
cd byeclaude-kit
npm ci --ignore-scripts
npm run build
npm install --global --ignore-scripts ./packages/cli --install-links
byeclaude-kit --version
byeclaude --help
```

两个命令指向同一个入口，预期版本为 `0.1.0`。安装后切回自己的项目目录，直接运行 `byeclaude` 可打开交互向导。脚本调用可为子命令添加 `--json`。

## 哪些东西能带走

| 手里的内容 | 能拿到什么 | 需要留意 |
| --- | --- | --- |
| Claude Code JSONL | 可在 Codex 选择器打开的会话，保留标题、目录、可用的源时间、可见消息与模型上下文 | 本机 app-server 在隔离副本上验收非空轮次与消息正文。通过后才提示续聊。 |
| Codex rollout | 符合 Claude Code 父子记录结构的新会话文件 | 专有事件可能无法对等转换。目标文件未改动时，`recover` 可提取原始字节。 |
| 要转到 OpenCode 的对话 | v1 或 v2 原生导入 JSON | 用对应客户端执行导入。 |
| Claude Desktop / Web 导出 | 可全文检索的离线 HTML、Markdown、记忆审阅稿与续聊胶囊 | 先核对摘录再复制，云端聊天列表保持原样。 |
| 规则、技能、命令、MCP 与记忆 | Codex、Gemini CLI、Cursor 对应配置或待审草稿 | 检查生效范围、命令和权限。新增 Codex MCP 服务默认禁用。 |

[迁移与恢复指南](docs/migration.md)列出了 Windows、WSL、macOS 和 Linux 的路径覆盖、目录搬迁、多份 ZIP、跨客户端格式和限制。公开测试使用合成对话。一次回读通过所能证明的是该输入与被测客户端兼容。

## 四步交割，各自可单独执行

**1 · 搬家与续聊**　先暂停正在写入的客户端，备份重要数据。想先试一条对话，可以指定一份私有副本。保留用于回退的快照 ID，`codex resume` 使用另一个会话 ID。

```sh
byeclaude migrate --source ../private/session.jsonl --dry-run
byeclaude migrate --source ../private/session.jsonl --apply
codex resume
```

**2 · 只读体检**　区分 Desktop 残留、进程启动记录、遥测配置、异常指令与疑似明文凭证。配置本身不能证明数据已发出，未检出也不能排除历史行为。

```sh
byeclaude audit --json
```

**3 · 可选 Shield**　维护者可单独选中有权授权的目录，保留旧模块和上游的原始许可。[MITNC-1.1](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE) 含用途限制，可能影响发行。本工具自身采用 MIT。独立站策略只适用于自己控制的域名，仓库内的 `robots.txt` 无法管控 `github.com`。

```sh
byeclaude shield --scope packages/owned --holder "Example Team" --dry-run
byeclaude shield --site ./site --edge-only --dry-run
```

写入前请阅读[权属、发包与边缘部署指南](docs/shield.md)。其中也列出了用于检查新增文件头和依赖许可漂移的 [GitHub Action](action.yml)，以及 [Agent Skill](skills/byeclaude-kit/SKILL.md) 的安装方法。

**4 · 打印分手交割单**　默认选择最近一次已提交的迁移。合并两批时同时传入 `--id MIGRATION_SNAPSHOT --shield-id SHIELD_SNAPSHOT`。只传 `--shield-id` 时，小票仅统计许可头覆盖行数。离线生成 SVG、2280 × 3300 PNG 和文案。印章表示本机处理结果。复制文案不会代发帖子。

```sh
byeclaude receipt --out ../private/receipt
byeclaude receipt --copy x
```

还支持 `xiaohongshu`、`v2ex` 和 `hn`。图片只展示新增 Codex 会话、技能、MCP 配置、记忆字符和指定 Shield 批次覆盖行数。分享前请确认这些数字本身也适合公开。

## 后悔了怎么办

```sh
byeclaude revert --list
byeclaude revert --id SNAPSHOT_ID --dry-run
byeclaude revert --id SNAPSHOT_ID --apply
```

沿用相同的项目和配置目录。外部导出或站点需用 `--out` 指定原目录。多个批次影响同一文件时，从最近一批开始回退。后续编辑或已续聊的记录可能触发冲突保护，请先另存新工作。首次初始化的 SQLite 可能保留空库。

**私有资料请留在本机。** 默认状态目录 `~/.byeclaude-kit` 含未加密的快照和原始记录。请勿提交状态目录、导出包、诊断输出或离线档案。导入的规则、技能和历史指令都需审阅。Gemini 和 Cursor 打开项目时可能启动已配置的服务。真正续聊时，目标客户端可能将历史发送至其模型提供商。

## ByeClaude Live Observatory

在已构建的工具仓库运行 `npm run dev`，打开 `http://127.0.0.1:43103`。本地数据库从空白开始，可阅读核验方法并试用小票工作室。手填预览不会计入任何看板指标。

| 分区 | 计数来源 | 可信边界 |
| --- | --- | --- |
| 公开仓库与星标 | 在 GitHub 公开仓库的固定提交核验完整许可正文，证据页可点击回查 | 搜索覆盖有限，子目录许可可能只覆盖仓库的一部分。 |
| 撤离会话与技能 | 用户主动预览确认，按随机批次去重 | 属于用户自报，无法据此计算独立人数。 |
| ClaudeBot 拦截 | 参与站点同时匹配 UA 和官方 IP 段后签名上报 | 签名验证站点持钥，服务端无法独立还原原始流量。 |

[部署和数据说明](docs/observatory.md)涵盖 Pages、Workers、D1、采集器和徽章。`receipt --preview-report` 展示接收地址、随机批次 ID、协议版本和两个计数。只有传入匹配的 `--confirm-report` 确认码才会发送。接收端可见请求的网络地址。

## 开发与验收

历史检查需要完整克隆。`npm run prepare` 会在尚未配置钩子目录时启用提交前扫描。[CI 工作流](.github/workflows/ci.yml)在 Ubuntu、Windows 和 macOS 上用固定版本的 Codex 原生程序验收恢复链路。

```sh
npm ci --ignore-scripts
npm run prepare
npm run verify
npm run test:codex
npm run test:workerd
npm run preflight
npm run guard:history
```

`test:codex` 使用本机程序和合成配置目录。`test:workerd` 可能下载指定版本的 Wrangler。`preflight` 根据已跟踪源码核对实际 tarball，在临时目录测试两种安装方式、双别名和回退，全程不发包。

[MIT 许可](LICENSE) · 独立社区项目，与 Anthropic 和 OpenAI 无隶属关系。
