# Audit & Shield · 离线体检与许可保护

Run from the project root with the [installed CLI](../README.md). `byeclaude` and `byeclaude-kit` are equivalent. Replace the sample directory, names and domain. **Shield is optional.** Read the [MITNC-1.1 license](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE) before changing your project. It is source-available with restrictions. The toolkit itself uses [MIT](../LICENSE). These checks cannot establish legal rights.

在项目根目录运行[已安装的 CLI](../README.zh-CN.md)。两个命令名等价。请替换示例目录、名称与域名。**Shield 可单独选用。** 先阅读 [MITNC-1.1 条款](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)。上游将其标为附限制的源码可用许可，未获 OSI 开源认证。工具自身采用 MIT。以下检查供技术复核，无法认定权属或给出法律结论。

## Read local evidence · 只读体检

```sh
byeclaude audit --json
```

The scanner reads supported Desktop locations on Windows, macOS and Linux, local CLI logs, environment settings and project/global rules. It makes no account requests or network captures. Review the relative locations locally. A completed audit exits `0` even with findings.

扫描 Windows、macOS、Linux 的已知 Desktop 目录、本地 CLI 日志、环境配置及项目和全局规则。全程离线，不访问账号或抓包。请在本机核对相对路径和行号。扫描完成返回 `0`，有发现也一样。

| Evidence · 证据 | Interpretation · 如何解读 |
| --- | --- |
| `installation` | An Umber Finch file or module exists. 文件或模块残留，无法证明运行。 |
| `execution` | A log records an Umber Finch worker starting or a local `tengu_init` event. 记录表明进程启动或事件出现，无法确认扫描内容或上报成功。 |
| `network-config` | Check independent telemetry endpoints and opt-out flags alongside `ANTHROPIC_BASE_URL`. 自定义推理网关和遥测可能使用不同配置，无法据此认定外联。 |
| `rule` / `sensitive` | Review hidden refusals, broad permission denials, suspicious instructions and possible plaintext secrets against trusted history. 对照可信历史核实作者和意图，保留合理限制，确认密钥泄露后轮换。 |
| `inconclusive` | Missing, unsupported or unreadable evidence. 证据不足，留意检查范围和日志留存期。 |

## Select owned code · 先划定权属范围

Keep the root MIT license and old modules intact by targeting a separately owned package. Use a full checkout. Inspect the contributor count, warnings, blockers and files before authorizing a write. Omitting `--scope` selects the project root.

保留根目录 MIT 和旧模块，只处理自有子包。用完整 Git 历史查看贡献者计数、警告、阻塞项和文件清单。省略 `--scope` 会选择整个项目。

```sh
byeclaude shield --scope packages/owned --check --json
byeclaude shield --scope packages/owned --holder "Example Team" --dry-run
```

`git shortlog` counts authors and co-authors in the selected history. Missing history triggers a warning. For a license change, supply a holder if none can be inferred and use `--confirm-rights` only after review. Multiple contributors or a shallow checkout also require `--contributors-authorized`. Use it only with documented authority for all relevant contributions. A CLA filename proves nothing about its scope.

`git shortlog` 按所选目录统计作者与共同作者。缺少可靠历史时会告警。变更许可前核实权属，无法推断时提供权利人，再用 `--confirm-rights` 确认。多人贡献或浅克隆还会要求 `--contributors-authorized`。先补全历史，取得并核对相关授权。仅发现 CLA 文件无法判断授权范围。

```sh
byeclaude shield --scope packages/owned --holder "Example Team" --confirm-rights --apply
byeclaude shield --scope packages/owned --check
```

Shield keeps a matching copyright line and its original years. `--year YYYY` applies to new notices. A changed holder, unfamiliar license body, ambiguous declaration or conflicting header can block a write. Review skipped subtrees with separate licenses or unresolved package metadata. The scanner skips linked, vendored, generated and recognized third-party material. With normal Git enumeration it includes tracked files and unignored new files.

