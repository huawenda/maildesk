# Cupertino 全量重构方案（实验分支）

| 项目 | 内容 |
| --- | --- |
| 状态 | P6 清理完成（2026-12-06）：P1–P6 已过，文档/主题/依赖/死代码已收口；待验收与合并决策 |
| 分支 | `experiment/cupertino-theme` |
| 组件库 | [CupertinoUI](https://www.cupertino-ui.com/)（shadcn registry，macOS 27 观感） |
| 关联文档 | `docs/PRD.md`（行为规格）、`DESIGN.md`（token 镜像）、`docs/design-rules.md`（UI 红线）、`docs/rendering.md`（正文渲染） |

> 这是**重构计划**，不是规格。重构过程中任何行为变化仍要先改 PRD 再改代码；每阶段完成后同步 `DESIGN.md`、`docs/design-rules.md` 并跑 `npm run check:docs`。

---

## 1. 背景与目标

### 1.1 为什么重构

当前界面是「自研三栏 + shadcn/Radix + Tailwind」拼出来的，能用但缺一套稳定的视觉语言：字号、间距、控件高度、状态色都靠每次手感决定，同一个交互在不同弹窗里观感不一致。目标是用 CupertinoUI 的 macOS 27 组件与取值，把「可复用的壳」一次性定死。

### 1.2 目标

1. 外壳、通用控件、浮层、设置页全部换成 CupertinoUI 组件（源码进仓库，可改）。
2. 视觉取值统一来自 `macos.css` 的刻度（控件高度、圆角、材质、字号、填充阶）。
3. 保留 MailDesk 的业务内核与已有工程约束：三栏结构、虚拟滚动、iframe 正文、IMAP/IPC/数据层一行不改。
4. 重构后 `npm run typecheck`、`npm test`、`npm run check:docs`、`npm run build` 全绿。

### 1.3 非目标

- 不改主进程（同步、数据库、附件、托盘、窗口状态）。
- 不改邮件正文渲染（`HtmlBody`、CSP、`fitWidth`）。
- 不引入 CupertinoUI Pro（见 D5）。
- 不做移动端/响应式断点；仍是 Windows 桌面单尺寸区间。
- 不重写虚拟列表与阅读器的业务逻辑，只换视觉层。

---

## 2. 现状盘点

### 2.1 技术栈

Electron 45 · React 19 · TypeScript 5.9 · Tailwind v4 · shadcn（Radix）· `@phosphor-icons/react` · 自绘标题栏（frameless + thickFrame）· 八套主题（`data-theme` 覆盖语义 token）· `globals.css` 是 token 唯一取值处。

### 2.2 需要替换的界面资产

| 类别 | 现有文件 |
| --- | --- |
| 外壳 | `TitleBar` · `TitleBarSearch` · `Sidebar` · `DocumentTabs` |
| 列表 | `MessageList`（60KB，自研虚拟滚动 + 紧凑表格 + 分组吸顶） |
| 阅读器 | `Reader`（51KB）· `HtmlBody`（33KB，**不动**） |
| 通用浮层 | `ui/dialog` · `ui/dropdown-menu` · `ui/context-menu` · `ui/popover` · `ui/select` · `ui/input` · `ui/switch` · `ui/toggle` · `ui/toggle-group` |
| 业务弹窗 | Account / DeleteAccount / FolderPicker / EmptyFolder / LocalFolder / NewFolder / Purge / Shortcut / SyncStatus / Transfer / MailboxManage / Archive / DownloadsPopover |
| 页面 | `AttachmentsPage` |
| 辅助 | `OverlayScrollbar` · `Notice` · `MessageContextMenu` |

### 2.3 不能破坏的既有红线（摘自 `docs/design-rules.md`）

- 三栏固定：侧栏 220 / 列表 380（320～半窗）/ 正文满宽；无 Rail、无 Ribbon。
- 画布四边距 0、只保留上边框、侧栏展开时左上圆角。
- 选中行文字不变白；已读/未读用实色 ink 阶梯，不用透明度。
- 交互色全应用一套；hover 与选中必须可分辨（「主题态可见性」四条）。
- 邮件正文 iframe 原版式，不缩放、不反色（唯一例外 `fitWidth`）。
- 投影只有 `elevation-menu` / `elevation-dialog` 两档；画布无投影。
- 行高：紧凑 26 / 标准 60 / 标准三行 72；组头 24。

---

## 3. 关键决策（需要拍板）

### D1 主题策略：八套主题 vs macOS 浅/深 + accent

CupertinoUI 的 `macos.css` 只提供浅色、深色两套 appearance 和一组 accent（blue/red/green/…），组件大量直接使用 `--mac-*`（`--mac-content`、`--mac-label-secondary`、`--mac-selection`）。而 MailDesk 有八套 `data-theme`。

- **方案 B（推荐先做）**：直接吃 `macos.css`，主题收敛为「浅色 / 深色 + accent」。观感最正宗、改造量最小；代价是暂时失去雾青/纯白/Linear/Raycast 等主题。
- **方案 A（后续可选）**：保留八套主题，把 MailDesk 的 token **反向供给**给 `--mac-*`（`--mac-content: var(--card)`、`--mac-label: var(--foreground)`、`--mac-selection: var(--row-selected)`…），组件跟随八主题。代价是要维护一张映射表，且材质/玻璃/交通灯等组件专属值仍需固定。
- **方案 C**：长期双轨——macOS 外观下只提供浅/深，其余主题保留旧 shadcn 组件（两套 UI 并存）。**不建议**，维护成本最高。

> 已确认（2026-12-05）：**D1 采用方案 B**（暂时收敛为浅色 / 深色 + accent，P5 再评估是否映射八主题）；**D3 采用混合外壳**（macOS 工具栏视觉 + 现有 Windows 窗口三键）。

### D2 原语策略：Base UI 与 Radix 的过渡

CupertinoUI 组件依赖 **Base UI**（`@base-ui/react`），现有 shadcn 组件依赖 **Radix**。

- 过渡期允许两套并存，但**不再新增 Radix 组件**。
- 收口目标：`src/renderer/src/components/ui/` 全部换成 Cupertino 版本（Base UI），最后从依赖里移除 `radix-ui`。
- **2026-12-05 用户决策：全盘转向 Base UI 之后不再用「保留 Radix 行为、只换皮」的妥协方案。确实必须妥协时先提出，由用户拍板。**
- 当前仍在 Radix 的组件：无。`dialog` / `select` / `popover` / `toggle` / `toggle-group` 已于 2026-12-05 全部迁到 Base UI，`radix-ui` 依赖已移除。
- 风险：Dialog/Popover/Select 的 portal、焦点陷阱、关闭行为细节不同，`use-focus-trap`、快捷键作用域（PRD 6.5「表面优先」）要逐项回归。

### D3 外壳范围：用不用 Cupertino 的 Window / Dock

**不用。** `Window`/`Dock`/`WindowControls` 是网页里的假桌面：自带拖拽、缩放、最小化到 Dock、交通灯按钮。MailDesk 是真实 Electron 窗口（frameless + Windows 窗口三键 + 单实例 + Aero Snap），套进去会重复实现窗口管理，而且 Windows 上出现红黄绿交通灯与系统行为不一致。

只取：
- `Toolbar` / `ToolbarButton` / `ToolbarButtonGroup`（标题栏视觉）
- `MacSidebar` / `TreeView`（侧栏与文件夹树）
- `SearchField`（搜索胶囊，glass 变体）
- `Tabs`（文档页签，若 API 匹配）

窗口三键继续用现有自绘 Windows 按钮（最小化/最大化/关闭），只按 macOS 工具栏的间距与控件尺寸重排。

### D4 列表与阅读器：保留自研

- `MessageList` 的虚拟滚动、26px 紧凑表格、列宽拖拽、分组吸顶、多选、滚动位置保持，都是长期打磨出来的；Cupertino 的 `Table`/`List` 不支持虚拟化与这些行为，**不替换**，只把行、组头、列头的颜色/间距/字体换成 macOS 刻度。
- `Reader` 的 iframe 正文、远程图片策略、适配宽度、附件 chip 交互**不替换**，只换头部按钮、chip、下载浮层的视觉。
- 允许局部使用 Cupertino 的 `Button`、`Badge`、`Item`、`Popover`、`Progress`、`Spinner`、`Empty`、`Skeleton`。

### D5 许可边界：只用免费组件

- 免费 70 个组件 MIT，可改可提交。
- **Pro 组件与 app blocks 需要 license key，且一人授权**；本仓库是公开仓库，把 Pro 源码提交进来等于再分发，**禁止**。
- 因此 Pro 里的「Mail / Finder / System Settings」现成窗口不可用；MailDesk 的界面仍按本文档自建。

### D6 字体

`macos.css` 用系统字体栈（SF Pro 不可分发）。在 Windows 上会回退到 Segoe UI。

- **不打包 SF Pro，也不伪装成 SF**。
- 继续使用 `Segoe UI Variable Text / Segoe UI / Microsoft YaHei UI`，只接受 Cupertino 的字号与字重刻度。
- 结果会是「macOS 的骨架 + Windows 的字体」，这是本方案的已知观感差异，需在设计验收时确认可接受。

---

## 4. 目标架构

```
src/renderer/src/
  styles/
    globals.css          ← 唯一 token 事实源（八主题或浅/深）
    macos.css            ← Cupertino 主题（按 D1 决定是否原样引入）
  components/
    ui/                  ← Cupertino 组件（Base UI），源码进仓库
    shell/               ← TitleBar / Sidebar / Tabs / Search（新）
    mail/                ← MessageList / Reader / AttachmentsPage（保留，换视觉）
    dialogs/             ← 业务弹窗（复用 Cupertino Dialog/Alert）
  hooks/                 ← 不动（除样式相关）
```

- 组件分层：`ui`（无业务）→ `shell`（布局与导航）→ `mail`（业务）。
- 主题：组件不写 `dark:`，颜色只走 `--mac-*` 或语义 token；`data-theme` 仍挂在 `<html>`。
- 依赖新增（均为免费组件所需）：`@base-ui/react`、`class-variance-authority`、`tw-animate-css`、`lucide-react`（Cupertino 组件用 lucide，与现有 Phosphor 并存，收口时统一选一个）。

---

## 5. 组件映射表

| 现组件 | 目标 | 处理方式 |
| --- | --- | --- |
| `TitleBar` | `Toolbar` + `ToolbarButton` | 重写为工具栏，保留自绘窗口三键与拖动区 |
| `Sidebar` | `MacSidebar` + `TreeView` | 文件夹树换 TreeView，peek/停靠逻辑保留 |
| `DocumentTabs` | `Tabs`（若不匹配则保留） | 先验证键盘导航 `←/→/Home/End` 与 `Ctrl+Tab` |
| `TitleBarSearch` | `SearchField` | 用 glass 变体；范围下拉换 Pop-up Button |
| `ui/dialog` | `Dialog` / `Alert` | 确认类弹窗用 Alert，其余用 Dialog |
| `ui/dropdown-menu` / `context-menu` | `Menu` / `Context Menu` | 右键菜单与 ☰ 菜单 |
| `ui/popover` | `Popover` | 下载浮层、发件人抽屉（抽屉可继续自研） |
| `ui/select` | `Pop-up Button` | 设置里的主题、封数、文件夹选择 |
| `ui/input` / `ui/switch` / `ui/toggle*` | `Input` / `Switch` / `Toggle` / `Toggle Group` | 设置与账户表单 |
| `SettingsDialog` | `Grouped Form` + `Dialog` | 保留左侧分区导航（自研），右侧换 Grouped Form |
| `AttachmentsPage` | `Table` / `Item` | 排序、筛选、行内操作保留业务，视觉换 Table |
| `SyncStatusDialog` | `Dialog` + `Progress` + `Spinner` | 同步进度与错误摘要 |
| `Notice` | `Toast` | 成功/失败提示 |
| `OverlayScrollbar` | `Scroll Area` | 2026-12-14 全部迁移（含列表与附件页），自研组件已删除 |
| `MessageList` | **保留** | 只换颜色/字体/间距，不动虚拟化 |
| `Reader` / `HtmlBody` | **保留** | 头部按钮与 chip 换 Cupertino 控件 |
| `Window` / `Dock` / `WindowControls` | **不用** | 见 D3 |

---

## 6. 分阶段计划

每个阶段独立提交，阶段末跑全量检查（typecheck / test / check:docs / build），并请用户肉眼验收后再进入下一阶段。

### P0 基建（不改变观感）

1. `npx shadcn@latest registry add @cupertinoui`，写入 `components.json`（CLI 会把 `@cupertinoui` 当成 PowerShell 变量，命令里要加引号）。
2. 装 `macos-theme`：主题落到 `src/renderer/src/styles/macos.css`（CLI 默认会写到 `src/app/` 和字面量 `@/lib/utils.ts`，需手工搬移并合并）。
3. 扩展 `lib/utils.ts` 的 `cn()`：`extendTailwindMerge` 认识 macOS 的 text / radius / shadow 刻度。
4. **P0 暂不 `@import` macos.css**：此时还没有组件消费 `--mac-*`，提前引入只会让现有界面变成「半 Mac」的中间态；P1 换外壳时与 import 一起落地。
5. 验收：应用行为与观感不变、`typecheck` / `build` / `check:docs` 绿。

### P1 外壳

> 实测：免费 registry 里 **没有 `toolbar` 与 `mac-sidebar`**（请求返回 404，`window.tsx` 里只是引用 `MacSidebar`，并未附带实现），`Window`/`Dock` 也不适用（D3）。因此标题栏与侧栏改为**自建结构 + mac token / `mac-glass` / `mac-material-*` 工具类**，只复用免费存在的 `SearchField`、`Tabs`、`TreeView`。不要为了缺件去买 Pro。

- 搜索胶囊 → 已用 `mac-glass` + `text-mac-*` 重排（P1-1）。
- TitleBar → 自建 macOS 工具栏：36px 高、控件 28px、右侧 Windows 三键保留。
- Sidebar → 自建 mac 侧栏（`mac-material-sidebar`）+ `TreeView` 渲染文件夹树；保留 peek 抽屉与停靠动画。
- 页签 → 评估 `Tabs`（Base UI）能否承载现有键盘导航；不匹配就保留 `DocumentTabs` 只换视觉。
- 引入 `macos.css`（已在 `globals.css` 首行 import），确认它只提供 `--mac-*` 与工具类，不覆盖 MailDesk 的八套 `data-theme` token。
- 验收：三栏尺寸、滚动、拖拽、快捷键、暗色下 hover/选中全部回归。

### P2 通用控件与浮层

- Button / Input / Switch / Pop-up Button / Toggle Group / Menu / Context Menu / Dialog / Alert / Popover / Tooltip。
- 逐个替换业务弹窗（账户、文件夹选择、移动/复制、清空、永久删除、快捷键、归档、邮箱管理）。
- 验收：键盘 Tab/Esc、焦点回到触发元素、危险操作二次确认、表单校验。

**已完成（2026-12-05）**：
- 全局补 `@custom-variant dark`，把 `dark:` 绑到 `<html>.dark`（否则 Cupertino 组件的深色类走系统媒体查询，和项目主题脱节）。
- 从 registry 拉入 `button` / `textarea` / `checkbox` / `radio-group` / `alert-dialog` / `tooltip` / `progress` / `stepper` 备用。
- `Input` 换 28px / 6px 圆角 / 发丝边框 / 主色聚焦光晕；`Switch` 换 Base UI 胶囊开关（保留 `label/checked/onChange` 调用口径）；`Select` 保留 Radix 行为但换成 mac Pop-up Button + 材质菜单；`DialogContent` 换 `mac-window` 面与窗口投影（遮罩仍保持透明红线）。
- 待办：弹窗页脚统一换 `ui/button`（28px 胶囊）、危险确认换 `AlertDialog`、Toggle Group 换 Base UI（当前 API 是数组值，需改调用点）、Tooltip 替换原生 `title`。

**已完成（2026-12-05 第二批）**：
- 11 个业务弹窗（账户、新建/重命名/删除本地文件夹、文件夹选择、移动/复制、信箱管理、归档、清空、永久删除、删除账户）页脚统一换成 `ui/button` 的 28px 胶囊：主操作 accent、危险操作 destructive、取消 secondary。
- Toggle Group 保留 Radix 行为，视觉换成 mac 选中浮起（`bg-mac-content` + 半像素描边），避免现有 `type="single"` 调用点全部改写成 Base UI 数组值。
- 待办：危险确认换 `AlertDialog`（当前仍是 Dialog + 红按钮）、Tooltip、右键菜单与 ☰ 菜单换 Cupertino Menu、设置页内部按钮（P4）。

**已完成（2026-12-05 第三批）**：
- 确认类弹窗（删除账户 / 清空文件夹 / 永久删除）改用 `AlertDialog`：macOS 窄 HUD 面板、标题 + 说明 + 等宽胶囊按钮；遮罩保持透明，按钮仍由父级状态控制关闭，避免异步执行中被 Close 提前收掉。
- 右键菜单、☰ 账户菜单、搜索范围下拉、Popover 统一换 mac 材质浮层（`mac-material-menu` / `mac-material-popover`、`rounded-mac-menu` / `rounded-mac-popover`、`shadow-mac-menu` / `shadow-mac-popover`），菜单项 24px、选中走 `mac-menu-highlight`，危险项走 `mac-red`。
- 待办：Tooltip 替换原生 `title`、设置页内部按钮与账号列表（P4）、清理 Radix/Phosphor 二选一（P6）。

**已完成（2026-12-05 第四批）**：
- 下拉菜单与右键菜单正式迁到 `@base-ui/react/menu` / `context-menu`（Cupertino 版）：保留 `mac-material-menu` 毛玻璃，子菜单用独立 Portal + Positioner，修复「移动到…」子菜单被父级包含块/overflow 裁掉的问题。为兼容现有调用点，wrapper 保留 `Trigger asChild` 与 `Item onSelect` 写法。
- 菜单项改 `min-h-6` 自适应，账户两行项不再被 24px 定高裁切；`data-[popup-open]` 补充了触发按钮的打开态样式。

**已完成（2026-12-05 第五批，Radix 清零）**：
- `Select` 换 Base UI：调用点补 `items`（主题、加密方式、附件文件夹/账户筛选），SelectValue 显示标签；SubContent/Trigger 使用 Cupertino 的 mac Pop-up Button。
- `Toggle` / `Toggle Group` 换 Base UI：`value` 改为数组、`onValueChange` 取 `value[0]`，所有设置项与表格筛选的调用点已同步。
- `Popover` 换 Base UI（当前业务未使用，先统一实现）；`Dialog` 换 Base UI，保留透明遮罩、整数像素定位与「忙时禁止 Esc / 点外关闭」的 guard。
- 快捷键的浮层检测从 Radix 选择器改为 Base UI 的 `data-slot`；`npm uninstall radix-ui`，渲染层已无 Radix import。

**已完成（2026-12-06 第六批，Tooltip）**：
- 全局挂 `TooltipProvider`（400ms），新增 `Tip` 一行式包装，图标按钮直接用它替掉原生 `title`。
- 首批覆盖标题栏四个图标按钮与阅读器发件人行的置顶 / 未读 / 适配宽度。
- 待办：附件管理页、同步状态面板、侧栏与消息列表里的其余 `title` 逐步换成 `Tip`（P3/P4 与各自视觉改造一起做）。

**已完成（2026-12-14，后续批次）**：重新从 registry 引入并启用 `kbd` / `checkbox` / `progress`：
- 快捷键表与添加账户 / 文件夹选择弹窗的 Esc 键帽换 `Kbd`；
- 文件夹选择与添加账户第 2 步的勾选行从手写 `role="checkbox"` 改为 `label` + `Checkbox`（整行仍可点）；
- 首次同步卡片、归档进度、邮箱管理删除进度换 `Progress`（保留项目 1px 轨道、`bg-primary/15` 与失败/暂停语义色，进度语义交给 Base UI 的 `role="progressbar"`）。
- 空状态换 `Empty`（列表 / 阅读器 / 附件页 / 文件夹选择 / 移动目标 / 同步状态 / 设置账户 / 发件人抽屉），标题与说明沿用项目 body/callout 字号，不放大到组件默认的 17px；
- 加载骨架换 `Skeleton`（列表紧凑与标准两套、正文加载）；
- `Alert` 替换添加账户的测试失败 / 保存错误条与同步状态页顶部错误条（`variant="destructive"`）；
- `Label` 替换添加账户表单里的本地 `Label`，并给六个输入框补 `id` / `htmlFor`；
- `Field`（连带 `Separator`）替换账户表单的字段布局：`FieldGroup` + `Field` + `FieldLabel`，保留原两列网格与 11px 标签；
- `Toast` 替换 `Notice`：`showNotice` 改为 `toast.add`，失败带「日志」action，右上角堆叠；删除 `components/Notice.tsx`。
- `ScrollArea` 替换 `OverlayScrollbar`（2026-12-14，两批完成）：账户 / 设置 / 文件夹选择 / 移动 / 归档 / 邮箱管理 / 快捷键弹窗、侧栏、同步状态页、发件人抽屉、收件人列表，以及 `MessageList` / `AttachmentsPage`。`ScrollArea` 增加 `viewportRef` / `viewportProps` / `viewportClassName` / `horizontal` 四个适配参数；滚条改为容器内绘制、静止隐藏（组件库默认 `opacity-0`）。侧栏的 `showScrollbar` 开关随 `fixed` 细条一起作废；`OverlayScrollbar.tsx` 与 `.scrollbar-overlay` 已删除，虚拟列表继续用 `viewportRef` 作为 `getScrollElement`。
- 阅读器正文也换成 `ScrollArea`（2026-12-14）：`horizontal` 打开承担超宽邮件的横向滚动，右键菜单由外层 `ContextMenuTrigger` 包裹；删除 `.scrollbar-native` 与 `data-scrolling` 计时器。
- 收口（2026-12-14）：同步状态页三条手写进度条换 `Progress`；剩余可操作控件的原生 `title` 换 `Tip`（账户菜单、密码显示、列表排序 / 取消选择 / 已读点 / 列宽把手、发件人抽屉、邮箱管理删除），文本截断类 `title` 保留原生；分组标题不再挂 `title`（箭头 + `aria-expanded` 已足够）。
- 加载转圈（2026-12-15）：引入 `Spinner`（十二辐条 macOS 样式，`aria-label="Loading"` 保持英文），替换全项目 `CircleNotch` + `animate-spin`（约 30 处）；默认色改为 `text-current` 以跟随按钮 / 状态文字色。

### P3 列表与阅读器视觉

- 只改样式：紧凑/标准行、组头、列头、选中/hover、阅读器头部、附件 chip、下载浮层。
- 验收：26/60/72 行高不变、虚拟滚动帧率、滚动位置保持、正文 iframe 完全不受影响。

**已完成（2026-12-06 首批）**：列头/组头换 `text-mac-caption` / `text-mac-subheadline` 与次级墨色，标准视图组头条从 `bg-muted` 换 `mac-fill-*`；阅读器附件卡片换 6px 控件圆角、`mac-content` 底、`mac-accent` / `mac-green` / `mac-red` 图标块与进度条。
**已完成（2026-12-06 第二批）**：阅读器发件人行四个图标按钮与「更多操作」换 mac 控件圆角 / hover / 帮助标签；发件人抽屉换 `mac-content` 面与浮层投影；侧栏底部按钮、新建文件夹、附件管理页刷新与行内操作统一用 `Tip`。
**已完成（2026-12-06 第三批，P3 收尾）**：列表未读点 / 列宽把手 / 列宽指示条 / 「全部标为已读」/ 加载态换 `mac-accent`；页签关闭按钮换 `Tip`。截断文本与表格数据提示保留原生 `title`，这是有意区分：帮助标签只给可操作控件。
**验收**：26/60/72 行高、虚拟滚动、滚动位置、正文 iframe 未改；待用户肉眼确认。

### P4 页面级

- 附件管理页、同步状态、设置页、邮箱管理、自动存档、账户页。
- 验收：排序/筛选/分页/批量操作全部回归。

**已完成（2026-12-06 首批）**：设置页分区导航、关闭键、字号步进、账户卡片与添加账户按钮换 mac 控件；同步状态面板的标题、复制诊断 / 立即同步按钮、错误条与事件区换 mac 语义色。
**已完成（2026-12-06 第二批）**：自动存档与邮箱管理弹窗换 mac 卡片 / 分段控件 / 表头与次级墨色；内嵌确认层 `bg-popover` → `bg-mac-window`；DialogContent 移除与 `shadow-mac-window` 重复的 1px `border`，修复粗边框观感。
**已完成（2026-12-06 第三批）**：附件管理页表头/排序态/行/状态文案/下载进度/底部统计换 mac 字号与语义色；发件人抽屉去掉与浮层投影重复的 `border-l`。
**已完成（2026-12-06 第四批，P4 收尾）**：账户表单的字段提示、Esc 键帽、密码显示按钮、测试连接结果与错误条换 mac 字号与语义色。P4 页面级完成，待用户验收。

### P5 主题与收口

- 按 P1~P4 的观感决定 D1：收敛为 macOS 浅/深，还是投入 A 方案映射八主题。
- **2026-12-06 用户决策：深色对齐 macOS。** `:root[data-theme="graphite"]` 的语义 token 改为引用 `--mac-*`（画布 `mac-content`、弹窗 `mac-window`、墨阶 `mac-label` 阶梯、主色 `mac-accent`、交互色 `mac-fill-*`），不再保留石墨灰与 periwinkle 主色。
- **2026-12-06 用户决策：浅色主色也对齐 macOS 蓝。** `--primary` / `--ring` / `--nav-count-active` = `#0088FF`，选中 tint = `#E1F0FF`；浅色不再有两种蓝。
- 更新 PRD（布局/交互/颜色章节 + 变更记录）、`DESIGN.md`、`docs/design-rules.md`。
- 无障碍审计：对比度、焦点、aria、`prefers-reduced-motion`。
- 性能：毛玻璃/材质在 Windows 的合成开销、包体增量。
- 验收：`npm run build` + `npm run package:dir`，用户验收后决定是否合并 `main`。

**已完成（2026-12-06）**：PRD 6.2 / 7.2、`DESIGN.md`、`docs/design-rules.md` 已改为两套主题 + mac 口径；全局补 `prefers-reduced-motion` 降级；`typecheck` / `check:docs` / `build` 通过。待用户验收后做 `package:dir` 与合并决策。

### P6 清理

- 删除不再使用的旧 `ui/*`（checkbox / field / label / popover / progress / radio-group / search-field / separator / stepper / tabs / textarea / tree-view / window 共 13 个未被业务引用的文件）。
- 统一图标库：`dropdown-menu` / `context-menu` / `select` 的 lucide 图标换成 Phosphor（`Check` / `CaretRight` / `CaretUpDown` / `CaretUp` / `CaretDown`），并卸载 `lucide-react`。
- 删除旧主题代码与死 token：`globals.css` 删除 mist / warm / mono / linear / raycast / mono-dark 全部历史主题块（613 → 388 行），只保留默认 `:root` 与 `:root[data-theme="graphite"]`；清掉孤立注释与未引用的 `--radius` 残留说明。
- 文档同步：`DESIGN.md` / `docs/PRD.md` / `docs/design-rules.md` 移除八套主题叙述与已下线主题色值，改回「浅色 / 深色」两套；`npm run check:docs` 通过。

**已完成（2026-12-06）**：上述四项已落地；`typecheck` / `check:docs` / `build` 通过。

---

## 7. 视觉与交互取值（来自 macos.css）

| 组 | 取值 | 适配说明 |
| --- | --- | --- |
| 控件高度 | mini 16 / small 20 / medium 24 / large 28 / xl 36 | 设置页用 small/medium；主按钮用 large（28），**不放大到 32+** |
| 圆角 | control 6 / item 8 / group 12 / popover 20 / alert 34 / window 16 | 弹窗 20 会明显大于现有 12，属预期变化；列表行仍保持现有圆角 |
| 字号 | body 13、callout 12、caption 11、title 13/15/17/22 | 与现有 11–22 基本重合，不需要改字号表 |
| 颜色 | accent `#0088FF`、label 85/50/26%、fill 5/8/10%、border 10% | 文本类颜色必须压深到 ≥4.5:1，不直接使用 50% label |
| 选中 | macOS 是实心蓝 + 白字 | **不照搬**：保留浅蓝 tint + 深色文字（项目红线） |
| 材质/玻璃 | `--mac-material-*`、`--mac-glass-*` + blur 30px | Electron 下需实测滚动性能；不达标就退化为实色 `--mac-material-*` 的 90% 不透明值 |
| 投影 | 菜单 0 8px 48px / 弹窗 0 8px 48px | 与现有两档投影合并，不要同时保留两套 |

---

## 8. 无障碍与质量门禁

- 对比度：正文 ≥ 4.5:1，大字 ≥ 3:1；`--mac-label-secondary`（50%）不能直接用于正文。
- 键盘：所有 Cupertino 组件必须验证 Tab 顺序、Esc 关闭、焦点返回触发元素；保留 PRD 6.5「表面优先」的快捷键作用域。
- 语义：Dialog → `role="dialog"`、Alert → `alertdialog`、TreeView → `tree/treeitem`、Table → `table`。
- 动效：统一 `prefers-reduced-motion` 降级；玻璃与缩放动画在低端机可关闭。
- 每阶段必须通过：`npm run typecheck`、`npm test`、`npm run check:docs`、`npm run build`。

---

## 9. 风险与回滚

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| Base UI 与 Radix 行为差异 | 焦点、portal、关闭时机回归 | P2 逐弹窗回归；过渡期不删除 Radix，最后再收口 |
| 主题体系冲突 | 八主题全挂 | D1 先收敛浅/深；P5 再评估映射方案 |
| 密度变松 | 列表/设置行变高，信息密度下降 | 固定 26px 列表与 64px 设置行；控件只用 small/medium |
| Windows 上字体不匹配 | 「Mac 骨架 + Segoe 字体」 | 设计验收明确接受；不打包 SF Pro |
| 毛玻璃性能 | 滚动掉帧 | 实测；退化为实色材质 |
| Pro 许可 | 公开仓库再分发风险 | 只用免费组件；Pro 组件禁止入库 |
| 依赖膨胀 | 包体增大、构建变慢 | 只装用到的组件；P6 清理 Radix |

**回滚**：所有改动集中在 `experiment/cupertino-theme` 分支，按阶段提交；任阶段验收不通过就回退该阶段提交，`main` 不受影响。

---

## 10. 待确认

1. **D1**：接受「临时收敛为浅色 / 深色 + accent」，还是要求重构后仍保留八套主题？
2. **D3**：标题栏是否允许出现 macOS 工具栏视觉 + Windows 窗口三键的混合？
3. **验收方式**：每个阶段由你肉眼验收，还是需要我用 `MAILDESK_CAPTURE` 出像素对比图？
4. **字体**：接受 Segoe UI 回退，还是宁可引入 Inter 作为统一字族？
