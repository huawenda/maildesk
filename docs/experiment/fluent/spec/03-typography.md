# 字体 Typography

## 1. 原则

- 使用 Fluent 的 type ramp 与字体 token，不自己发明字号。
- 第一轮**接受 Fluent 默认密度**；如果比 `main` 大，记录到偏离日志，而不是用 12.5px 这类值硬压。
- 字体族走 theme 的 `fontFamilyBase`；中文补齐 `Microsoft YaHei` 属于主题 token 覆盖，允许。

## 2. 使用方式

1. 优先用 Fluent 的文本组件或排版组件（`Text`、`Caption1`、`Body1`、`Subtitle2` 等，以实际 API 为准）。
2. 自定义元素用 `makeStyles` 引用 `fontSizeBase*`、`lineHeightBase*`、`fontWeight*`。
3. 不写 `font-size: 12.5px`、`line-height: 18px` 这类值。
4. 数字列（未读数、时间、大小）用 Fluent 的等宽数字 token 或 `fontVariantNumeric`，不手写字体。

## 3. 层级约定（实验第一版）

| 用途 | Fluent 对应 |
| --- | --- |
| 页面 / 弹窗标题 | Subtitle2 或 Title3（以实际 token 为准） |
| 区块标题 | Subtitle1 / Body1Strong |
| 正文与列表主文本 | Body1 |
| 次要信息（发件人、时间、文件夹） | Caption1 / Body1 的次要前景色 |
| 角标、辅助说明 | Caption2 / Caption1 |
| 阅读器邮件主题 | Title3 / Title2 |
| 邮件正文 | 不使用 Fluent 字体，保持邮件源字体（iframe 内） |

> 具体映射在 M1 实现后回填本表；如果 Fluent 的层级不够用，记录偏离，不临时造字号。

## 4. 行高与截断

- 行高由 Fluent 对应 token 决定，不手写。
- 单行截断用 Fluent 的 `truncate` 能力或 CSS `text-overflow: ellipsis`，不改变字号。
- 列表行高属于布局常量；行内文字居中，不用 padding 硬凑。

## 5. 中文与标点

- 中文文案、英文标识符，保持现有项目约定。
- 时间、未读数、大小使用 `tabular-nums` 或 Fluent 对应能力。
- 标题与正文的中文换行交给浏览器，不手动插入换行。

## 6. 验收

- 渲染层无任意 `fontSize` / `lineHeight`。
- 同一层级的文本使用同一个 Fluent 排版 token。
- 浅色 / 深色下文字对比度达标，见 [无障碍](08-accessibility.md)。
