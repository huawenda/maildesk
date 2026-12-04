# 配色 Color

## 1. 来源

- 颜色只来自 Fluent theme：`createLightTheme` / `createDarkTheme`。
- 第一阶段使用 **Fluent 默认品牌蓝**，不自定义品牌 ramp。
- 不把 `main` 的 `--card`、`--row-hover`、`--border` 等 token 带进实验分支。

## 2. 语义映射

| 用途 | Fluent token（类别） |
| --- | --- |
| 应用外壳背景 | `colorNeutralBackground*`（外壳一档） |
| 列表 / 阅读画布 | `colorNeutralBackground*`（内容一档） |
| 浮层 / 菜单 / 弹窗 | `colorNeutralBackground*` + `shadow*` + `colorNeutralStroke*` |
| 主文字 | `colorNeutralForeground1` |
| 次要文字 | `colorNeutralForeground2` |
| 弱化文字 / 占位符 | `colorNeutralForeground3` / `colorNeutralForeground4` |
| 结构线 / 行线 | `colorNeutralStroke1` / `colorNeutralStroke2` |
| 主色 / 选中 | `colorBrandBackground*`、`colorBrandForeground*` |
| 悬停 / 按下 | Fluent 组件自带；自定义区域用 `colorSubtleBackgroundHover/Pressed` |
| 正确 / 成功 | `colorPaletteGreenForeground*` / `colorStatusSuccess*` |
| 警告 | `colorPaletteYellow*` / `colorStatusWarning*` |
| 错误 / 危险 | `colorPaletteRed*` / `colorStatusDanger*` |
| 信息 | `colorBrand*` 或 `colorStatusInfo*` |

具体 token 名以安装后的类型为准；原则是**语义优先，不直接取中性色阶数值**。

## 3. 使用规则

1. 不写 hex / rgb / hsl；不新建 CSS 颜色变量。
2. 不为单个组件发明颜色；优先用组件自带 appearance。
3. 选中态与 hover 态必须可区分，不能连成一块。
4. 深色主题只通过 `FluentProvider` 的 theme 切换；不写 `.dark` 选择器。
5. 邮件正文 iframe 保持源邮件配色，不套 Fluent 颜色；深色主题下也不反色（与 `main` 一致）。

## 4. 对比度

- 正文文字与背景 ≥ 4.5:1；大字号 / 非文本图标 ≥ 3:1。
- 选中态、焦点环、危险按钮都要在浅色与深色下检查。
- 具体检查方法见 [无障碍](08-accessibility.md)。

## 5. 验收

- 渲染层搜索不到颜色字面量。
- 同一语义在浅色 / 深色下都来自对应的 Fluent 语义 token。
- 所有状态色只用于状态，不做装饰。
