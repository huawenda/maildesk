# 组件 Components

## 1. 原则

- 能用 Fluent 组件完成的，绝不自己写。
- 第一轮不覆写 Fluent 组件内部样式；只通过 props / slots / 变体 / theme 调整。
- Fluent 没有的组件，用 Fluent 原语组合，并记录到 [偏离日志](../logs/deviations.md)。
- 每个业务组件都按 [组件规格模板](../checklists/component-spec.md) 写一份规格。

## 2. 组件映射

| MailDesk 元素 | Fluent 对应 | 备注 |
| --- | --- | --- |
| 按钮 / 图标按钮 | `Button`、`ToggleButton`、`MenuButton` | 标题栏控件用 `appearance="subtle"` |
| 输入框 | `Input` | 搜索框、筛选框 |
| 下拉选择 | `Dropdown` / `Combobox` | 文件夹筛选、账户筛选 |
| 开关 | `Switch` | 设置项 |
| 滑块 / 步进 | `Slider` / `SpinButton` | 字号等数值项 |
| 弹窗 | `Dialog` | 设置、移动/复制、确认 |
| 菜单 | `Menu`、`MenuTrigger`、`MenuPopover` | 右键、更多菜单 |
| 页签 | `TabList` / `Tab` | 文档页签 |
| 树 / 文件夹 | `Tree` / `TreeItem` | 侧栏文件夹；是否采用在 M1 评估 |
| 提示 | `Tooltip` | 图标按钮 |
| 轻提示 | `Toast` / `Toaster` | 操作反馈 |
| 加载 | `Spinner`、`Skeleton` | 列表与正文 |
| 空态 | 组合 `Text` + 图标 | Fluent 无专门空态组件 |
| 徽标 / 角标 | `Badge`、`CounterBadge` | 未读数 |
| 头像 | `Avatar` | 发件人 |
| 分隔线 | `Divider` | 区块分隔 |
| 进度 | `ProgressBar` | 附件 / 同步 |
| 消息条 | `MessageBar` | 错误 / 提示 |
| 表格 | `DataGrid`（可选） | 邮箱管理；邮件列表不适合表格，见下 |

## 3. 必须自建的组件

这些 Fluent 不直接提供，属于实验的重点观察对象：

1. **应用外壳 / 三栏布局**：CSS Grid + spacing token。
2. **无边框标题栏与窗口三键**：自绘，按钮用 Fluent `Button`。
3. **虚拟化邮件列表**：保留 `@tanstack/react-virtual`（非视觉库），行样式用 token。
4. **文档页签的关闭键 / 激活态**：TabList 组合或自定义。
5. **邮件正文 iframe**：完全保留现有渲染逻辑，不套 Fluent 样式。
6. **附件 chip**：Fluent `InteractionTag` 或自定义。

## 4. 组合规则

- 自定义组件只消费 Fluent 的 token 与基础组件，不复制 Fluent 的视觉规则。
- 不把多个 Fluent 组件的内部 DOM 拼在一起做“新组件”；优先用官方 slot。
- 组件尺寸（小 / 中 / 大）优先用 Fluent 的 `size`，不新增尺寸档。
- 组件状态（hover / pressed / focus / disabled）交给 Fluent；自定义组件要显式覆盖全部状态并写进规格。

## 5. 验收

- 每个 Fluent 组件记录：用了哪些 props、是否覆写、为什么。
- 第一轮目标：**Fluent 组件内部样式覆写数 = 0**。
- 自建组件的间距、颜色、圆角、阴影全部来自 token。
