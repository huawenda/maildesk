# 账户设置弹窗

## 1. 基本信息

- 名称：`AccountDialog`
- 对应 Fluent 组件 / 原语：`Dialog`、`DialogSurface` / `Body` / `Content` / `Actions`、`Field`、`Input`、`SpinButton`、`Dropdown` + `Option`、`Button`、`Divider`、`MessageBar`、`Spinner`、`Text`
- 使用位置：侧栏顶部账户行
- 是否自建：否，只做组合

## 2. Anatomy

- 标题：`DialogTitle`「账户设置」，右侧关闭键。
- 提示：`MessageBar intent="info"`「MailDesk 只通过 IMAP 收信，不需要 SMTP。」
- 表单：
  - 邮箱地址（`Input type="email"`，必填）
  - 密码 / 授权码（`Input type="password"` + 显示 / 隐藏按钮，必填）
  - 显示名称（`Input`，可选）
  - `Divider` + 「IMAP 服务器」小节
  - 服务器（`Input`，必填）+ 端口（`SpinButton`，1–65535）
  - 加密方式（`Dropdown`：SSL/TLS、STARTTLS、无）
- 测试结果：`MessageBar`（success / error），测试中按钮内显示 `Spinner`。
- 底部：取消、测试连接、保存。
- 尺寸：宽 `ACCOUNT_DIALOG_WIDTH`，端口列宽 `ACCOUNT_PORT_WIDTH`，窄窗口下收窄。

## 3. Tokens

| 用途 | Token |
| --- | --- |
| 背景 | `colorNeutralBackground1`（DialogSurface 默认） |
| 文字 | `colorNeutralForeground1` / `colorNeutralForeground3` |
| 边框 | 组件默认 `colorNeutralStroke1` / `Divider` 默认 |
| 间距 | `spacingVerticalL` / `spacingVerticalM` / `spacingVerticalS` / `spacingHorizontalM` / `spacingHorizontalXXL` |
| 圆角 | 组件默认 |
| 阴影 | `shadow64`（组件默认） |
| 动效 | Fluent 默认 |

## 4. 状态

| 状态 | 表现 | 来源 |
| --- | --- | --- |
| Rest | 预填当前账户的邮箱、显示名称、服务器、端口、加密方式；密码为空 | 自建初始值 |
| Hover | 输入 / 按钮 / 下拉默认 hover | Fluent |
| Pressed | 组件默认 | Fluent |
| Focus-visible | 组件 focus ring | Fluent |
| Selected | 加密方式当前选项 | Fluent |
| Disabled | 测试中「测试连接」与「保存」禁用；`SpinButton` 到边界时对应按钮禁用 | Fluent |
| Loading | 测试连接时按钮内 `Spinner`，结果区暂不显示 | 自建 |
| Error | 提交后空值 / 邮箱格式 / 端口越界显示 `validationMessage`；测试失败显示 error `MessageBar` | Fluent `Field` + `MessageBar` |

## 5. 键盘与语义

- 可聚焦：关闭键、各输入框、密码显隐、端口步进、加密下拉、取消 / 测试 / 保存。
- 键位：`Esc` 关闭；`Tab` 顺序按视觉顺序；`Enter` 在输入框内提交表单；`SpinButton` 支持上下键。
- ARIA：`Dialog` 自带 `role="dialog"` / `aria-modal`；`Field` label 关联输入；密码显隐按钮有 `aria-label`；测试结果 `MessageBar` 自带 role。
- 焦点顺序：关闭键 → 邮箱 → 密码 → 显隐 → 显示名称 → 服务器 → 端口 → 加密 → 取消 → 测试 → 保存。
- 焦点归还：关闭后由调用方 ref 把焦点还给侧栏账户行。

## 6. 覆写与偏离

- 是否覆写 Fluent 内部样式：否。
- 是否新增 token：否；新增结构常量 `ACCOUNT_DIALOG_WIDTH` / `ACCOUNT_PORT_WIDTH`。
- 偏离日志：无新增。

## 7. 验收

- [x] 无 hex / 任意字号 / 任意间距
- [x] 全部状态可用
- [x] 键盘可达
- [x] 浅色 / 深色检查
- [x] 文档已更新
