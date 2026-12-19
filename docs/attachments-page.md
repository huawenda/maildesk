# 附件管理页（Attachment Manager）开发文档

> 状态：已实现（2026-11-30，v1）；第 11 节 5 项决定均已落地。行为口径以 `docs/PRD.md` FR-09 为准，
> 同步/缓存细节见 `docs/sync.md` §7.1 / §13，迁移与表结构见 `docs/data-model.md`。
> 涉及同步/缓存的部分同步更新 `docs/sync.md`，涉及列与迁移的部分更新 `docs/data-model.md`。
> 2026-12-04：标题栏下载浮层下线（入口与 `DownloadsPopover` 组件删除），本页面新增「下载中」状态筛选，
> 成为查看进行中传输的唯一入口；主进程下载管理器与 `attachments:downloads / clear-downloads / reveal` 通道保留。
> 同日：页签切走后组件不卸载（`hidden` 收起），筛选、搜索词、排序、滚动位置与已加载分页都保留；
> 隐藏期间浏览器会把 `scrollTop` 归零，重新激活时 600ms 内逐帧重试还原，程序触发的 scroll 不回写记忆值。
> 同日：工具条新增文件夹下拉，`AttachmentListQuery.folderId` 由主进程按 `f.id` 过滤。

## 1. 目标与范围

把本地库里所有**带附件的邮件**汇总成一个可管理的列表：能看每个附件的下载状态、能按需下载（带进度）、
已下载时能定位本地文件。入口在侧栏，页面作为**画布页签**占满整个画布，不做弹层。

**做（v1）**

- 侧栏入口 + 画布单例页签（`附件管理`）。
- 列表：文件名、大小、状态、操作、所属邮件（主题）、发件人、文件夹、时间；分页/虚拟滚动。
- 状态：未下载 / 自动下载中 / 下载中 / 已下载 / 失败；下载中显示百分比与取消。
- 单条操作：下载、打开、在文件夹中显示、复制本地路径、删除本地副本、打开所属邮件。
- 多选与批量操作（2026-12-16，v2）：多选下载到缓存、批量保存到目录、批量删除本地副本；选中 ≥1 行时工具条切换为批量工具条。
- 搜索（文件名 / 主题 / 发件人）与文件夹、状态筛选；按时间/大小/文件名排序。
- 多账户、多文件夹汇总；只统计**启用**文件夹（与侧栏、同步口径一致）。

**不做（v1）**

- 页内预览（图片仍走阅读器里的预览层）。
- 附件的删除/重命名/移动；附件去重（同一文件出现在多封邮件时按附件行计）。
- 后台定时扫描附件状态（状态在查询与事件里维护，不做独立守护进程）。

## 2. 交互设计

### 2.1 侧栏入口

位置：侧栏底部固定区，**在「选择文件夹」按钮之上**（用户 2026-11-30 指定）。

```
（文件夹 / 标签列表，flex-1）
──────────────────────────────
📎 附件管理                 ← 新增
📁 选择文件夹
⟳ 已同步 · 刚刚
⚙ 设置
```

- 样式复用侧栏现有导航行：`h-7`、`text-[11.5px]`、`text-muted-foreground`，图标 `Paperclip`（`@phosphor-icons/react`）。
- 页签激活时该行用 `bg-nav-selected text-foreground`（与文件夹选中同口径）；同时文件夹行不再显示选中态
  （`Sidebar` 增加 `attachmentsActive`，文件夹的 `active` 条件加上 `!attachmentsActive`）。
- 点击行为：打开（或聚焦）`附件管理`页签；不切换当前文件夹，不改标题栏搜索。
- 不做角标计数（全量 `COUNT` 没必要每分钟算一次）。

### 2.2 页签行为

- 页签栏第一个仍是「当前文件夹」页签（不可关）；`附件管理` 是**单例**页签，追加在邮件页签之间，可关闭。
- 标签：`附件管理`，图标 `Paperclip`；`kind: "attachments"`（`DocTab` 增加这一种）。
- 已存在时只 `activate`，不重复打开；关闭后回到文件夹页签。
- 页签激活时画布不再渲染列表/阅读器分栏，`AttachmentsPage` 独占页签栏以下的整块画布。
- **首次打开后保持挂载**：切到别的页签时外层容器加 `hidden`（不卸载），筛选、搜索词、排序、滚动位置与已加载分页全部保留；页签关闭后组件同样保留，重新打开仍是上次的状态。隐藏期间不记录滚动（`scrollTop` 会被浏览器归零），重新激活时还原（见 2.3）。
- 换文件夹、进搜索、切标签时现有的 `tabs.reset()` 会把激活页签切回文件夹，但**不关闭**附件页签（与其他邮件页签一致）。

### 2.3 页面布局

