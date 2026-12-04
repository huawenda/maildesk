# 邮件列表与日期分组

## 1. 基本信息

- 名称：`MessageList`
- 对应 Fluent 组件 / 原语：无直接对应；列表行与组头用 `makeStyles` + token 自建，行本身是原生 `button`
- 使用位置：文件夹页签左侧列表
- 是否自建：是（虚拟化用 `@tanstack/react-virtual`，见偏离 D-002）

## 2. Anatomy

- 列头（28px）：未读点、发件人 · 主题、时间、大小。
- 日期组头（28px）：左「今天 / 昨天 / M月D日 / YYYY年M月D日」，右「N 封」。
- 吸顶组头：滚动后当前组头 `position: sticky; top: 0` 固定在列表顶部；真实组头仍在顶部时不显示，避免重复。
- 邮件行（56px）：未读点、发件人 + 星标 + 附件图标、主题、摘要、时间、大小。
- 列表整体 `role="listbox"`，行 `role="option"`，组头 `role="presentation"`。
- 虚拟列表把组头与邮件行扁平化成同一条 `rows`，组头固定 28px，行固定 56px。

## 3. Tokens

| 用途 | Token |
| --- | --- |
| 背景 | `colorNeutralBackground1` |
| 列头 / 组头背景 | `colorNeutralBackground2` |
| 文字 | `colorNeutralForeground1` / `colorNeutralForeground3` |
| 边框 | `colorNeutralStroke2` |
| 间距 | `spacingHorizontalM` / `spacingHorizontalS` / `spacingHorizontalXS` |
| 圆角 | `borderRadiusCircular`（未读点） |
| 阴影 | 无 |
| 动效 | 无 |

## 4. 状态

| 状态 | 表现 | 来源 |
| --- | --- | --- |
| Rest | 行内容静态展示 | 自建 |
| Hover | `colorNeutralBackground1Hover` | 自建 |
| Pressed | 保持 hover 色 | 自建 |
| Focus-visible | 2px 实线，`outlineOffset: -2px` | 自建 |
| Scrolled | 当前日期组头吸顶，显示组名与封数 | 自建 |
| Selected | `colorNeutralBackground1Selected` | 自建 |
| Disabled | 无 |—|
| Loading | 无（假数据同步完成） |—|
| Error | 无 |—|

## 5. 键盘与语义

- 漫游 `tabIndex`：整个列表只有一个 Tab 停靠点，活动行 0，其余 -1。
- `↑` / `↓` / `K` / `J` 在邮件行之间移动，跳过组头；`Home` / `End` 到首 / 末封；`Enter` 打开页签。
- `Ctrl+A` 选中当前文件夹全部邮件。
- 行 `aria-selected` 表示选中集，`aria-current` 表示阅读器活动邮件。

## 6. 覆写与偏离

- 是否覆写 Fluent 内部样式：否（列表自建）。
- 是否新增 token：否；行高、列头高来自 `layout.ts`。
- 偏离日志：D-002（Fluent 无邮件式虚拟列表）。

## 7. 验收

- [x] 无 hex / 任意字号 / 任意间距
- [x] 全部状态可用
- [x] 键盘可达
- [x] 浅色 / 深色检查
- [x] 文档已更新
