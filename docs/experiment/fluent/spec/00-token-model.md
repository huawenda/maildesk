# Token 模型

Fluent 2 的 token 分三层，实验里按同一顺序取用，不跳级。

## 1. 三层

| 层 | 作用 | 例子 |
| --- | --- | --- |
| Global（基础） | 与主题无关的原始值：中性色阶、品牌色阶、字号基数、圆角基数 | 灰阶、品牌 ramp、`fontSizeBase300` |
| Alias（语义） | 与主题、场景绑定的语义：背景、文字、边框、交互态 | `colorNeutralBackground1`、`colorBrandBackground`、`colorNeutralForeground2` |
| Component（组件） | 某个组件的局部变量，由 Fluent 组件内部使用 | Button 的背景、Input 的边框 |

## 2. 取用顺序

1. **组件 props / 变体**：能用 Fluent 的 `appearance`、`size`、`shape` 解决，就不写样式。
2. **Alias token**：自定义布局或 Fluent 没有的组件，用语义 token（背景、文字、边框、状态）。
3. **Global token**：只在确实需要原始值时使用，优先仍走 alias。
4. **应用常量**：仅限布局尺寸，集中管理并记录。

## 3. 常用 token 类别

- 颜色：`colorNeutralBackground*`、`colorNeutralForeground*`、`colorNeutralStroke*`、`colorBrandBackground*`、`colorBrandForeground*`、`colorPaletteRed*`、`colorPaletteGreen*`、`colorPaletteYellow*`
- 间距：`spacingHorizontalXXS` … `spacingHorizontalXXXL`、`spacingVertical*`
- 字体：`fontFamilyBase`、`fontSizeBase*`、`lineHeightBase*`、`fontWeightRegular/Medium/Semibold/Bold`
- 圆角：`borderRadiusSmall/Medium/Large/XLarge/Circular`
- 阴影：`shadow2/4/8/16/64`
- 动效：`durationUltraFast/Faster/Fast/Normal/Slow`、`curveEasyEase/curveAccelerate*` 等
- 层级：Fluent 组件自带 portal / z-index；应用层只保留少量层级常量

> 具体可用名以 M0 安装后的 `@fluentui/tokens` 类型为准；文档先约定类别，不硬编码不存在的名字。

## 4. 主题

- 浅色：`createLightTheme(brandRamp)`
- 深色：`createDarkTheme(brandRamp)`
- 第一阶段使用 Fluent 默认品牌蓝；不自定义 ramp。
- 中文字体：如 Fluent 默认字体栈缺少中文，允许在 theme 的 `fontFamilyBase` 里补 `Microsoft YaHei`，这属于主题 token 覆盖，不算组件覆写。

## 5. 禁止

- 在组件里写 `color: "#..."`、`padding: "7px"`。
- 为单个组件新建一套私有 CSS 变量。
- 绕过 theme 自己维护 `.dark` 类。
- 把 `main` 的语义 token（`--card`、`--row-hover` 等）带进实验分支；两套体系不混。