```
┌ 页签栏（不变） ───────────────────────────────────────────────┐
├ 工具条 h-11 ────────────────────────────────────────────────┤
│ [文件夹 ▾]  [全部|已下载|下载中|未下载]                [搜索框]           │
├ 表头 h-7 ───────────────────────────────────────────────────┤
│ 文件名            大小   状态    操作          所属邮件        发件人  文件夹  时间  │
├ 行 h-8（虚拟滚动）───────────────────────────────────────────┤
│ 📄 报价单.pdf     2.3MB  已下载  回复：Q4 报价… 张三   收件箱  11-28 │
├──────────────────────────────────────────────────────────────┤
│ 共 1,234 条 · 每页 50 条               [上一页] 第 1 / 25 页 [下一页] │
└──────────────────────────────────────────────────────────────┘
```

- 工具条、表头固定，只有行区域滚动；滚动容器用 Cupertino `ScrollArea`（`viewportRef` 交给虚拟列表），
  不出现原生滚动条把列挤窄。
- **文件夹下拉**（2026-12-04）：默认「全部文件夹」，选项来自 `folders:list` 的全账户清单，只保留 `enabled` 且可选的文件夹；系统文件夹用中文角色名（与列一致），自建文件夹用服务器名。下拉分成两组并带小标题：**服务端账户**（单账户显示邮箱，多账户显示「服务端账户」并给每项追加 `· 邮箱`）与 **MailDesk**（本地文件夹不重复前缀），两组之间、以及「全部文件夹」与第一组之间用原生样式的分隔线（`SelectSeparator` 默认 `-mx-1`，两端不贴框线）。下拉最高 `360px`（窗口矮时 `100vh − 120px`），超出后静默滚动：**不显示纵向或横向滚动条**，也不使用下拉组件自带的上下箭头按钮，滚动只靠滚轮 / 触控板 / 键盘（CupertinoUI / Base UI Select 样式继续隐藏原生滚动条）。选择后写进 `AttachmentListQuery.folderId`，从第一页重取；与账户/状态/搜索是交集关系，也算「有筛选条件」。
- 表头沿用紧凑列表的列头口径：`h-7`、`text-mac-subheadline`、`text-mac-label-secondary`、列间 1px 竖线
  （`--table-line`）；**行间不画横线、也不做斑马纹**，不加投影。
- **列宽可调（2026-12-07）**：与邮件列表紧凑视图同一套交互——除文件名（占剩余宽度）外的列都带列分隔线把手，
  向左拖加宽、双击恢复默认；宽度存 `localStorage` 的 `maildesk.attachmentCols`（与 `maildesk.compactCols` 分开），
  默认 `{ 大小 80 / 状态 130 / 所属邮件 200 / 发件人 130 / 文件夹 110 / 时间 130 }`，各自有最小宽度；拖动时宽度**只在分界线两侧
  两列之间转移**（右列加宽多少、左邻就收窄多少，其余列与文件名不动，分界线紧跟鼠标），拖到任一列的最小宽度就停。
  表头与行共用同一份宽度，行内用 `style.width` 对齐。
- 行的 hover / 选中底色画在**圆角伪元素**上（`inset-x-1.5`、`rounded-[5px]`），对齐 Cupertino Table 的高亮条：
  行间上下各留 2px（合计 4px），第一行顶部、最后一行底部离表头 / 底栏也都是 4px（`first` / `last` 补齐）；hover 用
  `mac-content-alternate` 浅灰；**单击选中**用 `mac-selection` 蓝底 + 白字（`[&_*]:text-white!` 覆盖状态色），
  双击仍打开所属邮件。
- 行高 32px（`h-8`，单行内容；2026-12-07 从两行的 44px 收到一行高度）；蓝底白字与邮件列表一致，侧栏 / 设置左栏等导航项仍守 `--row-selected` 浅蓝 tint、文字不变白。
- 文件名列：按 MIME/扩展名给 16px 图标（复用阅读器附件的图标选择），文件名单行省略，`title` 给全名。
- 文件夹列：系统文件夹显示中文角色名（收件箱 / 已发送 / 草稿 / 垃圾邮件 / 已删除 / 归档，与侧栏一致），
  **MailDesk 本地文件夹显示为 `MailDesk · 名称`**（2026-12-15，避免与服务器同名「已删除」混淆），
  自建文件夹显示服务器名；`title` 与显示文本一致。
- 状态列：只表达状态，不放下载/取消按钮（这些操作走右键菜单）。
  - `未下载`：`text-muted-foreground`。
  - `下载中`（手动，`downloading`）/ `自动下载中`（预取，`prefetching`）：**来源图标 + 百分比 + 底部 2px 进度线**（2026-12-15 方案 A）——手动 `DownloadSimple`（主色）、自动 `CloudArrowDown`（主色 70%）；细线 `inset-x-2 bottom-0 h-0.5`，轨道 `foreground/10`、已完成段 `bg-primary` / `bg-primary/60`，选中行轨道 `white/25`、已完成段白色；百分比封顶 99%（`tabular-nums`），总量未知时只显示来源图标 + Spinner 不画线；状态列带 `role="progressbar"` / `aria-valuenow` / `aria-label`。手动下载行 hover 时百分比换成 `×` 取消按钮（`group-hover`，不触发选中）；自动预取不可取消。
  - `等待中`（`queued`，2026-12-18）：批量下载开始时主进程把待处理项登记进下载任务表（`downloadTracker.enqueue`），尚未开始的项在状态列显示「等待中」，并计入「下载中」筛选集合；轮到该项时出队并转成 `downloading`，跳过/失败/取消的项自动出队。
  - `已丢失`：本地账户 / 归档邮件的附件（`removable === false`）缓存丢失时显示红字「已丢失」，右键不提供下载。
  - `等待重试` / `已跳过`：持久化预取队列里的失败退避中 / 因超过大小上限跳过，次要墨色显示；右键仍可手动下载。
  - `已下载`：`text-success`（只显示文字，不再带勾选图标）；行内操作统一放在「操作」列（见下）。
  - `失败`：`text-destructive`；失败不覆盖已有的 `cachedAt`，有缓存时仍按已下载显示。
