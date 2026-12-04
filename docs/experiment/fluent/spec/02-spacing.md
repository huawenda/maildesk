# 间距 Spacing

## 1. 唯一刻度

实验分支只允许 Fluent 的 spacing token，不新增自定义刻度：

| Token | 值 | 典型用途 |
| --- | --- | --- |
| `spacingHorizontalXXS` / `spacingVerticalXXS` | 2px | 图标与文字、紧凑行内间隙 |
| `spacingHorizontalXS` / `spacingVerticalXS` | 4px | 控件内边距、列表行内间隙 |
| `spacingHorizontalSNudge` / `spacingVerticalSNudge` | 6px | 紧凑组合 |
| `spacingHorizontalS` / `spacingVerticalS` | 8px | 标准内边距、行间距 |
| `spacingHorizontalMNudge` / `spacingVerticalMNudge` | 10px | 工具条内元素间距 |
| `spacingHorizontalM` / `spacingVerticalM` | 12px | 卡片内边距、分区间距 |
| `spacingHorizontalL` / `spacingVerticalL` | 16px | 弹窗内边距、区块间距 |
| `spacingHorizontalXL` / `spacingVerticalXL` | 20px | 大区块 |
| `spacingHorizontalXXL` / `spacingVerticalXXL` | 24px | 页面级留白 |
| `spacingHorizontalXXXL` / `spacingVerticalXXXL` | 32px | 空态、引导页 |

具体 token 名以安装后的 Fluent 类型为准；上表是约定的刻度集合，不新增 3 / 5 / 7 / 9 / 11 这类值。

## 2. 使用规则

1. **组件内部优先交给 Fluent**：不要为 Fluent 组件重设 padding / gap。
2. **自定义布局用 token**：三栏容器、工具条、页签栏、附件 chip 等，用 `makeStyles` 引用 spacing token。
3. **相邻间距只由一方提供**：不要在父容器和子项上同时加 margin / gap，导致双倍间距。
4. **列表行高**：由布局常量决定（例如 32 / 44 / 56），行内间距用 token；行与行之间不加双倍 gap。
5. **弹窗**：标题区、内容区、按钮区之间用 1px 分隔线 + `spacingVerticalL`；不靠多层 margin 叠出距离。

## 3. 例外

- 三栏宽度、标题栏 / 页签栏 / 列表行高等结构尺寸是布局常量，见 [布局](01-layout.md)。
- 1px 分隔线不算 spacing，用 Fluent 的 stroke token。
- 图标尺寸属于 Fluent 图标组件的 `fontSize` / `size`，不手写像素。

## 4. 验收

- 全局搜索渲染层：不出现 `padding: "7px"`、`gap: 5`、`marginTop: 13` 这类任意值。
- 允许的 px 只出现在布局常量文件与全局 reset。
- 间距视觉走查：同一层级的两处间距应来自同一 token。
