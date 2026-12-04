# 附件管理页

## 1. 基本信息

- 名称：`AttachmentsPage`
- 对应 Fluent 组件 / 原语：`Table` / `TableHeader` / `TableRow` / `TableHeaderCell` / `TableBody` / `TableCell`、`Input`、`Dropdown` + `Option`、`Badge`、`Button`、`Spinner`、`Text`
- 使用位置：侧栏底部「附件管理」→ 画布单例页签
- 是否自建：页面自建，内部全部用 Fluent 组件

## 2. Anatomy

- 页签：`附件管理`，单例、可关闭，图标 `AttachRegular`；已打开时只激活不重复创建。
- 工具条（44px）：
  - 搜索 `Input`（文件名 / 主题 / 发件人），前置搜索图标
  - 类型 `Dropdown`：全部类型 / PDF / 图片 / 表格 / 文档 / 压缩包
  - 状态 `Dropdown`：全部状态 / 已缓存 / 未缓存 / 下载中
  - 刷新按钮（假刷新，900ms 内 `Spinner`）
- 表头（28px）：选择列、文件名、大小、状态、所属邮件、文件夹、时间；表头 `position: sticky` 固定在滚动容器顶部。表格用 `border-collapse: separate` + `border-spacing: 0`，因为 Chrome 下 `collapse` 会让 `th` 的 sticky 失效。
- 排序：六个数据列表头内是按钮，点击切换升序 / 降序，`th` 上写 `aria-sort`，激活列显示箭头；大小按数值、时间按日期、状态按「下载中 → 已缓存 → 未缓存」排序。
- 表格行（44px）：`Checkbox`、文件类型图标 + 文件名、大小、状态 `Badge`、主题、文件夹、时间。
- 多选：表头 `Checkbox` 全选当前筛选结果（部分选中为 mixed）；行 `Checkbox` 单选，`Ctrl` / `Meta` 点击切换，`Shift` 点击选区间，聚焦行按 `Space` 切换。表头与行的 Checkbox 都包在 `justify-content: center` 的容器里，保证选择列对齐。
- 选择栏（44px，有选中时出现）：`已选择 N 项` +「另存为（演示）」+「清除选择」。
- 底部状态栏（28px）：`已显示 N / M`。
- 空态：无附件「这个邮箱还没有附件」；有筛选无结果「没有匹配的附件」+「清除筛选」。
- 整页占满页签以下画布，不与列表 / 阅读器分栏。

## 3. Tokens

| 用途 | Token |
| --- | --- |
| 背景 | `colorNeutralBackground1` / 工具条 `colorNeutralBackground2` |
| 文字 | `colorNeutralForeground1` / `colorNeutralForeground3` |
| 边框 | `colorNeutralStroke2`（表头、行、工具条、底栏） |
| 间距 | `spacingHorizontalM` / `spacingHorizontalS` / `spacingVerticalXS` |
| 圆角 | 组件默认 |
| 阴影 | 无（页面不加深） |
| 动效 | Fluent 默认 |

## 4. 状态

| 状态 | 表现 | 来源 |
| --- | --- | --- |
| Rest | 行内容静态展示 | 自建 |
| Hover | 行背景 `colorNeutralBackground1Hover` | 自建 |
| Pressed | 行按下保持 hover 色 | 自建 |
| Focus-visible | 行 outline 2px，`outlineOffset: -2px` | 自建 |
| Selected | 活动行与勾选行都用 `colorNeutralBackground1Selected`；勾选状态由 `Checkbox` 表达 | 自建 + Fluent |
| Sorted | 表头按钮显示升 / 降箭头，`aria-sort` 同步 | 自建 |
| Disabled | 刷新中刷新按钮禁用，图标换 `Spinner` | Fluent |
| Loading | 刷新中按钮显示 Spinner，不清空表格 | 自建 |
| Error | 本轮不做 |—|

## 5. 键盘与语义

- 表格语义由 Fluent `Table` 提供，表头单元格可读。
- 漫游 `tabIndex`：活动行 0，其余 -1；`↑` / `↓` / `Home` / `End` 移动，`Space` 勾选 / 取消，`Enter` 打开所属邮件。
- 搜索与下拉正常 Tab 进入；工具条按视觉顺序。
- 双击行 / 按 `Enter` 打开所属邮件页签（演示）。
- 行 `aria-label` 含文件名、状态、所属邮件，便于读屏。

## 6. 覆写与偏离

- 是否覆写 Fluent 内部样式：否。
- 是否新增 token：否；行高复用 `ATTACHMENT_ROW_HEIGHT`，工具条复用 `TABBAR_HEIGHT`，选择列宽 `ATTACHMENT_CHECKBOX_WIDTH`。
- 偏离日志：无新增。

## 7. 验收

- [x] 无 hex / 任意字号 / 任意间距
- [x] 全部状态可用
- [x] 键盘可达
- [x] 浅色 / 深色检查
- [x] 文档已更新