- 操作列：**常驻显示**三个图标按钮——打开附件 / 在文件夹中显示 / 删除本地副本；
  未下载时前两个置灰，删除还要求该附件 `removable`（本地账户与归档邮件的附件是唯一副本，按钮禁用）。
- 下载类操作只在右键菜单：未下载 / 失败行给「下载 / 重新下载」，手动下载中给「取消下载」；
  「复制文件路径」「删除本地副本」「打开所属邮件」同样在右键菜单。
- 路径：不在表格里常驻显示（太长）。`title`/右键菜单给完整路径；右键菜单：
  `打开` / `打开所属邮件` / `在文件夹中显示` / `复制文件路径` / `删除本地副本`（未下载时只有「下载」/「重新下载」与「打开所属邮件」；已丢失行只有「打开所属邮件」）。
- **多选与批量（2026-12-16）**：不新增复选框列，沿用邮件列表的交互——普通点击单选、`Ctrl/⌘+点击` 增减、`Shift+点击` 从活动行整段选中、`Ctrl+A` 全选当前已加载行、`Esc` 清空选择。选中 ≥1 行时工具条左侧的文件夹下拉 + 状态分段控件换成批量操作区（高度仍 h-11，不跳动）：`已选 N 项` + `下载` / `保存到…` / `删除本地副本` / 取消选择（✕）；按所选行当前资格禁用。任务开始后立即清空选择、收起批量操作区并恢复筛选与状态切换（2026-12-18 用户要求：批量工具条只在选中时出现，执行后消失），逐项进度只在行内状态列展示；运行中若重新选中行，批量操作按钮保持禁用。完成后底栏汇总结果（「已取消 · 完成 N · 跳过 K · 失败 M」）。选中行右键出批量菜单（`下载` / `保存到…` / `删除本地副本` / `取消选择`），未选中行右键保持单条菜单。
  - 下载：只把未下载、非进行中、非已丢失的行交给主进程；主进程逐项校验后按顺序串行调 `downloadAttachment`，已下载 / 进行中 / 已丢失跳过。
  - 保存到…：主进程弹一次目录选择框（取消则不发任务），逐项 `existingLocalFile ?? downloadAttachment` 后 `uniquePath` 复制并写 `local_path` / `recordDownloadPath`；`已丢失` 跳过。
  - 删除本地副本：只把已下载且 `removable` 的行交给主进程；UI 先弹 Alert 确认（标题「删除 N 个附件的本地副本？」，描述「已另存到其他位置的文件不受影响」），主进程再逐项走 `deleteAttachment`（唯一副本保护、取消预取、写 `skipAttachmentIds`、广播 `removed`）。
  - 切换筛选、文件夹、排序或搜索词清空选择；翻页清空选择；刷新后剔除已不在列表的 id；完成后底栏显示「已取消 · 完成 N · 跳过 K · 失败 M」（零值项省略）。批量任务只存在于当前会话（重启不续跑）。
  - **优先级**：批量任务开始时调用 `pauseAutoPrefetchForBatch()`，所有账户暂停启动新的自动预取邮件（正在跑的那封允许收尾）；结束（完成 / 取消 / 异常）后 `resumeAutoPrefetchAfterBatch()` 恢复队列。主进程并发固定为 1。
- 空态：
  - 没有账户：沿用「还没有配置账户」引导；
  - 有账户但没有附件：「这个邮箱还没有附件」；
  - 有筛选条件但无结果：「没有匹配的附件」，附带「清除筛选」按钮。
- 加载态用骨架行（3–5 行），不用整页 spinner；翻页请求期间「上一页 / 下一页」禁用，**分页固定每页 50 行**（`ATTACHMENTS_PAGE_SIZE`），底栏显示「共 N 条 · 每页 50 条」与「第 x / y 页」、上一页 / 下一页按钮（2026-12-19）；翻页后列表滚回顶部，不再滚动到底自动追加。
- 时间列显示 `yyyy/m/d hh:mm`（与设置里的同步时间同口径，`tabular-nums`），悬停给秒级绝对时间。
- 所有文案中文；状态必须带文字，不能只靠颜色。

### 2.4 状态判定（唯一事实来源）

