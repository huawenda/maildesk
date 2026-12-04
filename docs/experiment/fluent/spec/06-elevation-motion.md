# 层级与动效 Elevation / Motion

## 1. 层级

实验里只保留少量层级，不按组件各造一套阴影。

| Token | 用途 |
| --- | --- |
| `shadow2` | 轻浮层：页签、chip 的极轻抬升（如需要） |
| `shadow4` | 工具条 / 轻浮面（尽量少用） |
| `shadow8` | 菜单、Tooltip、下拉浮层 |
| `shadow16` | 弹窗、对话框 |
| `shadow64` | 不用于日常界面 |

- 画布、列表、阅读器本身**不加投影**。
- 阴影与边框二选一：已经有 1px 描边的浮层不再叠重阴影。
- 阴影颜色不手写，使用 Fluent shadow token。

## 2. 圆角

| Token | 用途 |
| --- | --- |
| `borderRadiusSmall` | 小控件、标签 |
| `borderRadiusMedium` | 按钮、输入框、列表行 |
| `borderRadiusLarge` | 画布左上角、弹窗内容块 |
| `borderRadiusXLarge` | 大卡片（谨慎） |
| `borderRadiusCircular` | 头像、圆形按钮 |

- 不新增圆角档；Fluent 组件自身圆角不改。
- 画布/列表等容器按布局需要可用 `borderRadiusLarge`。

## 3. 动效

- 时长与曲线全部用 Fluent motion token，不手写毫秒与贝塞尔曲线。
- 常用：极快 / 快 / 标准 / 慢；交互反馈优先用最快一档。
- 只动 `transform` 与 `opacity`；不改宽高、不做布局动画（侧栏展开等特殊场景例外，需记录）。
- 尊重 `prefers-reduced-motion`：关闭非必要动效。

## 4. 层级（z-index）

- Fluent 的 portal / 浮层自带层级；应用层不抢它的 z-index。
- 自建浮层（如拖动分隔线）层级常量集中管理，最多三档：内容、浮层、拖拽中。
- 不用 `z-index: 9999` 这类魔法数。

## 5. 验收

- 渲染层无手写 `box-shadow`、无手写 `transition` 时长/曲线。
- 阴影只出现在浮层；列表与正文平面没有阴影。
- 减少动效开启后，界面仍可用。
