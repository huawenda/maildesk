# 移动 / 复制弹窗

## 1. 基本信息

- 名称：`MoveCopyDialog`
- 对应 Fluent 组件 / 原语：`Dialog`、`DialogSurface`、`DialogBody`、`DialogContent`、`DialogActions`、`Dropdown` + `Option`、`Field`、`Text`、`Button`
- 使用位置：阅读器「更多」菜单 → 移动到文件夹 / 复制到文件夹
- 是否自建：否，只做组合

## 2. Anatomy

- 标题：`DialogTitle`「移动邮件」/「复制邮件」，右侧关闭键。
- 说明：`DialogBody` 顶部一行正文，显示邮件数量；单封时附主题。
- 目标文件夹：`Field` 包 `Dropdown`，选项来自同一账户的服务器文件夹，排除容器行与当前文件夹；子文件夹显示「其他文件夹 / 测试1」。
- 底部：`DialogActions` 取消 + 主按钮（「移动」/「复制」），未选目标时主按钮禁用。
- 尺寸：宽 `TRANSFER_DIALOG_WIDTH`，窄窗口下同设置弹窗收窄。

## 3. Tokens

| 用途 | Token |
| --- | --- |
| 背景 | `colorNeutralBackground1`（DialogSurface 默认） |
| 文字 | `colorNeutralForeground1` / `colorNeutralForeground3` |
| 边框 | 组件默认 `colorNeutralStroke1` |
| 间距 | `spacingVerticalL` / `spacingVerticalM` / `spacingVerticalS` / `spacingHorizontalXXL` |
| 圆角 | 组件默认 |
| 阴影 | `shadow64`（组件默认） |
| 动效 | Fluent 默认 |

## 4. 状态

| 状态 | 表现 | 来源 |
| --- | --- | --- |
| Rest | 默认选中第一个可用目标；没有可用目标时主按钮禁用 | 自建初始值 + Fluent |
| Hover | Dropdown / 按钮默认 hover | Fluent |
| Pressed | 组件默认 | Fluent |
| Focus-visible | 组件 focus ring | Fluent |
| Selected | Dropdown 当前选项 | Fluent |
| Disabled | 无可用目标时主按钮禁用 | Fluent |
| Loading | 无 |—|
| Error | 无 |—|

## 5. 键盘与语义

- 可聚焦：关闭键、Dropdown、取消、主按钮。
- 键位：`Esc` 关闭；Dropdown 内方向键 / `Enter` 选择；`Enter` 触发默认主按钮。
- ARIA：`Dialog` 自带语义；`Field` 的 label 关联 Dropdown。
- 焦点顺序：关闭键 → Dropdown → 取消 → 主按钮；关闭后焦点回到「更多」按钮。
- 焦点陷阱：由 Fluent `Dialog` 提供。
- 焦点归还：关闭后由调用方用 ref 把焦点还给阅读器的「更多」按钮。

## 6. 覆写与偏离

- 是否覆写 Fluent 内部样式：否。
- 是否新增 token：否。
- 结构常量：`TRANSFER_DIALOG_WIDTH` 加入 `layout.ts`。
- 偏离日志：无新增。

## 7. 验收

- [x] 无 hex / 任意字号 / 任意间距
- [x] 全部状态可用
- [x] 键盘可达
- [x] 浅色 / 深色检查
- [x] 文档已更新
