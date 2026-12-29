# <img src="docs/hero.svg" width="100%" alt="ByeClaude Kit · 告别 Claude，带走会话、技能、MCP 和记忆">

**Claude，我不用了。我的工作，我带走。**

本地会话能去 **Codex 或 OpenCode**。规则、技能和 MCP 能搬到 **Codex、Gemini CLI 或 Cursor**。

[![CI](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/cookiesheep/byeclaude-kit/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/toolkit-MIT-333333)](LICENSE)
![Node.js](https://img.shields.io/badge/Node.js-%5E22.13.0%20%7C%7C%20%3E%3D24.0.0-237a51)
[English](README.md)

## 快速开始

在项目目录用 npm 和 Node.js 22.13+ LTS 或 24+ 运行**候选版向导**。`npx byeclaude-kit` 留到正式发布 npm 后使用。

```sh
npx --yes --ignore-scripts https://codeload.github.com/cookiesheep/byeclaude-kit/tar.gz/v0.1.0-rc.2
```

<img align="right" width="158" alt="标有 PREVIEW 的分手交割单，数字均为演示值" src="docs/receipt.svg">

向导从 GitHub 指定标签临时运行，原始对话留在原处。核对文件清单后再输入 `yes`。

**想在 Codex 原生续聊？** 先[安装候选版](#安装候选版)和 [Codex CLI](https://developers.openai.com/codex/cli/)，再回到项目目录。先看预览再写入，回读通过后续聊。

```sh
byeclaude migrate --dry-run
byeclaude migrate --apply
codex resume
```

默认处理当前项目的会话、用户和项目配置，以及**所有本地 Claude 项目**的记忆笔记。只想带走当前项目的对话，给两条迁移命令都加上 `--sessions-only`。右侧 PREVIEW 小票使用演示数字。

<br clear="both">

哪个测试挂了，试过哪两种修法，哪条路已经走不通，你都查过了。凭什么换家公司的工具，就得从头交代一遍？用 `codex resume` 打开导入的会话，翻到上一轮对话和能迁移的工具结果，接着写代码。

**本地迁移 · 运行时零 npm 依赖 · 验收不调用模型 · CLI 默认不上报**

## 安装候选版

**候选版通过 GitHub 分发。** 要长期使用两个命令，请在项目外另选一个目录，用 Git 拉取指定标签并构建。需要 Node.js `^22.13.0 || >=24.0.0`。

```sh
git clone --branch v0.1.0-rc.2 --depth 1 https://github.com/cookiesheep/byeclaude-kit.git
cd byeclaude-kit
npm ci --ignore-scripts
npm run build:cli
npm install --global --ignore-scripts --install-links ./packages/cli
byeclaude-kit --version
byeclaude --help
```

预期版本为 `0.1.0-rc.2`。Node 22 可能提示 `node:sqlite` 或 TypeScript 支持仍为实验性功能。`byeclaude-kit` 和 `byeclaude` 指向同一个 CLI。切回自己的项目目录，直接运行任一命令即可进入向导。脚本调用时可给子命令加 `--json`。

## 哪些东西能带走？

| 手里的内容 | 迁移去向 | 如何检查 |
| --- | --- | --- |
| Claude Code JSONL | Codex 原生会话，保留标题、项目目录、可用的源时间、可见历史和模型上下文 | 本机验收通过后，从原项目打开会话。 |
| Codex rollout | 按父子关系串联记录的 Claude Code 会话文件 | 部分专有事件无法对等转换，请保留原件。 |
| 想转到 OpenCode 的 Claude Code 会话 | 可导入的 v1 或 v2 JSON 文件 | 用对应版本的客户端执行导入。 |
| Claude Web 或 Desktop 导出 | 可搜索的离线 HTML、Markdown、记忆审阅稿和续聊胶囊 | 复用前先核对摘录，云端会话列表保持原样。 |
| 规则、技能、命令、MCP 和记忆 | Codex、Gemini CLI 或 Cursor 配置，以及私有审阅稿 | 确认权限和生效范围，新增 Codex MCP 服务默认禁用。 |

[迁移与恢复指南](docs/migration.md)列出了 Windows、WSL、macOS 和 Linux 的路径设置，也介绍了项目改目录、自定义配置、多份导出包和其他客户端的用法。

## 按需单独运行

### 1. 先试一条对话

先暂停正在写入项目或配置的客户端，备份重要数据。用 `--source` 指定一份会话的私有副本，默认跳过无关配置。先看预览，再执行写入。将 `SESSION_ID` 换成验收通过后打印的会话 ID，另存用于回退的**快照 ID**。

```sh
byeclaude migrate --source ../private/session.jsonl --dry-run
byeclaude migrate --source ../private/session.jsonl --apply
codex resume SESSION_ID
```

### 2. 只读体检

离线检查 Desktop 文件、进程启动日志、遥测配置、异常指令和疑似明文凭证。

```sh
byeclaude audit --json
```

### 3. 预览 Shield

第一条命令只选你有权授权的目录。需要为自己控制的站点生成爬虫策略时，单独运行第二条预览。

```sh
byeclaude shield --scope packages/owned --holder "Example Team" --dry-run
byeclaude shield --site ./site --edge-only --dry-run
```

写入前请阅读[权属、发包与边缘部署指南](docs/shield.md)。[GitHub Action](action.yml) 使用 Node 24，从 Git 历史检查新增文件头和依赖许可变化。也可安装 [Agent Skill](skills/byeclaude-kit/SKILL.md)。

### 4. 打印分手交割单

在本机保存 SVG、2280 × 3300 PNG 和分享文案。从 X、Hacker News 和 V2EX 的 `--copy` 命令中任选一条，文案只会复制到剪贴板。发不发，由你决定。

```sh
byeclaude receipt --out ../private/receipt
byeclaude receipt --copy x
byeclaude receipt --copy hn
byeclaude receipt --copy v2ex
```

小票只列五个数字，分别是新增 Codex 会话数、技能数、MCP 配置数、记忆字符数和 Shield 许可头覆盖行数。对话、路径和项目名都不会印在上面。印章表示本机处理结果。数字组合也可能暴露项目身份，分享前请先核对。

默认打印最近一次已提交的迁移。合并两批时传入 `--id MIGRATION_SNAPSHOT --shield-id SHIELD_SNAPSHOT`。只看 Shield 时，单独传入 `--shield-id SHIELD_SNAPSHOT`。

## 安全、回退与能力边界

**保护私有资料。** 默认目录 `~/.byeclaude-kit` 里存有未加密的快照和原始记录。请勿把它和对话、预览、诊断输出、离线档案提交到 Git。先审阅导入的指令和可执行技能。Gemini 和 Cursor 打开项目时可能启动已配置的服务。

**弄清验收范围。** 本机 Codex app-server 在隔离副本上核对非空轮次和消息正文，工具再检查索引登记。公开测试使用合成对话。一次回读通过只能说明这份输入与该版本客户端兼容。部分媒体和专有事件无法等价转移。真正续聊时，目标客户端可能把历史发给配置的模型服务商。

**给自己留条退路。** 生成的会话文件未改动时，`recover` 可以从私有恢复副本提取原始字节。要撤销整批写入，用该批次的快照 ID，核对回退预览后再执行。

```sh
byeclaude revert --list
byeclaude revert --id SNAPSHOT_ID --dry-run
byeclaude revert --id SNAPSHOT_ID --apply
```

沿用原项目、配置和状态目录。外部导出或站点还需用 `--out` 指向原目录。多个批次影响同一文件时，从最近一批开始回退。后续编辑或已续聊的会话可能触发冲突保护，请先另存新工作再排查。首次创建的 SQLite 数据库回退后可能保留空库。

**分清证据和权属。** 遥测配置无法证明数据已经发出，体检未发现异常也不能排除历史行为。请保留上游原有授权。可选的 [MITNC-1.1](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE) 含用途限制，可能影响发行。工具本身采用 MIT 许可。站点策略只适用于自己控制的域名，仓库文件无法管控 `github.com`。

## Live Observatory 观测站

[![2026-12-29 07:29 UTC 本地静态样本，核验了 14 个公开仓库，共 5,330 颗星](docs/observatory-card.svg)](docs/observatory-sample.json)

[样本数据](docs/observatory-sample.json)来自 **2026-12-29 07:29 UTC** 的一次本地扫描，覆盖了部分真实公开仓库。这张静态卡片不含生产环境汇总数据。每个观测站实例分别统计以下三类数据。

| 指标 | 数据来源 | 可信边界 |
| --- | --- | --- |
| 公开仓库和星标 | 在 GitHub 固定提交核验 MITNC-1.1 许可全文 | 搜索覆盖有限，一个子目录符合也会计入。 |
| 迁移会话和技能 | 用户自愿上报，按批次去重 | 自报数字无法推算独立人数。 |
| ClaudeBot 拦截 | 参与站点同时匹配 UA 和官方 IP 段后签名上报 | 签名只能证明上报方持有密钥，原始流量只有站点能观察到。 |

在已运行 `npm ci` 的工具仓库里，依次执行 `npm run build` 和 `npm run dev`，打开 [127.0.0.1:43103](http://127.0.0.1:43103)。本地数据库从空白开始，采集默认关闭。看板可见时会轮询接口。网页小票工作室的手填内容留在浏览器里，不计入看板。

**CLI 上报需主动确认。** 用 `--observatory` 指定可信站点后，`receipt --preview-report` 会展示接收地址、随机批次 ID、协议版本和两个计数。只有传入匹配的 `--confirm-report` 确认码才会发送。接收端可见你的网络地址，本地回退无法撤回已接受的上报。可在[部署与上报指南](docs/observatory.md)查看 Pages、Workers、D1、徽章和核验方法。

## 开发与验收

历史检查需要完整克隆。`npm run prepare` 会在尚未配置钩子目录时启用提交前扫描。[CI 工作流](.github/workflows/ci.yml)覆盖 Ubuntu、Windows 和 macOS，使用 Node 22.13.0、24.19.0 和固定版本的 Codex 客户端。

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

`test:codex` 使用本机程序和合成配置目录。`test:archive` 通过本机回环地址试跑源码入口。`test:workerd` 可能下载指定版本的 Wrangler，它需要 Node 22.19 以上版本，CI 在 Node 24 上运行该项。`preflight` 按已跟踪源码核对实际 tarball，在隔离目录测试安装、双命令和回退，全程不发包。

运行 `npm run build` 后执行 `npm run art`，即可重绘标志、两张插图和预览小票。2280 × 3300 PNG 保存在 `output/release/rc.2/receipt.png`。

[MIT 许可](LICENSE) · 独立社区项目，与 Anthropic 和 OpenAI 无隶属关系。
