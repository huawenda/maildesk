# 0002：严格 token 规则

- 状态：已决定
- 日期：2026-12-04

## 决策

实验分支按「先学会体系，再谈定制」执行。第一轮不接受“看着差不多”的写法。

### 必须

1. 样式只通过 `makeStyles` + Fluent `tokens` 编写。
2. 颜色、字号、行高、字重、间距、圆角、阴影、动效、层级，全部引用 Fluent token。
3. 主题只通过 `createLightTheme` / `createDarkTheme` 与 `FluentProvider` 切换。
4. 组件优先用 Fluent 自带的 props / slots / 变体；第一轮**禁止覆写组件内部样式**。
5. 图标只用 `@fluentui/react-icons`。
6. 状态由 Fluent 组件自身提供；不自己写一套 hover / focus / disabled 颜色。
7. 每个 Fluent 未覆盖的地方都要进 [偏离日志](../logs/deviations.md)。

### 禁止

- 十六进制、`rgb()`、`hsl()` 直接写在样式里。
- 任意字号（如 12.5px）、任意间距（如 7px）、任意圆角。
- Tailwind 类名、shadcn / Radix 组件、Phosphor 图标。
- 在实验分支里同时装两套样式方案。
- 用 `!important` 或全局选择器改 Fluent 组件内部结构。

### 允许的例外

1. **应用结构常量**：三栏宽度、标题栏高度、列表行高、页签栏高度。集中写在 `layout.ts`，单位 px，必须在 [布局](../spec/01-layout.md) 里列明。
2. **全局 reset / 行为样式**：`user-select`、滚动条隐藏、iframe 容器。放进一个极小的 `global.css`，逐条说明。
3. **Fluent 无法表达的布局**：CSS Grid / Flex 的结构本身可以用原生 CSS，但间距、颜色、边框必须来自 token。

## 例外流程

1. 先尝试用 Fluent 的组件或 token 解决。
2. 解决不了，写进偏离日志：问题、为什么 Fluent 不够、替代实现、用到的 token、风险。
3. 在 PR 检查清单里勾选「已记录偏离」。
4. 复盘时统计偏离数量与类型，判断是体系问题还是项目特例。

## 为什么这么严

这次实验的目的不是“做出一个新界面”，而是验证：

- 一个成熟体系能不能覆盖邮件客户端的真实需求；
- 在严格约束下，开发速度和一致性会变成什么样；
- 哪些地方必须偏离，偏离的代价有多大。

如果第一轮就大量覆写，实验会退化成“用 Fluent 的壳写自己的旧 UI”，学不到体系本身。
