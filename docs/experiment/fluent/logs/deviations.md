# 偏离日志

记录 Fluent 体系没有覆盖、或为了项目需求必须绕开的地方。每条都要说明：为什么 Fluent 不够、替代实现、用到的 token、风险。

| 编号 | 区域 | 问题 | 替代实现 | Tokens | 风险 / 待验证 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| D-001 | 布局 | Fluent 没有 Ant Layout / Grid 式的应用外壳与栅格 | CSS Grid / Flex 自建三栏，尺寸走布局常量 | spacing、stroke | 结构自由度大，容易回到随手写数值 | M0 已实现 |
| D-002 | 列表 | Fluent 无邮件式虚拟列表 | 保留 `@tanstack/react-virtual`，行样式用 token | spacing、color | 需验证与 Fluent 焦点 / 选中态的配合 | M2 已实现（200 封假数据） |
| D-003 | 正文 | 邮件正文是第三方 HTML，不能用 Fluent 排版 | 复用现有 `HtmlBody`（DOMPurify + iframe + 源版式），外层只给容器；iframe 的边框 / display 改为内联样式 | 仅外层背景 / 边框走 token | 深色主题下正文不反色 | M3 已接入 |
| D-008 | 正文组件 | 复用的 `HtmlBody` 是旧实现，含 Tailwind 类名与 Phosphor 图标（远程图片提示条） | 提示条改为 Fluent `Button` + `ImageRegular`，iframe 去掉 Tailwind 类名；提示条样式走 `makeStyles` | colorNeutralBackground2、colorNeutralStroke2、fontSizeBase200 | 已无 Tailwind / Phosphor | M5 已解决 |
| D-004 | 标题栏 | 无边框窗口与窗口三键是桌面特例 | 自绘标题栏，按钮用 Fluent `Button` | spacing、color | 36px 高度能否容纳焦点环 | M0 已实现 |
| D-005 | 密度 | Fluent 默认 type ramp 大于现有界面 | 第一轮接受默认；列表行用 56px 承载三行 | fontSize / lineHeight | 列表列宽与三栏尺寸可能不足 | M0 观察中 |
| D-006 | 中文 | Fluent 默认字体栈可能缺中文字体 | Windows 下回退到系统中文字体，暂不覆盖 | fontFamily | 后续若出现字重不一致再改 theme | 已验证（暂不覆盖） |
| D-007 | 页签 | Fluent `Tab` 没有 dismiss / 关闭插槽，塞嵌套按钮会破坏语义 | 在 Tab 外层包一个定位容器，关闭按钮作为兄弟节点绝对定位，TabList 仍能注册页签；关闭按钮可被 Tab 聚焦，`Ctrl+W` 也可关闭 | color、spacing | 关闭按钮不在 Tab 内部，视觉上仍对齐；页签与关闭键是两个 Tab 停靠点 | 已实现 |

## 记录规则

- 新偏离先加到表中，状态为「待实现」。
- 实现后改为「已实现」，补上代码位置。
- 复盘时把偏离按「体系缺口 / 项目特例 / 临时妥协」分类。