匹配的版权行及原年份会保留。`--year YYYY` 只用于新增声明。权利人不符、许可正文不明、声明歧义或文件头冲突可能阻止写入。独立许可和无法确认的子包会被跳过，请逐项复核。跳过链接、供应商目录、生成文件及有上游版权迹象的源码。Git 枚举正常时包括已跟踪文件和未被忽略的新文件。

The [upstream header](https://github.com/the-shop/mitnc/blob/v1.1/README.md) uses two adjacent lines. The CLI chooses the comment style and preserves recognized interpreters and encoding declarations. 以下是 TypeScript 示例，CLI 自动适配注释语法，保留识别出的脚本解释器行和编码声明。

```ts
// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
```

## Check the release · 验证发包结果

| File · 文件 | Result · 写入与核验重点 |
| --- | --- |
| [package.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#license) | `"license": "SEE LICENSE IN LICENSE"`. Ship the adjacent `LICENSE`. 包内同级应有完整许可。 |
| [Cargo.toml](https://doc.rust-lang.org/cargo/reference/manifest.html#the-license-and-license-file-fields) | `[package]` uses `license-file = "LICENSE"` without a conflicting `license`. Review inherited fields and shared files. 虚拟工作区默认项保持原样，逐个核对发布成员及共享文件。 |
| [pyproject.toml](https://packaging.python.org/en/latest/guides/writing-pyproject-toml/) | `[project]` uses `license = "LicenseRef-MITNC-1.1"` and appends `"LICENSE"` to `license-files` if needed. 保留原列表，确认后端支持 PEP 639，检查 wheel 和 sdist。 |
| [Dockerfile](https://github.com/opencontainers/image-spec/blob/main/annotations.md) | `LABEL org.opencontainers.image.licenses="LicenseRef-MITNC-1.1"` on the final stage. 多阶段镜像只改最终阶段，另查发布的中间镜像。 |

Build with your usual trusted toolchain. Inspect each actual package locally. `--headers` adds checks on eligible bundled sources. OCI inspect JSON checks labels only. The inspector never runs build scripts. Input limit is 256 MiB.

按原有可信流程构建后，选择对应命令检查实际文件。`--headers` 加查包内可识别源码的双行头。OCI inspect JSON 只检查标签。工具不会执行构建脚本。输入上限 256 MiB。

```sh
byeclaude shield --artifact dist/example.tgz --headers
byeclaude shield --artifact target/package/example.crate --headers
byeclaude shield --artifact dist/example.whl
byeclaude shield --artifact dist/example.tar.gz
byeclaude shield --artifact dist/image-inspect.json
```

Offline dependency evidence comes from available manifests, locks and installed metadata. Review runtime GPL/AGPL findings (`high`), development or optional use and alternatives (`review`), missing declarations (`unknown`) and notice obligations even for `low`. The local Shield command reports these separately from write blockers. Review each distribution channel under its own rules.

依赖体检读取本地清单、锁文件和可用安装元数据。检查运行时 GPL/AGPL 高风险项、开发或可选依赖与多许可选项、缺失声明和需保留的通知。低风险仍应核对随包义务。工作树 Shield 的依赖提示与写入阻塞项分开。发布前分别查阅 [Debian main](https://www.debian.org/doc/debian-policy/ch-archive.html)、[Fedora](https://docs.fedoraproject.org/en-US/legal/license-approval/) 和 [CRAN](https://cran.r-project.org/web/packages/policies.html) 的具体规则。

## Public badge · 公开核验徽章

```sh
byeclaude shield --scope packages/owned --badge owner/repo --observatory https://observatory.example --dry-run
```

Use on an already shielded public project. Inspect the plan before replacing `--dry-run` with `--apply`. The root `README.md` must exist. A scoped badge includes a public license path hint. Fetching the image may enqueue a check. The [Observatory](observatory.md) lights it only after checking the full license body at a specific default-branch commit.

在已完成 Shield 的公开项目中使用。预览后将 `--dry-run` 换为 `--apply`。根目录需有 `README.md`，子目录徽章会附带公开许可路径提示。图片请求可能触发排队，观测站核对默认分支具体提交中的完整许可正文后才点亮。徽章本身无法证明整个仓库的许可或权属。

## Independent site · 独立站点

```sh
byeclaude shield --edge-only --site ./site --dry-run
byeclaude shield --edge-only --site ./site --apply
byeclaude shield --edge-only --site ./site --check
```

Use a staging directory for a hostname you control. `--edge-only` leaves repository licensing alone. Combining `--site` with a license change requires an existing site directory. Serve only `robots.txt` and `.well-known/tdmrep.json` at the host root. Keep `byeclaude-edge/` outside public assets. A file in a GitHub repository cannot set policy for `github.com`. Review existing allow rules and [TDM reservations](https://www.w3.org/community/reports/tdmrep/CG-FINAL-tdmrep-20240510/) before merging.

为自有域名选择暂存目录。`--edge-only` 只生成站点文件，与许可变更合用 `--site` 时需已有站点目录。仅把上述两个策略文件发布到每个主机根目录。将 `byeclaude-edge/` 留在静态资源之外。仓库内的文件无法控制 `github.com`。已有放行例外、手改模板或冲突策略需人工协调。

[Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) distinguishes `ClaudeBot` (default block), `Claude-SearchBot` (`--block-search`) and `Claude-User` (`--block-user`). Repeat your chosen flags for preview, apply and check. The guard returns HTTP 403 with `Excluded under MITNC-1.1` only when a single selected product token and a trusted source IP match. Both policy files remain readable.

默认阻止训练采集标识 `ClaudeBot`，可按需加选搜索索引或用户主动访问。预览、写入和检查保持相同选项。仅当 UA 明确匹配一个所选产品，且可信来源 IP 命中官方网段时返回 403。两个策略文件保持可读。UA 可以伪造，网段可能共享，命中无法证明后续用途。

The [official feed](https://claude.com/crawling/bots.json) supplied 15 IPv4 ranges when checked on 2026-12-29 UTC. The list can change. Worker and Next.js refresh on matching requests after one hour. Failed updates retain the last good data for up to 24 hours from verification. Missing trusted IP, ambiguous UA or expired data allows the request.

2026-12-29 UTC 核验时内置快照含 15 段 IPv4。动态清单以官方接口为准。Worker 和 Next.js 在上次核验满一小时后遇到匹配请求时刷新。更新失败沿用最近有效快照，距核验超过 24 小时、来源不可信或 UA 有歧义时放行。

| Adapter · 部署方式 | Ingress and refresh · 可信入口与更新 |
| --- | --- |
| [Cloudflare](https://developers.cloudflare.com/fundamentals/reference/http-headers/) | Deploy `worker.mjs` with `guard.mjs` before `ASSETS` or a trusted origin. Trust `CF-Connecting-IP` only at Cloudflare ingress. 模板跳过带 `CF-Worker` 的转发请求。另行限制绕过可信入口的源站直连。 |
| [Next.js](https://nextjs.org/docs/app/guides/upgrading/version-16) / [Vercel](https://vercel.com/docs/headers/request-headers) | Place `guard.mjs` and `guard.d.mts` with **one** of `middleware.ts` or `proxy.ts`. Trust `x-vercel-forwarded-for` only on Vercel-managed ingress. 已有中间件先合并逻辑。自托管环境不要伪设 `VERCEL=1`。 |
| [Nginx](https://nginx.org/en/docs/http/ngx_http_geo_module.html) | Include `nginx-http.conf` in `http` and `nginx-server.conf` in `server`. Trust `$remote_addr` or allowlisted proxies. 使用直接连接地址，反代需先配置可信来源。 |

For Nginx, run `node refresh-nginx.mjs > candidate.conf` hourly in a deployment copy. After a successful refresh, test the candidate in a staging configuration with `nginx -t` before atomic replacement and reload. The previous configuration stops denying after its 24-hour window.

Nginx 每小时在部署副本运行上述刷新命令，成功后用包含候选文件的配置执行 `nginx -t`，通过后原子替换并重载。失败保持旧文件，24 小时窗口到期后放行。

Worker and Next.js reporting is off by default. For signed ClaudeBot denials only, configure `BYECLAUDE_REPORT_URL` (HTTPS `/v1/blocks`), `BYECLAUDE_SITE_ID` and `BYECLAUDE_SITE_SECRET` in server-side bindings. The receiver authenticates the site signature. It cannot independently see the original request. Nginx has no sender.

Worker 和 Next.js 默认关闭上报。可仅对确认拦截的 ClaudeBot 启用站点签名，使用服务端私密绑定。只发送站点标识、一次性随机值、时间戳和单次计数。接收端可见边缘服务器网络地址。签名验证站点持钥，无法独立复核原始请求。Nginx 模板不发送统计。

## Check pull requests and pushes · 提交增量检查

```sh
byeclaude check --base origin/main --head HEAD --merge-base --scope packages/owned
```

Save this workflow in the consuming repository under `.github/workflows/shield.yml`. Replace the scope and [pin the reviewed action to its full commit SHA](https://docs.github.com/en/actions/reference/security/secure-use) for production. No project build or package installation is needed.

在使用方仓库保存以下工作流，替换自有目录。生产环境建议把示例版本标签换成审核过的完整提交 SHA。无需构建项目或安装项目依赖。

```yaml
name: Shield
on: [pull_request, push]
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: cookiesheep/byeclaude-kit@v0.1.0
        with:
          scope: packages/owned
          strict: 'false'
```

PRs compare the merge base to the PR head. Pushes compare before and after. A first push uses an empty base. Header checks cover eligible new and renamed paths in scope. Dependency drift covers committed metadata across the repository, including shared locks. Missing or conflicting headers and new high-risk dependencies fail the check. Set `strict: 'true'` or `--strict` to fail on warnings too.

PR 从共同祖先比较到分支最新提交。推送比较前后提交，首次推送以空树为基线。仅查范围内新增和改名路径的双行头，依赖变化检查整个仓库的已提交元数据。缺失或冲突文件头、新增高风险依赖及部分许可边界异常会失败。严格模式也拒绝警告。检查已有文件请运行 `shield --check`，检查站点文件差异请单独使用 `--edge-only --site ./site --check`。

## Agent Skill and rollback · 技能与回退

```sh
npx skills add cookiesheep/byeclaude-kit@v0.1.0 --skill byeclaude-kit
```

The separate Skills CLI requires Node.js 22.20 or newer. Review [SKILL.md](../skills/byeclaude-kit/SKILL.md) and select your agent in the [Skills CLI](https://github.com/vercel-labs/skills). Install the toolkit CLI separately. Start a new agent session and ask “Use byeclaude-kit to audit this project and preview Shield for packages/owned. Show blockers and write nothing.”

Skills 安装器需要 Node.js 22.20 或更高版本。检查技能文件，在安装器中选择 Codex、Claude Code 或 Cursor。另行安装 CLI。在新会话中输入「使用 byeclaude-kit 只读体检，预览 packages/owned 的 Shield 变更，列出阻塞项，先不写入」。

```sh
byeclaude revert --list
byeclaude revert --id SNAPSHOT_ID --dry-run
byeclaude revert --id SNAPSHOT_ID --apply
```

Reuse the original project and profile. For an external site add `--out PATH_TO_SITE` to both revert commands. Rollback restores local files only. Review or reverse deployed changes separately. CLI exits are `1` for a failed check or runtime error, `2` for usage errors and `3` for snapshot conflicts.

保持原项目和配置目录。外部站点在两条回退命令上都加 `--out PATH_TO_SITE`。后续手动改动会触发冲突保护。回退只恢复本地文件，已部署的策略需另行处理。CLI 返回 `1` 表示检查失败或运行出错，`2` 表示参数错误，`3` 表示快照冲突。