| 状态 | 判定（主进程） | 展示 | 可用操作 |
| --- | --- | --- | --- |
| 已下载 | 缓存文件存在，或用户保存过的副本 `local_path` 仍存在 | `已下载` | 打开 / 在文件夹中显示 / 复制路径 / 删除本地副本（仅服务器副本仍存在时） |
| 下载中 | `downloads` 里有该 `attachmentId` 的手动进行中任务 | `下载中` + 进度 + 取消 | 取消 |
| 自动下载中 | 自动预取的 job 正在跑（`attachments:state` 的 `status = prefetching`） | 来源图标 + 百分比 + 底部细线（方案 A） | —（v1 不取消） |
| 失败 | 最近一次下载/预取失败，且没有缓存 | `失败` | 重新下载 |
| 未下载 | 以上都不满足 | `未下载` | 下载 |

优先级：进行中（`downloading` > `prefetching`）> 已保存 / 已缓存 > 失败 > 未下载。
取消（`canceled`）按未下载处理；有缓存时仍显示已下载。

### 2.5 两个入口的职责与同步

主进程是唯一状态源：`attachments:state`（状态）、`attachments:progress`（进度）、
`attachments:downloads`（进行中任务快照），DB 的 `attachment.cached_at` / `local_path`
是持久状态。两处 UI 只做投影，不各自维护状态机（标题栏下载浮层 2026-12-04 下线）：

| 入口 | 职责 | 显示 | 操作 |
| --- | --- | --- | --- |
| 正文附件 chips | 当前邮件的单个附件 | 未下载 / 自动下载中 N% / 下载中 N% / 已下载 / 已保存 / 失败 | 双击打开（必要时先下载）、右键保存 / 保存全部 |
| 附件管理页 | 全账户附图库 | 持久缓存状态 + 实时预取/下载进度 + 失败；「下载中」筛选集中看进行中的传输 | 下载 / 取消 / 打开 / 定位 / 复制路径 / 删除本地副本 / 打开所属邮件 |

自动预取只出现在「进行中」，完成/失败不进入下载历史；它通过 `cached` / `error` 事件同步到
正文 chips 与附件管理页。打开邮件不再触发预取。

- 「自动下载中」是**进行中**的状态，不是「符合条件但还没下」。收到新邮件（初次同步完成后）
  触发的静默预取会实时反映到这里；打开邮件不再预取附件。**没有开始下载的附件一律显示「未下载」**（不存在额外的候选队列）。
- **核心场景**：用户在外发大附件、公司电脑常开 MailDesk 提前预下载（邮件到达即开始、保存时零网络拷贝），
  完整链路、运维前提与已知边界见 `docs/attachments-audit.md` §1.1；改预取触发条件或调度前先读该节。
- 已下载的判定优先级：`local_path` 指向的文件存在 → 位置用保存路径；否则缓存文件存在 → 位置用缓存路径。
- `local_path` 失效（用户自己删了/移了文件）时，列表查询会把它当未保存处理（不改库，只影响本次展示；
  可选：发现失效时顺手清空该列）。

### 2.6 开发模式模拟附件分页（dev-only，2026-12-19）

真实邮箱附件数量少时，用开发模拟快速验证固定分页：

- 入口：附件管理页工具条与表头之间出现一条虚线 DEV 栏「DEV · 附件分页模拟」→「开启模拟」。
- 默认模拟 **237** 条附件（预设 `200 / 237 / 300`，输入框可改 1–5000 条）；开启后渲染层用固定
  `ATTACHMENTS_PAGE_SIZE = 50` 的模拟分页替代 `attachments:list` IPC——共 237 条 → 5 页、末页 37 行，
  底栏计数 / 页码 / 上一页 / 下一页 / 翻页回顶 / 清空选择都走真实组件逻辑；排序、筛选（状态、文件夹）、
  搜索与主进程查询语义一致（模拟数据全部为未下载，且不属于任何真实文件夹）。
- 只覆盖渲染层列表查询与翻页，不请求主进程、不改数据库；下载 / 打开 / 删除等行操作仍发真实 IPC，
  对模拟行会返回不存在错误。「关闭模拟」恢复真实数据；开关与总数存 `localStorage["maildesk.devAttachmentsPreview"]`。
- 生产构建由 `import.meta.env.DEV` 门控，不渲染面板、不读 localStorage 键、不包含模拟数据生成逻辑。

## 3. 数据模型

### 3.1 新增列（迁移 v11）

缓存目录是确定性的（`<userData>/attachments/<messageId>/<attachmentId>/<文件名>`），但**是否存在**要能在 SQL 里筛选，
所以给 `attachment` 增加一个时间戳列：

```sql
ALTER TABLE attachment ADD COLUMN cached_at INTEGER;
```

- 写入：附件下载成功（`streamToFile` + rename 完成）时写 `Date.now()`；缓存命中（`download()` 直接返回）也补写。
- 清理：`pruneAttachmentCache()` 删除目录时返回 `{ messageId, attachmentId }[]`，同步清空对应行的 `cached_at`；
  永久删除邮件/文件夹/账户、UIDVALIDITY 清空重拉时行会级联删除，无需额外处理。
- 懒修复：列表查询遇到 `cached_at` 非空但缓存文件不存在（被外部删掉），返回未下载并清空该行的 `cached_at`。
- `local_path` 保持原义：用户「保存 / 另存为 / 打开」后落到的真实文件路径，不参与缓存 LRU。

