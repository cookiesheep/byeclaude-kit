# ByeClaude Live Observatory · 观测站运维手册

[English README](../README.md) · [中文首页](../README.zh-CN.md) · [Worker](../apps/api/src/index.ts) · [Pages](../apps/observatory/src/main.ts)

Run locally first. Hosting and reporting are optional. Each deployment owns its D1 data. The three totals measure verified public repositories, voluntary migration reports and signed site reports separately.

建议先在本机试跑。部署和上报均可选，各实例使用自己的 D1 数据。看板分别显示公开仓库核验结果、自愿迁移上报和站点签名拦截。三个来源独立计数。

## 1 · Local checks / 本机验收

Start at the repository root with Node.js 22.13+ LTS or 24+ and npm. The tests use temporary data. The optional `test:workerd` downloads pinned Wrangler 4.177.0 when needed and uses local D1. That tool requires Node 22.19 or newer. CI uses Node 24 for this step. No Cloudflare account is required.

在仓库根目录使用 Node.js 22.13+ LTS 或 24+，以及 npm。测试只用临时数据。可选的 `test:workerd` 会按需下载固定版 Wrangler 4.177.0，在本地 D1 验证，无需 Cloudflare 账号。该工具要求 Node 22.19 或更高版本，CI 使用 Node 24 完成此步骤。

```sh
npm ci --ignore-scripts
npm run build
npm run test:observatory
npm run test:workerd
npm run dev
```

