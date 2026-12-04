# 设置弹窗（外观）

## 1. 基本信息

- 名称：`SettingsDialog`
- 对应 Fluent 组件 / 原语：`Dialog`、`DialogSurface`、`DialogBody`、`DialogContent`、`DialogActions`、`RadioGroup` / `Radio`、`Switch`、`Divider`、`Text`、`Button`
- 使用位置：侧栏底部「设置」
- 是否自建：否，只做组合

## 2. Anatomy

- 标题区：`DialogTitle`「设置」，右侧 `DialogTrigger action="close"` 的图标按钮。
- 正文区：`DialogBody` → `DialogContent`，三个小节，小节之间用 `Divider`。
  - 主题：`RadioGroup` 两项（浅色 / 深色），各带天气图标与说明。
  - 侧栏：「启动时折叠侧栏」`Switch` + 说明。
  - 阅读：「默认适配邮件宽度」`Switch` + 说明。
- 底部：`DialogActions` 只保留「完成」按钮，关闭弹窗。
- 尺寸：宽 `SETTINGS_DIALOG_WIDTH`（`layout.ts`），窄窗口下用 `100vw - spacingHorizontalXXL * 2` 收窄。

## 3. Tokens

| 用途 | Token |
| --- | --- |
| 背景 | `colorNeutralBackground1`（DialogSurface 默认） |
| 文字 | `colorNeutralForeground1` / `colorNeutralForeground3`（说明） |
| 边框 | `colorNeutralStroke2`（Divider 由组件默认） |
| 间距 | `spacingVerticalL` / `spacingVerticalM` / `spacingVerticalS` / `spacingHorizontalXXL` |
| 圆角 | 组件默认 `borderRadiusXLarge` |
| 阴影 | `shadow64`（组件默认） |
| 动效 | Fluent 默认 |

## 4. 状态

| 状态 | 表现 | 来源 |
| --- | --- | --- |
| Rest | 主题选中项高亮，开关保持当前值 | Fluent |
| Hover | `Switch` / `Radio` / `Button` 默认 hover | Fluent |
| Pressed | 组件默认 | Fluent |
| Focus-visible | 组件 focus ring | Fluent |
| Selected | `Radio` 选中、`Switch` 打开 | Fluent |
| Disabled | 本轮没有禁用项 |—|
| Loading | 无 |—|
| Error | 无 |—|

## 5. 键盘与语义

- 可聚焦：标题关闭键、Radio、Switch、完成按钮。
- 键位：`Esc` 关闭；`Tab` / `Shift+Tab` 顺序移动；方向键切换 Radio；`Space` 切换开关。
- ARIA：`Dialog` 自带 `role="dialog"` / `aria-modal`，标题由 `DialogTitle` 关联。
- 焦点顺序：关闭键 → 主题单选 → 侧栏开关 → 适配宽度开关 → 完成；打开时聚焦首个可聚焦元素，关闭后回到「设置」按钮。
- 焦点陷阱：由 Fluent `Dialog` 提供。
- 焦点归还：打开按钮不是 `DialogTrigger`，关闭后由调用方用 ref 把焦点还给「设置」按钮。

## 6. 覆写与偏离

- 是否覆写 Fluent 内部样式：否。
- 是否新增 token：否。
- 结构常量：`SETTINGS_DIALOG_WIDTH` 加入 `layout.ts`。
- 偏离日志：无新增。

## 7. 验收

- [x] 无 hex / 任意字号 / 任意间距
- [x] 全部状态可用
- [x] 键盘可达
- [x] 浅色 / 深色检查
- [x] 文档已更新
