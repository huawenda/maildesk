# 服务器健康诊断（Server Diagnostics）

> **已下线（2026-12-03）**：功能已从源码移除——设置 → 同步不再有入口，`diagnostics:*` IPC、`ServerDiagnosticsDialog` 与 `src/main/net/diagnostics.ts` 均已删除。本文仅保留设计、检查项与报告格式，作为历史记录；恢复前请先确认需求。
>
> 通用 IMAP 体检：不绑定任何服务商，只用标准命令；只读，不修改邮箱。
> 原入口：设置 → 同步 → 「服务器健康诊断」→「开始诊断…」。报告同时写 `.log` 与 `.json` 到日志目录。

## 1. 为什么做

公司邮箱/自建 IMAP 的失败往往不是「客户端不支持」，而是链路或服务端策略：DNS 解析慢、网关掐连接、
TLS 证书自签名、只允许少量会话、NOOP 抖动大、大附件限速、CAPABILITY 缺 MOVE/CONDSTORE 等。
只靠「同步报错」无法区分是哪一层。诊断把这些指标一次跑完并落盘，方便带到公司对照。

## 2. 检查项

| 阶段 | 做什么 | 主要输出 |
| --- | --- | --- |
| 账户与环境 | 读出账户参数、应用/系统/时区 | host:port、加密方式、版本 |
| DNS | `dns.lookup(host, {all:true})` | 地址列表、耗时 |
| TCP | 直连 host:port（15s 超时） | 连接耗时、本地/远端地址 |
| TLS / 证书 | `tls.connect` 握手（按账户的校验策略） | 协议、套件、是否受信、证书主题/签发者/有效期/SAN/指纹；校验证书失败时再用「不校验」抓一次证书 |
| IMAP 登录 | `ImapFlow.connect()`（与同步共用 `buildImapOptions`） | 登录耗时、secureConnection、TLS 信息、服务器 ID |
| CAPABILITY | 读出能力表 | 原始能力、特性支持矩阵 |
| NAMESPACE | 读取命名空间 | 前缀、分隔符 |
| LIST | `client.list()` | 文件夹总数、容器数、样本（分隔符/特殊用途/标志） |
| INBOX STATUS | `STATUS`（只请求服务器声明支持的项） | 邮件数、未读、UIDNEXT、UIDVALIDITY、HIGHESTMODSEQ、邮箱体积 |
| SELECT INBOX | `mailboxOpen("INBOX")` | exists、只读、永久标志、耗时 |
| NOOP 延迟 | 连续 8 次 NOOP（间隔 200ms） | 每次耗时、min/avg/max、抖动、失败数 |
| FETCH 头部 | 取最新一封的 envelope/flags/size/BODYSTRUCTURE | 单封耗时、主题/发件人/附件 part 数 |
| 传输速度 | 取一个正文或附件 part，最多 512 KB | 实测字节数、耗时、KB/s |
| QUOTA | 能力表有 QUOTA 时取配额 | storage/message 的 usage/limit |
| 并发会话 | 主连接之外依次再开最多 3 条，首次失败即停 | 额外会话成功数、每条耗时/错误 |

没有修改类命令：不 STORE、不 MOVE、不 APPEND、不 EXPUNGE；传输测试用 `download(..., { maxBytes: 512KB })`，
只读一段就销毁流。

## 3. 报告与日志

- 目录：`<userData>/logs/`（与 `main.log` 同目录），文件名 `diagnostics-<yyyy-MM-dd_HH-mm-ss>.log` 与 `.json`。
- `.log` 是人读版：摘要、每项检查（状态/耗时/详情）、CAPABILITY、特性矩阵、延迟样本、传输速度、JSON 路径。
- `.json` 是完整结构化报告（`DiagnosticReport`），字段定义在 `src/shared/types.ts`；UI 直接渲染同一份数据。
- 报告包含：账户参数、环境（应用/Electron/Node/系统/时区/同步连接参数）、checks、capabilities、
  features、latency、throughput、summary、日志路径。
- **不含密码/凭据**；TLS 证书指纹与 SAN 属于公开信息。报告可能含邮箱地址与文件夹名，发人前自行脱敏。

## 4. 结果怎么读

- **DNS/TCP/TLS 耗时**：任意一步超过 1–2s，说明问题在链路/网关，而不是 IMAP 本身。
- **TLS 校验证失败**：看证书是否是自签名/公司 CA/域名不匹配；自建服可改用「TLS · 忽略证书」，
  或把公司根证书导入 Windows 受信任根。
- **CAPABILITY**：缺 `IDLE` → 只能靠轮询；缺 `UIDPLUS/MOVE` → 移动/删除只能走兼容路径；
  缺 `CONDSTORE/QRESYNC` → 对账只能全量枚举；缺 `LITERAL+` → 大附件更多往返。
- **NOOP 抖动**：平均正常但抖动大（>200ms）通常是网关/无线链路不稳，适合降低并发、增加重试。
- **传输速度**：只代表前 512KB；如果很大但同步慢，瓶颈可能在 BODYSTRUCTURE/多 part 往返。
- **并发会话**：成功 N 条后失败，说明服务端限制会话数；正文链/附件应相应降低并发。
  测试时后台同步可能已占用会话，结果是最小值。
- **QUOTA**：服务端未声明或当前邮箱不可读时显示跳过/注意，不影响其它检查。

## 5. 实现位置（已删除）

- 主进程：`src/main/net/diagnostics.ts`（探测、计时、写日志），已删除；
- IPC：`diagnostics:run / cancel / progress / copy`，已从 `channels.ts` 与 `ipc/index.ts` 移除；
- 渲染层：`src/renderer/src/components/ServerDiagnosticsDialog.tsx`，已删除；
- 入口：`SettingsDialog` 的同步分区，已删除（`openFromSettings` 仅剩同步状态与日志）。
- 连接参数曾与真实同步共用 `src/main/sync/connection.ts`，避免「诊断能连、同步连不上」的口径差。

## 6. 边界与注意

- 诊断会额外建立会话（主连接 + 最多 3 条），**不要在高频同步时反复跑**；同一时间只允许一轮。
- 传输测试最多取 512KB，不下载完整附件；但在按流量计费的链路上仍有少量消耗。
- STARTTLS 的证书细节拿不到（TLS 在 IMAP 握手内升级），IMAP 检查里会给出 `client.tls` 的协议/套件/受信状态。
- 某些服务器对未知 `STATUS` 项整条命令 BAD，所以 `STATUS` 只请求能力表声明支持的项。
- 取消只在阶段之间生效；正在进行的 15s 连接/512KB 传输会先结束，然后返回已完成的检查。
- 诊断不写入同步游标、不改本地库，不影响正在跑的同步（只是多占几条会话）。

## 7. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-30 | 建立：15 阶段通用 IMAP 体检、结构化报告 + `.log`/`.json`、并发会话首次失败即停、传输上限 512KB |
| 2026-12-01 | 传输测试的 part/类型/文件名归一化：正文块用 `TextPart.id`（以前直接取 `pick.part` 得到 undefined，报告里显示 `—`、JSON 里字段消失）；`environment.connection.bodyConcurrency` 改为读取设置项 |
| 2026-12-03 | 功能从源码下线：删除 `net/diagnostics.ts`、`ServerDiagnosticsDialog`、`diagnostics:*` 通道与 `Diagnostic*` 类型；本文保留为历史设计记录 |