Open [127.0.0.1:43103](http://127.0.0.1:43103). The default uses in-memory SQLite with collection off. The initial repository tally stays blank until a scan runs. Stop with Ctrl+C before changing modes.

打开[本地页面](http://127.0.0.1:43103)。默认使用内存 SQLite，采集关闭，首次采集前仓库数显示横线。按 Ctrl+C 停止后可切换到下列模式。

| Command / 命令 | Effect / 作用 |
| --- | --- |
| `npm run dev -- --persist` | Reopen `output/observatory.sqlite` without a timer. 读取或创建持久库，不启用定时任务。 |
| `npm run dev -- --persist --repo OWNER/REPO --once` | Queue a public GitHub name, run one sweep and exit. 可重复传入 `--repo`，一次任务未必清空队列。 |
| `npm run dev -- --persist --collect --port 43103` | Sweep at startup and every five minutes. 启动时和之后每五分钟核验一次。 |

Only `--collect` passes the local process's `GITHUB_TOKEN` to the collector. Without it, each sweep checks at most two queued or due repositories. With it, a sweep can issue one search and check up to eight repositories. Keep a stable private `RATE_SECRET` when persisting jobs. The local fallback changes on restart and pending encrypted names become unreadable. Keep this development server on loopback.

本地只有 `--collect` 会读取进程环境中的 `GITHUB_TOKEN`。无令牌时每轮最多检查两个已排队或到期仓库，有令牌时每轮最多发起一次搜索并检查八个仓库。需要跨重启保留待查任务时，请通过环境注入固定的 `RATE_SECRET`。默认临时密钥重启后会变化，旧队列无法解密。本地服务仅供回环地址访问。参考[启动脚本](../scripts/observatory.mjs)。

## 2 · Optional Cloudflare deployment / 可选生产部署

The remaining deployment commands create or update live resources. Use an account you control, check resource names and quotas first, and isolate staging from production. Reuse existing resources only when they belong to this installation. Keep all secret values out of CLI arguments, Git, browser code and screenshots.

以下部署命令会创建或修改线上资源。先核对账号、配额和资源名，隔离测试与生产环境。已有资源只在确认属于本实例时复用。密钥只通过安全提示或平台密钥管理输入，不写进参数、Git、前端或截图。

### A · D1 and Worker / 创建数据表与后端

From the repository root, sign in and create the database once. For an existing D1 database, skip creation and back it up before applying SQL. See [D1 setup](https://developers.cloudflare.com/d1/get-started/) and [D1 commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/).

从仓库根目录进入后端，登录后只需建库一次。已有数据库跳过创建步骤，执行 SQL 前先备份。

```sh
cd apps/api
npx wrangler@4.177.0 login
npx wrangler@4.177.0 whoami
npx wrangler@4.177.0 d1 create byeclaude-observatory --update-config=false
```

Copy [wrangler.toml](../apps/api/wrangler.toml) to `apps/api/wrangler.local.toml` in the same directory. Replace the placeholder `database_id` in this ignored copy with the returned ID. Keep binding `DB`. Run both [counter](../apps/api/schema.sql) and [collector](../apps/api/repositories.sql) schemas before deploying. Inspect the [dry run](https://developers.cloudflare.com/workers/wrangler/commands/workers/) first.

把后端的 `wrangler.toml` 复制到同目录下受 Git 忽略的 `wrangler.local.toml`。只在副本内填写实际 `database_id`，绑定名保留 `DB`。依次执行计数和采集两份表结构，先检查预构建结果，再发布。

```sh
npx wrangler@4.177.0 d1 execute byeclaude-observatory --remote --file=./schema.sql --config wrangler.local.toml
npx wrangler@4.177.0 d1 execute byeclaude-observatory --remote --file=./repositories.sql --config wrangler.local.toml
npx wrangler@4.177.0 deploy --dry-run --config wrangler.local.toml
npx wrangler@4.177.0 deploy --config wrangler.local.toml
npx wrangler@4.177.0 secret put RATE_SECRET --config wrangler.local.toml
```

Set optional [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/) with the same `secret put` command, replacing only the variable name. Each update activates a new Worker version. Keep `workers_dev` and `preview_urls` disabled. The Worker runs a five-minute cron. Publish the Pages entry point after configuring the Worker.

可选密钥沿用最后一条命令，只替换变量名。每次设置都会发布新的 Worker 版本。保持 `workers_dev` 与 `preview_urls` 关闭。Worker 每五分钟执行定时任务，配好后再开放 Pages 入口。

| Worker secret / 后端密钥 | Purpose / 用途 |
| --- | --- |
| `RATE_SECRET` | Reporting and queue encryption require a stable secret of at least 32 random bytes. Rotating it invalidates pending jobs. 上报限流与队列加密均需此密钥，轮换会使待查任务失效。 |
| `GITHUB_TOKEN` | Enables public repository and code search. Use a dedicated read-only token with public access only. 仅供公开检索，使用权限最小、无私库访问权的独立只读令牌。 |
| `SITE_KEYS` | Optional JSON object mapping opaque site IDs to unique signing keys. 可选 JSON 对象，每个站点 ID 映射到自己的签名密钥，禁止跨站复用。 |

### B · Pages and service binding / 发布页面与绑定服务

From `apps/api`, switch to `apps/observatory`. [Pages Functions](https://developers.cloudflare.com/pages/get-started/direct-upload/) must be included in the upload. Run Wrangler beside `functions/` and upload only the built `dist` for static assets. Create the Pages project once. Change its name in both the [Pages config](../apps/observatory/wrangler.toml) and commands if needed.

从上一步的 `apps/api` 切换到前端目录。在 `functions/` 的同级目录运行 Wrangler，静态文件只取 `dist`。仅首次运行创建项目命令。若更换 Pages 项目名称，请同步修改前端配置和命令。

```sh
cd ../observatory
npx wrangler@4.177.0 pages project create byeclaude-observatory --production-branch main
npx wrangler@4.177.0 pages deploy dist --project-name byeclaude-observatory --branch main
```

The [service binding](https://developers.cloudflare.com/pages/functions/bindings/) `OBSERVATORY_API` must target the deployed Worker `byeclaude-api` in the same account. Changing the Worker name requires updating `service` in the Pages config. Keep the public UI and `/v1/*` on one trusted HTTPS origin. Verify `/`, `/method`, `/receipt` and `/v1/summary` on the returned URL. If the summary returns HTML, check the Functions upload. For 503, check the binding, both schemas and required secrets.

同一账号下的服务绑定 `OBSERVATORY_API` 指向 Worker `byeclaude-api`。Worker 改名时同步修改 Pages 配置的 `service`。页面和 `/v1/*` 使用同一个可信 HTTPS 域名。上线后逐个打开上述路径。摘要应返回 JSON，若返回 HTML 请检查 Functions 上传目录和 [路由文件](../apps/observatory/public/_routes.json)。若返回 503，请检查服务绑定、两份 SQL 与相关密钥。

## 3 · Evidence and reporting / 核验与上报

Replace `https://observatory.example` with your trusted Pages origin. Use public names only. A repository name appears in URLs and may enter provider logs. The dashboard polls every 30 seconds while visible. Its browser receipt studio keeps edits local and marks manual exports as previews.

把示例域名换成自己信任的 Pages 域名。仅使用公开仓库名，路径可能出现在服务商日志中。看板可见时每 30 秒刷新。浏览器小票编辑器仅本地处理输入，手填导出带预览章。

| Route / 接口 | Behavior / 行为 | Limits / 限制 |
| --- | --- | --- |
| `GET /v1/summary` | Three distinct sources and the latest 24 verified entries. 三类指标与最新 24 条核验记录。 | 10 s cache / 缓存 10 秒 |
| `GET /v1/repo/OWNER/REPO` | Pinned proof or 404. 固定提交的核验证据，缺失时返回 404。 | 10 s on success / 成功时缓存 10 秒 |
| `POST /v1/repo/OWNER/REPO` | Empty body, 202 queues a check. 空请求体，202 表示已受理。 | 8/source/min, 60 globally/min / 每来源每分钟 8 次，全站 60 次 |
| `GET /v1/badge/OWNER/REPO.svg` | `verified`, `pending` or `unknown`. 未核验的徽章保持中性，读取时可请求入队。 | 60 s cache, shared queue limits / 缓存 60 秒，共享入队限额 |
| `POST /v1/reports` | Opt-in batches. 自愿迁移上报。 | 6/source/hour, 120 globally/min / 每来源每小时 6 次，全站每分钟 120 次 |
| `POST /v1/blocks` | Signed site events. 站点签名事件。 | 300/site/min / 每站点每分钟 300 次 |

Read routes also accept `HEAD` without queueing badge checks. Omit query strings. Use uncompressed UTF-8 `application/json` up to 1,024 bytes for the two counters. The API rejects cross-site browser submissions. Honor `429 Retry-After`. For details see [routing](../apps/api/src/index.ts), [parser](../apps/api/src/http.ts) and [counters](../apps/api/src/report.ts).

读取接口也支持 `HEAD`，此时徽章不触发排队。所有接口都不带查询参数。两个计数接口仅收不超过 1,024 字节的未压缩 UTF-8 JSON。浏览器上报须同源，触发 429 时按 `Retry-After` 等待。

### GitHub

The [collector](../apps/api/src/github-collector.ts) partitions README searches by creation date and code searches by file size. [GitHub search](https://docs.github.com/en/rest/search/search) has indexing and result limits. Treat this as an observed sample. The [verifier](../apps/api/src/github-remote.ts) pins the default branch commit of a public, non-fork, non-template repository. It checks the full [MITNC-1.1 text](https://github.com/the-shop/mitnc/tree/v1.1) and requires a matching manifest for a standalone `LICENSES/LicenseRef-MITNC-1.1.txt`. Each repository ID counts once. Stars and language reflect the last check. A scoped match can cover just one directory.

采集器按仓库创建日期和文件大小分片搜索，受 GitHub 索引和结果上限影响，只代表已观测样本。核验器锁定公开、非 fork、非模板仓库默认分支上的提交，逐份核对 MITNC-1.1 正文。独立的 `LICENSES` 声明还需匹配项目清单。按仓库 ID 去重，星标与语言取最近核验结果。请打开 `/repo/OWNER/REPO` 确认许可范围，单个子目录符合也会计入。

```sh
byeclaude-kit shield --scope packages/core --holder "Rights Holder" --badge OWNER/REPO --observatory https://observatory.example --dry-run
```

Review the plan and rights before applying. Publish the scoped license and the root README together. First-time requests check root `LICENSE`, `LICENSE.md` and `LICENSE.txt`, then a single [path hint](../packages/shield/src/github-evidence.ts) in the root `README.md`. Shield emits this comment with a scoped badge. Verification still requires the full license body at that commit.

此命令只预览。确认权属再应用，子目录许可与根 README 应一同发布。首次送检先检查以上三种根许可文件，再读取根 `README.md` 的路径提示。配合 `--scope` 写入徽章时，工具会生成下面的独立注释行。注释仅用于定位文件，徽章点亮仍须正文通过。

```html
<!-- byeclaude-kit-license: packages%2Fcore%2FLICENSE -->
```

### Opt-in migration counts / 自愿迁移统计

Use the migration snapshot ID from `byeclaude-kit revert --list`. Preview the exact endpoint and body. Run the second command only after review, replacing `CODE` with the confirmation value. Outside loopback, the CLI requires a clean HTTPS origin. Redirects are refused.

先从 `byeclaude-kit revert --list` 选取迁移快照 ID。第一条命令仅展示地址和完整载荷。核对无误且愿意提交时，才用返回的确认码替换 `CODE` 执行第二条。除本地回环外须用纯 HTTPS 源地址，禁止重定向。

```sh
byeclaude-kit receipt --id MIGRATION_ID --observatory https://observatory.example --preview-report
byeclaude-kit receipt --id MIGRATION_ID --observatory https://observatory.example --confirm-report CODE
```

Reports contain `version` 1, a random UUIDv4 `batch`, `sessions` (0–10,000 Codex sessions verified locally) and `skills` (0–1,000). At least one count must be positive. The [CLI](../packages/cli/src/ticket.ts) accepts only the following JSON acknowledgements of at most 1,024 bytes. Retry the same batch if delivery is uncertain. A changed payload for an existing batch yields 409. Local revert cannot withdraw an accepted report. These totals cannot establish unique users.

载荷只有版本、随机批次号、通过本地 Codex 回读的会话数和技能数，至少一项计数大于零。回执只接受下表两种结果，最大 1,024 字节。状态不明时重试同一批次，同一批次更改数字会返回 409。本机回退不会撤销已接受的上报。自报无法证明实际迁移量或独立用户数。

| HTTP | JSON | Meaning / 结果 |
| --- | --- | --- |
| 201 | `{"accepted":true,"duplicate":false}` | Counted once / 首次计入 |
| 200 | `{"accepted":true,"duplicate":true}` | Already counted / 已计入，本次未重复增加 |

### Signed site reports / 站点签名上报

Generate the [edge templates](../packages/shield/src/edge.ts) for a domain you control. Review `byeclaude-edge/README.md` before installing one adapter. Publish only `robots.txt` and `.well-known/tdmrep.json` as static policy files. Repository files cannot control `github.com`.

只为自有域名生成模板。安装适配器前阅读生成目录的 `byeclaude-edge/README.md`，静态策略仅发布上述两个文件。仓库中的文件无法控制 `github.com` 域名。

```sh
byeclaude-kit shield --edge-only --site ./site --dry-run
byeclaude-kit shield --edge-only --site ./site --apply
```

| Gateway variable / 网关端变量 | Value / 取值 |
| --- | --- |
| `BYECLAUDE_REPORT_URL` | `https://observatory.example/v1/blocks` on your trusted host. 替换成实际 HTTPS 收件端点。 |
| `BYECLAUDE_SITE_ID` | An opaque `SITE_KEYS` key, 8–96 ASCII letters, digits, underscores or hyphens. 使用后台分配的无个人信息的站点 ID。 |
| `BYECLAUDE_SITE_SECRET` | Matching private string in `SITE_KEYS`, at least 32 characters. Generate 32 random bytes or more and use the same hex text on both sides. 双端使用完全一致的高熵字符串，仅注入服务端。 |

The [Worker and Next.js adapters](../packages/shield/src/edge-runtime.ts) report only `ClaudeBot` denials with matching UA and trusted IP in [Anthropic's ranges](https://claude.com/crawling/bots.json). Cloudflare supplies `CF-Connecting-IP`. Next.js uses `x-vercel-forwarded-for` only on Vercel with `VERCEL=1`. Never trust client-supplied forwarding headers. Matching requests trigger hourly refresh. Missing IP or a snapshot unchecked for over 24 hours lets the request through. Search and user-fetch denials stay out of this count. Nginx has no built-in sender.

The sender signs the exact UTF-8 bytes of `siteId`, UUIDv4 `nonce`, `timestamp` in Unix milliseconds and `count` 1 serialized as JSON. `x-byeclaude-signature` carries lowercase hex HMAC-SHA256. Clock tolerance is ±5 minutes. Each accepted event returns 201. Replays return 409. Delivery is best effort. A signature identifies the key holder. Only the gateway observes the original request.

Worker 和 Next.js 仅在可信入口提供的 IP 命中官方网段、UA 也匹配 `ClaudeBot` 并实际拒绝请求时尝试上报。禁止信任客户端自行填写的转发头。匹配请求触发每小时刷新，缺少可信 IP 或网段超过 24 小时未更新就放行。搜索和用户触发的抓取不计入，Nginx 模板不自带上报功能。消息只含站点 ID、一次性随机数、毫秒时间戳和固定计数 1。按 JSON 原始字节校验 HMAC-SHA256，允许时钟偏差 ±5 分钟。签名只能证明上报者持有站点密钥，接收方无法独立还原原请求。

## 4 · Retention and operator checks / 保留期限与排查

| Data / 数据 | Lifecycle / 生命周期 |
| --- | --- |
| GitHub evidence / 公共核验记录 | Recheck due every 24 h. Exclude after 72 h without fresh evidence. 每日进入复查队列，72 小时未更新即停止计数。 |
| Candidate names / 待核验名 | Search candidates expire after 7 days. [Encrypted manual jobs](../apps/api/src/github-queue.ts) expire after 24 h. Completed jobs discard the encrypted name and keep a one-hour cooldown. 公开搜索候选有效期七天，手动送检加密保存一天，处理完成清除密文并冷却一小时。 |
| Counters / 计数 | Aggregates and migration deduplication digests persist. No conversation text, paths or raw client IPs in counter tables. 累计值和批次去重摘要长期保留，计数表不写入对话、路径或原始 IP。 |
| Abuse controls / 防滥用 | Keyed source digests expire with their rate window. Signed nonce digests last just over 10 minutes. Scheduled cleanup removes expired rows. 限流摘要在窗口到期后失效，签名随机数摘要保留略长于十分钟，过期行由定时任务清理。 |

Hosting providers can see network metadata. Review access logs, backups and retention settings separately. Rate limits and signatures reduce abuse but cannot independently verify migration totals. If counts stall, check the five-minute trigger, API quotas, key pairing and clock synchronization. Use local integration tests for synthetic events. Keep production totals free of test traffic.

托管方能看见网络元数据，请单独审查访问日志、备份与保留策略。限流和签名只能降低滥用风险。计数未变化时先核对定时触发器、API 配额、双端密钥与时钟同步。合成测试仅在本地运行，避免污染生产统计。
