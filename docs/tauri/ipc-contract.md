# IPC 契约（Rust 侧镜像）

> **唯一事实来源仍是 TS**：`src/shared/channels.ts`（通道名）、`src/shared/types.ts`（数据结构）、
> `src/shared/errors.ts`（错误码）。本文只写「怎么映射」与「必须保持的不变量」，**不复制字段清单**。

## 1. 通道面

`channels.ts` 当前共 **64 个通道**：59 个带 handler（可 invoke），5 个**纯事件**通道
（`window:state`、`attachments:progress`、`attachments:state`、`sync:event`、`notify:open`）。

另有 `attachments:downloads` **一个名字双用**：既可 invoke 取下载快照，也由主进程推送快照，
所以按「会向前端发消息」来数，事件通道实际是 **6 个**。

## 2. 入口形态

M0 实测后定稿：**不为每个通道生成独立 Tauri command**，只注册一个命令 `ipc_request`，
通道名原样作为参数传入（`ipc_request(cmd, args)`）。理由：

- 64 个 command 要手写 64 个 `#[tauri::command]` 与 `generate_handler!` 列表，命名映射多一层出错面；
- 单一入口下，Rust 只需要 `match cmd { … }`，通道名与 `channels.ts` 逐字一致，校验脚本直接对账；
- 权限面也更小：`capabilities` 只放 `core:default`，所有业务调用都走同一条自定义命令。

```
前端: window.__TAURI_INTERNALS__.invoke("ipc_request", { cmd: "accounts:list", args })
Rust: #[tauri::command] fn ipc_request(cmd: String, args: Option<Value>) -> Result<Value, String>
```

- `args` 的规则：无参通道传 `null`；单参通道直接传该值（字符串 / 对象）；**多参通道传数组**，
  Rust 侧按位置解构（现有只有 4 个：`folders:set-enabled`、`folders:rename-local`、
  `archive:save`、`archive:preview`）；
- 返回值就是 handler 的结果（`Value::Null` 表示无返回）；
- 映射表维护在 `src-tauri/src/ipc.rs` 的 `CHANNELS` 常量，前端不感知。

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
| `attachments:state` | Rust → 前端 | `AttachmentStateEvent` | 开始 / cached / error / canceled 各一次 |
| `attachments:progress` | Rust → 前端 | `AttachmentProgress`（带 `source`） | 每取回一段（2 MB 窗口）推一次；整封回退时同样按窗口推 |
| `attachments:downloads` | Rust → 前端 | `DownloadTask[]` | 任务开始 / 结束 / 取消时推全量快照（含最近完成的手动下载，最多 20 条） |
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

## 8. 请求/响应与事件的实际实现

**请求/响应**：复用 Tauri 自带的 invoke 通道（内部即「带 id 的 JSON 请求 + Promise 响应」），
不自己另造一套 id 协议：

```text
前端 → Rust:  invoke("ipc_request", { cmd, args })
Rust → 前端:  Ok(data) | Err("code: 说明")   // Promise resolve / reject
```

reject 的值是字符串 `"<code>: <说明>"`，正好被前端 `parseIpcError` 的现有正则匹配。

**事件**：不走 `event` 插件，由 Rust 侧 `webview.eval` 调注入脚本里的分发器：

```text
Rust:  win.eval("window.__maildeskEmit&&window.__maildeskEmit(\"sync:event\", \"<payload JSON 文本>\")")
前端:  注入脚本 JSON.parse 后逐个调用订阅者，返回取消订阅函数
```

payload 先序列化为 JSON 文本再作为字符串字面量传入，避免拼接对象字面量带来的转义问题；
事件频率受 §5 的节流约束，`eval` 次数可控。

**注入**：`window.mail` 由 `WebviewWindowBuilder::initialization_script` 注入
（底层即 `AddScriptToExecuteOnDocumentCreatedAsync`），全部方法签名与 `src/preload/index.ts`
逐字一致，因此 `src/renderer` 里 95 处调用点不用改。

## 9. 与 `check:docs` 的关系

现有校验会检查 `channels.ts ↔ ipc/index.ts`。迁移期方案：

1. 保留现有校验（Electron 侧仍存在）；
2. 新增 `scripts/check-tauri-commands.mjs`（M0 已落地，`npm run check:tauri`）：
   `channels.ts` ↔ `ipc.rs` 的 `CHANNELS` / `EVENT_CHANNELS` ↔ `injected.js` 三边集合比对；
3. 切换完成后删除 Electron 侧校验。

## 10. 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-08 | 初版：通道面盘点（64 通道 = 59 handler + 5 纯事件，另 1 个双用）、命名映射规则、序列化不变量、错误契约、6 个事件与节流约束、桥协议、校验方案 |
| 2026-12-08 | 复审：修正事件通道账目（补 `notify:open`）、纠正内部章节引用 |
| 2026-12-08 | M0 落地：入口改为单一 `ipc_request(cmd, args)`（不生成 64 个 command）、多参通道用数组、事件用 `eval` + 注入分发器、注入用 `initialization_script`；校验脚本 `check:tauri` 已生效 |
