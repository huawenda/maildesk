# IPC 契约（Rust 侧镜像）

> **唯一事实来源仍是 TS**：`src/shared/channels.ts`（通道名）、`src/shared/types.ts`（数据结构）、
> `src/shared/errors.ts`（错误码）。本文只写「怎么映射」与「必须保持的不变量」，**不复制字段清单**。

## 1. 通道面

`channels.ts` 当前共 **64 个通道**：59 个带 handler（可 invoke），5 个**纯事件**通道
（`window:state`、`attachments:progress`、`attachments:state`、`sync:event`、`notify:open`）。

另有 `attachments:downloads` **一个名字双用**：既可 invoke 取下载快照，也由主进程推送快照，
所以按「会向前端发消息」来数，事件通道实际是 **6 个**。

## 2. 命名映射

Tauri 的 command 名必须是合法标识符，规则固定为：

```
"accounts:list"        -> accounts_list
"app:open-external"    -> app_open_external
"attachments:save-all" -> attachments_save_all
```

- 映射表只维护一份（`src-tauri/src/bridge.rs` 的静态表），前端不感知；
- M0 阶段补一个校验脚本：解析 `channels.ts` 与 Rust 命令表，**两边集合必须完全相同**，
  用来替代当前 `check:docs` 里「TS 通道 ↔ handler」的对齐校验。

## 3. 序列化不变量

| 项 | 约定 |
| --- | --- |
| 字段命名 | Rust struct 用 `#[serde(rename_all = "camelCase")]`，与 TS 字段名逐字一致 |
| 联合类型 | `SyncEvent` / `AttachmentStateEvent` 等带 `type` 判别字段的联合，用 `#[serde(tag = "type")]`，变体名与 TS 字面量一致 |
| 时间 | 一律毫秒时间戳（`i64` / `number`），不要 ISO 字符串 |
| 可选值 | TS 的 `undefined` 对应 Rust 的 `Option<T>` + `skip_serializing_if`；中文档语义里「空」与「缺省」不要混用 |
| id | 全部字符串（UUID），不要改成整型 |

## 4. 错误契约

错误码固定 8 个，来自 `errors.ts`：`bad-request` / `network` / `tls` / `auth` /
`unsupported` / `not-found` / `db` / `internal`。

- Rust 侧定义 `enum IpcError`，序列化为**字符串** `"<code>: <说明>"`——前端 `describeIpcError`
  依赖这个格式，不要改成对象；
- 入参校验失败一律 `bad-request`（替代 zod 的那部分校验），错误说明用中文；
- 绝不把 `panic!` 的文本直接抛给前端。

## 5. 事件表

| 通道 | 方向 | payload | 频率约束 |
| --- | --- | --- | --- |
| `sync:event` | Rust → 前端 | `SyncEvent` | 事件驱动，进度类已按同类合并 |
| `attachments:state` | Rust → 前端 | `AttachmentStateEvent` | 开始/结束各一次 |
| `attachments:progress` | Rust → 前端 | `AttachmentProgress`（带 `source`） | **约 120 ms 节流**，不要每次回调都发 |
| `attachments:downloads` | Rust → 前端 | `DownloadTask[]` | 最多 **5 次/秒**（仅进行中任务） |
| `window:state` | Rust → 前端 | `boolean`（是否最大化） | 窗口状态变化时 |
| `notify:open` | Rust → 前端 | `string`（messageId） | 托盘通知被点击时，一次 |

节流必须保留：自动预取在批量下载时，进度事件不节流会淹掉渲染层。

## 6. 大数据与二进制

- **附件预览**首版保留 `dataUrl`（≤ 8 MB，与现状一致），避免改前端契约；M5 再评估改成
  「写临时文件 + 虚拟主机 URL」；
- 邮件正文 HTML 通过 `messages:get` 的 `bodyHtml` 返回，前端仍走 DOMPurify 清洗，不要在 Rust 侧清洗；
- 单个 invoke 的 JSON 体积控制在 1 MB 量级，列表接口必须分页（见下）。

## 7. 分页与上限（沿用现状）

| 接口 | 限制 |
| --- | --- |
| `messages:list` | `pageSize` 20–5000，默认 200 |
| `search:query` | `limit` 1–5000，默认 200；展开时 5000 |
| `attachments:list` | `limit` 1–500，`offset ≤ 1,000,000` |

## 8. 请求/响应协议（桥的设计）

不用 `AddHostObjectToScript`（COM，慢且难调），统一走 JSON 消息：

```text
前端 → Rust:  { id, cmd, args }
Rust → 前端:  { id, ok: true, data } | { id, ok: false, error: "code: 说明" }
Rust → 前端:  { event: "sync:event", payload: {...} }
```

- `id` 用于对应 Promise，超时与取消由前端 `lib/ipc` 层处理；
- 注入脚本由 `AddScriptToExecuteOnDocumentCreatedAsync` 完成，`window.mail` 的形状保持不变，
  这样 `src/renderer` 里 95 处调用点都不用改。

## 9. 与 `check:docs` 的关系

现有校验会检查 `channels.ts ↔ ipc/index.ts`。迁移期方案：

1. 保留现有校验（Electron 侧仍存在）；
2. 新增 `scripts/check-tauri-commands.mjs`（M0）：`channels.ts` 的 64 个通道 ↔ Rust 命令表；
3. 切换完成后删除 Electron 侧校验。

## 10. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-08 | 初版：通道面盘点（64 通道 = 59 handler + 5 纯事件，另 1 个双用）、命名映射规则、序列化不变量、错误契约、6 个事件与节流约束、桥协议、校验方案 |
| 2026-12-08 | 复审：修正事件通道账目（补 `notify:open`）、纠正内部章节引用 |