### 3.2 查询

新增 `src/main/db/attachments.ts`（不在 `messages.ts` 里继续堆）：

```sql
SELECT a.id, a.message_id, a.filename, a.mime, a.size, a.local_path, a.cached_at,
       m.subject, m.from_name, m.from_addr, m.sent_at,
       f.id AS folder_id, f.name AS folder_name,
       acc.id AS account_id, acc.email AS account_email
FROM attachment a
JOIN message m ON m.id = a.message_id
JOIN folder f ON f.id = m.folder_id
JOIN account acc ON acc.id = f.account_id
WHERE f.enabled = 1
  -- q：a.filename / m.subject / m.from_name / m.from_addr 四列 LIKE（转义 % _ \）
  -- status=downloaded：a.cached_at IS NOT NULL OR a.local_path IS NOT NULL
  -- status=missing：a.cached_at IS NULL AND a.local_path IS NULL
  -- status=downloading：不落库，主进程把下载管理器里进行中的附件 id 集合传进来（a.id IN (…)，空集合直接返回空页）
  -- accountId：可选
ORDER BY <sort> <dir>, a.id
LIMIT ? OFFSET ?
```

- 复用 `messages.ts` 的 LIKE 转义写法（`%` `_` `\`），不要直接拼用户输入。
- `COUNT(*)` 与列表共用同一段 `WHERE`（抽一个 `buildAttachmentWhere()`），返回 `{ items, total }`；
  行数超过 2 万时先照样返回（SQLite 计数很快），不做人为截断。
- 不 JOIN 读取 `body_text/body_html`；列表不需要正文。
- 索引：现有 `idx_attachment_message(message_id)` 足够支撑 JOIN；先不加新索引，
  实测 `ORDER BY m.sent_at DESC` 慢（>50ms）再考虑 `message(sent_at)` 或按 `a.id` 的键集分页。

## 4. 契约（shared / IPC / preload）

### 4.1 类型（`src/shared/types.ts`）

```ts
export interface AttachmentListItem {
  id: string
  messageId: string
  filename: string | null
  mime: string | null
  size: number | null
  subject: string | null
  fromName: string | null
  fromAddr: string | null
  sentAt: number | null
  folderId: string
  folderName: string
  accountId: string
  accountEmail: string
  /** 缓存文件的写入时间；null = 未缓存 */
  cachedAt: number | null
  /** 用户保存/另存为的路径 */
  localPath: string | null
}

export type AttachmentListStatus = "all" | "downloaded" | "downloading" | "missing"

export interface AttachmentListQuery {
  q?: string
  status?: AttachmentListStatus
  accountId?: string
  offset: number
  limit: number
  sort?: "time" | "size" | "name"
  direction?: "asc" | "desc"
}

export interface AttachmentStateEvent {
  attachmentId: string
  messageId: string
  status: "prefetching" | "downloading" | "cached" | "error"
  /** 已缓存/已保存时的路径，供行内直接展示 */
  path?: string
}

/** 兼容扩展：预取也会推进度，阅读器可据此忽略预取（保持「静默预取」） */
export interface AttachmentProgress {
  attachmentId: string
  loaded: number
  total: number | null
  source?: "manual" | "prefetch"
}
```

### 4.2 IPC（`src/shared/channels.ts` + `src/main/ipc/index.ts`）

| 通道 | 入参 | 返回 | 说明 |
| --- | --- | --- | --- |
| `attachments:list` | `AttachmentListQuery` | `{ items: AttachmentListItem[]; total: number }` | 分页查询；主进程把 `cachedAt` 与实际文件校验后返回 |
| `attachments:download` | `{ messageId, attachmentId }` | `{ ok: boolean; path?: string; error?: string }` | 按需下载到缓存；走下载管理器（进度 + 取消） |
| `attachments:locate` | `{ messageId, attachmentId, action: "reveal" \| "copy" }` | `{ ok: boolean; path?: string }` | `reveal` = `shell.showItemInFolder`；`copy` = 复制路径到剪贴板 |
| `attachments:delete` | `{ messageId, attachmentId }` | `{ ok: boolean; error?: string }` | 删除该附件的缓存目录并清 `cached_at` / `local_path`，状态回到「未下载」；用户另存的文件保留。**本地账户与已归档邮件的附件是唯一副本（服务器已删），主进程拒绝删除**，列表项的 `removable` 字段供 UI 隐藏入口 |
| `attachments:state` | 事件（主 → 渲染） | `AttachmentStateEvent` | 预取/下载开始与结束；页面用它做行内就地更新 |
| `attachments:batch-download` | `{ items: AttachmentBatchItem[] }` | `AttachmentBatchSummary` | 串行批量下载到缓存；逐项复用 download 事件，期间暂停新自动预取 |
| `attachments:batch-save` | `{ items: AttachmentBatchItem[] }` | `AttachmentBatchSummary` | 主进程弹目录选择框后逐项复制到目录并记 `local_path`；取消目录返回 `batchId: null, status: "canceled"` |
| `attachments:batch-remove` | `{ items: AttachmentBatchItem[] }` | `AttachmentBatchSummary` | 逐项走 `deleteAttachment`（已下载且 removable 才处理，主进程再校验唯一副本） |
| `attachments:batch-cancel` | `batchId` | `boolean` | 停止当前项（取消其下载）并清空剩余队列 |
| `attachments:batch` | 事件（主 → 渲染） | `AttachmentBatchState` | 批量任务计数与终态（running / done / canceled）；最多 1000 项（zod） |

- 现有 `attachments:progress` 增加 `source` 字段（不传视为 `manual`）。阅读器的 chip 只对 `manual` 显示百分比，
  保持「预取是静默的」这一产品口径（预取只由新邮件自动触发）。
- 现有 `attachments:reveal(attachmentId)` 只认识下载管理器里的任务，**不复用**；新页面走 `attachments:locate`
  （它同时认识 `local_path` 与缓存路径，不要求有下载任务）。
- 现有 `attachments:open(messageId, attachmentId)` 可复用（会先确保缓存，再交给系统默认程序）。
- zod：`attachmentListQuerySchema`（`limit` 1–500，默认 200；`offset` 0–1e6；字符串 trim、max 200），
  `attachmentLocateSchema`（action 枚举）。

### 4.3 preload（`MailApi.attachments`）

```ts
list(query: AttachmentListQuery): Promise<{ items: AttachmentListItem[]; total: number }>
download(messageId: string, attachmentId: string): Promise<{ ok: boolean; path?: string; error?: string }>
locate(
  messageId: string,
  attachmentId: string,
  action: "reveal" | "copy"
): Promise<{ ok: boolean; path?: string }>
onState(cb: (event: AttachmentStateEvent) => void): () => void
```

## 5. 主进程实现

### 5.1 状态与事件

- `AttachmentDownloader` 的 `AttachmentDownloadContext` 增加 `emit(event: AttachmentStateEvent)`：
  - `download()` 开始时（缓存未命中）发 `downloading`；命中缓存直接发 `cached`；
  - `prefetch()` 每个附件开始前发 `prefetching`，成功发 `cached`，失败发 `error`；
  - 手动下载成功由 `attachment-service.downloadAttachment()` 统一发 `cached`（避免两处重复，以 service 为准；`manager` 保留兼容导出）。
- `prefetch()` 给 `download()` 传 `onProgress`，通过 `attachments:progress` 带上 `source: "prefetch"` 推进度。
- 事件只广播给所有窗口（与现有 `attachments:downloads` 一致），渲染层按 `attachmentId` 合并。

### 5.2 缓存标记

- `AttachmentDownloader.run()` 在 `streamToFile` 成功后调用 `setAttachmentCached(attachmentId, Date.now())`；缓存命中同样补写。
- `attachments.ts` 的 `pruneAttachmentCache()` 改成返回被删目录的 `{ messageId, attachmentId }[]`；
  `attachments.ts`/启动流程拿到后调用 `clearAttachmentCached(ids)`。
- 启动时的 prune 在 DB 打开之后执行（现在是 `index.ts` 里 fire-and-forget，实现时确认顺序）。
- **迁移 v11 之前的旧缓存没有标记**：启动时 `backfillCacheFlags()` 扫描一遍 `cached_at IS NULL` 的行、
  文件存在就补写，并用 `setting.attachmentCacheV1` 标记只跑一次；不补的话老缓存会全部显示未下载。

### 5.3 列表接口

`sync/attachment-service.ts` 暴露 `listAttachments(query)`（`manager.ts` 兼容 re-export）：

0. `status === "downloading"` 时先取下载管理器里进行中的附件 id（`downloading` + `prefetching`），
   作为 id 集合传给 `db/attachments.ts`（空集合直接返回 `{ items: [], total: 0 }`，不查库）；
   其余筛选（搜索 / 账户 / 启用文件夹）照常与 id 集合取交集；
1. 调 `db/attachments.ts` 查一页；
2. 对 `cachedAt` 非空的行做一次 `cachedFile(cachePath)` 校验（并发上限 20），失效的行清标记并按未下载返回；
3. 对 `localPath` 非空的行做一次 `access` 校验，失效就当没有保存副本（可选顺手清列）；
4. 返回前把「缓存路径」算好（不返回给渲染层也行，`locate` 时现算）。

### 5.4 下载与定位

- `attachments:download` → `attachment-service.downloadAttachment()`（按账户路由到对应 engine；进度事件现成的）。
- `attachments:locate`：
  - 先看 `local_path` 是否 `existsSync`，有就用它；
  - 否则用 `attachmentCachePath(messageId, attachmentId, filename)`，存在才返回；
  - `reveal` 调 `shell.showItemInFolder(path)`；`copy` 用 `clipboard.writeText(path)`；
  - 都不存在返回 `{ ok: false }`，页面提示「文件不在本地，请先下载」。

## 6. 渲染层实现

### 6.1 页签集成

- `use-document-tabs.ts` 改为联合类型：
  ```ts
  type DocState =
    | { kind: "mail"; message: Message }
    | { kind: "attachments" }
  ```
  保留现有 `tabs` / `activeId` API；新增 `openAttachments()`（存在则激活）与 `attachmentsOpen`。
- `DocumentTabs.tsx`：`DocTab.kind` 增加 `"attachments"`，图标 `Paperclip`；单例（重复点击只激活）。
- `App.tsx` 渲染分支：
  ```
  activeId === "attachments" → <AttachmentsPage />
  activeId !== "folder"（邮件）→ readerFor(...)
  否则 → 列表 + 阅读器
  ```
  现有 `tabs.reset()` 的 effect 不动；附件页签的 `activeId` 被 reset 后不关闭。
- `Sidebar` 增加 `attachmentsActive` / `onOpenAttachments`；入口固定在「选择文件夹」上方。

### 6.2 页面组件

新增 `src/renderer/src/components/AttachmentsPage.tsx` + `src/renderer/src/hooks/use-attachments.ts`（2026-12-19 展示层拆分后：行/表头/底栏/删除确认在 `src/renderer/src/components/attachments/`，列宽在 `hooks/use-attachment-columns.ts` + `lib/attachment-columns.ts`，`AttachmentsPage.tsx` 仍为页面入口）：

- `useAttachments()`：
  - `query` 状态：`q`（防抖 250ms）、`status`、`accountId`、`sort`/`direction`；
  - 分页：固定 `ATTACHMENTS_PAGE_SIZE = 50`，按页取 `offset = page * 50` / `limit = 50` 并整体替换 `items`；筛选/排序/搜索变化回到第 1 页；页码越界（删除后总数变少）自动回落到最后一页；请求序号防串页；
  - 实时：订阅 `attachments.onState`，按 `attachmentId` 覆盖本地状态；
    订阅 `attachments.onProgress`（`source === "prefetch"` 也收），更新百分比；
    订阅 `sync.onEvent`（`messages` / `reconcile`）时对当前页做一次静默刷新（防抖 1s）；
  - 返回 `{ items, total, page, pageSize, pageCount, setPage, loading, failed, refresh, ... }`。
- 状态合并：`DB status`（cachedAt/localPath）→ 叠加 `stateMap`（prefetching/downloading/cached/error）→ 显示状态。
- 表格用 `@tanstack/react-virtual`（项目已有依赖），行高固定 32px；滚动容器是 `ScrollArea`，`viewportRef` 同时作为虚拟列表的 `getScrollElement`。
- 工具条控件复用：
  - 搜索 `<SearchField>`（`components/ui/search-field`，`size="lg"`，白底 + 发丝边，左侧放大镜图标）；
  - 状态 `<Tabs>`（`variant="default"` 分段控件，全部 / 已下载 / 下载中 / 未下载）；「下载中」筛选下订阅
    `attachments.onState` / `attachments.onDownloads`，**进行中 id 集合的签名变化时**防抖 300ms 重查当前页
    （进度事件不改签名，不会反复重查）；
  - 账户筛选已删除（2026-12-14），文件夹下拉按账户分组承担账户维度；
  - 搜索 `<SearchField>` 固定在工具条最右（`ml-auto`）；工具条不再放「共 N 个附件」计数与刷新按钮（计数保留在底部状态栏）。
- 行操作按钮 `size-7`、`hover:bg-foreground/10`（与标题栏控件同口径），不抢文件名宽度。
- 空态/加载态按 2.3；错误只提示一行「加载失败，点击重试」，不弹窗。
- 双击行 = 打开所属邮件（切到该邮件的邮件页签；需要按 `messageId` 取摘要，见 6.3）。

### 6.3 打开所属邮件

附件行只有 `messageId`，而 App 的邮件页签需要 `Message` 摘要：

- 新增 `messages:summary`（或复用 `messages:get` 后取摘要字段）按 id 返回 `MessageSummary`；
- App 提供 `openMessageById(id)`：拿到摘要 → `tabs.open(message)` → 选中并标已读；
- 如果邮件已被删除/移动，`messages:get` 抛 not-found，页面提示「邮件已不存在」并刷新。

## 7. 性能与预算

| 项 | 预算 |
| --- | --- |
| 第一页查询（1 万封 / 3 千附件） | < 80 ms |
| 缓存状态校验（200 行） | < 40 ms |
| 滚动 | 55 fps 以上（虚拟滚动 + 固定行高） |
| 内存 | 固定每页 50 行，整页替换；不跨页缓存多页 |

- 切页签不重新拉数据（组件保持挂载；只在首次进入与筛选变化时请求）。
- 行内进度更新只 `setState` 单行（用 `Map` + 行组件 memo），不整页重渲染。
- 搜索防抖 250ms；翻页 / 筛选请求用递增序号丢弃过期响应，同一时刻只采用最后一次结果。

## 8. 边界与坑

- **禁用文件夹**不进列表：与 `syncAll` / 托盘统计一致，避免管理页出现不在侧栏的邮件。
- **内嵌图不是附件**：`attachment` 表本来就只存真实附件（`content_id` 为空的已在外键/迁移里清过），不要额外过滤。
- **缓存 LRU 会清掉已下载文件**：详情/定位前必须校验文件存在，不能只看 `cached_at`。
- **保存副本与缓存是两份文件**：`local_path` 可能失效；定位 / 打开 / 预览 / 另存都优先 `local_path`（文件存在时直接用），其次缓存，都不存在才联网下载（2026-12-15）。
- **删除本地副本**：`removeAttachmentCache` 失败时返回错误、不清库标记；成功后清 `cached_at` / `local_path` 并广播 `removed`，同时在持久化预取队列里记录 `skipAttachmentIds`，避免自动预取把刚删的附件下回来。
- **预取与手动下载共用同一个 job**：同一条附件同时被预取和点下载时只跑一次，进度监听器各自挂；取消只对下载管理器可见。
- **事件风暴**：一次预取 5 个附件会连发 5 组 state/progress；行组件按 id memo，进度最多 8 次/秒（主进程已节流）。
- **不要在列表里读正文**：查询只 JOIN 摘要字段；`SELECT *` 会把 `body_html` 拖进内存（列表查询已有先例，实测 43ms → 2ms）。
- **页签与筛选的联动**：切到附件页签不改变当前文件夹；从附件页双击邮件会打开邮件页签，附件页签保持打开。
- **不要在渲染层拼路径**：缓存目录由主进程计算，渲染层只展示 `locate` 返回的路径。
- **批量任务只跑在主进程**：渲染层只发选中项与资格过滤；不要在前端循环调单条 IPC（无法统一串行、取消、暂停预取，还会绕过唯一副本再校验）。`src/main/attachment-batch.ts` 的 `createAttachmentBatchRunner(deps)` 实例（由 `attachments-runtime.ts` 组装）同一时间只允许一个任务，重复调用返回 `busy:` 错误而不抛 IPC 异常。
- **附件页的 Ctrl+A / Esc 走捕获阶段**：否则会落到 App 的全局 `useHotkeys`；捕获监听只在该页签 `active` 且没有弹层 / 菜单时消费，输入框聚焦时放行。

## 9. 实施步骤

1. 文档：`docs/PRD.md` 新增「4.2 页面清单」的附件管理行、第 5 章一节「附件管理」、6.x 的表格规范；
   更新目录与变更记录（版本 v0.7）。
2. 数据：迁移 v11（`cached_at`）+ `db/attachments.ts` 查询/计数 + `db` 单测。
3. 主进程：缓存标记、prune 清理、`listAttachments`、`attachments:locate`、prefetch 状态/进度事件。
4. 契约：`types.ts` / `schema.ts` / `channels.ts` / IPC / preload。
5. 渲染层：`use-document-tabs` 扩展、`Sidebar` 入口、`DocumentTabs` 图标、`AttachmentsPage` + `use-attachments`。
6. 文档同步：`sync.md` §7.1 / §13（缓存标记与预取事件）、`data-model.md`（迁移记录）、`pitfalls.md`（缓存校验/事件风暴）。
7. 测试与验收：`npm run typecheck`、`npm test`、`npm run check:docs`；真实邮箱手测三状态、进度、取消、定位、多账户。

## 10. 测试

**单测（vitest）**

- 迁移 v11 后旧库能打开、`cached_at` 为空；重复打开不重复迁移。
- `listAttachments`：状态筛选、文件名/主题/发件人中文搜索、LIKE 转义（`%` `_`）、排序与分页边界（账户筛选已于 2026-12-14 移除）。
- `listAttachments` 的 id 集合过滤：命中 / 未命中 / 空集合（空集合不查库直接返回空页）、与状态筛选叠加。
- `setAttachmentCached` / `clearAttachmentCached`；`prune` 返回的 id 能清标记。
- 只返回启用文件夹的附件。

**手测**

- 一封多附件：逐个下载 → 状态切换、进度、取消；
- 「下载中」筛选：下载/预取开始时行出现、结束（成功/失败/取消）时行消失；没有进行中的传输时显示「没有匹配的附件」；
- 打开邮件不再触发预取（2026-12-01）；初次同步完成后再收到一封带附件的新邮件 → 不打开也会自动下载，附件页状态从「自动下载中」变「已下载」；
  首次同步的历史邮件不触发自动下载；
- 已下载 → 「在文件夹中显示」定位到缓存文件；另存为后再看路径变成保存位置；
- 手动删掉缓存文件后刷新 → 回到未下载；
- 两个账户、几千个附件：首屏时间、滚动、翻页、搜索响应；
- 附件所属邮件被删除后双击行 → 提示并刷新；
- 关闭/重开页签、切文件夹、切搜索 → 页签状态符合预期。

## 11. 已确认（2026-11-30）

1. 「预下载」只指**正在预下载**；「符合条件但还没开始」= 未下载，不做候选队列。
2. 侧栏入口放在「选择文件夹」按钮**正上方**（底部固定区），激活时文件夹行不显示选中态。
3. ~~v1 不做多选与批量下载/批量保存~~ → 2026-12-16 按推荐方案实现：多选 + 下载 / 保存到… / 删除本地副本三个批量操作。
4. 用户另存的副本**算已下载**，定位时优先使用保存路径。
5. 列表默认**所有账户**；文件夹下拉按账户分组，不再单独提供账户筛选控件（2026-12-14）。
