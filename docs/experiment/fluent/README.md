# Fluent 前端实验：文档体系

> 状态：第一轮 M0–M5 已完成；第二轮 R1（账户设置表单）、R2（附件管理页）、R3（附件排序与多选）、R4（邮件列表日期分组）、R5（当前组头吸顶）、R6（相对日期假数据）已完成。FluentProvider、浅深主题、三栏壳、页签、200 封虚拟列表与多选、阅读器 iframe 正文、设置 / 移动复制 / 账户弹窗、附件管理页、键盘流与 a11y 走查全部走假数据。`main` 未改动，复盘已写。
> 目标不是替换现有产品，而是用 MailDesk 做一次「在成熟设计体系里严格实现」的训练。

## 1. 实验目标

- 用 **Fluent UI v9 / Fluent 2** 从零重建渲染层，完全按它的设计体系实现。
- 丢掉 Tailwind、shadcn/ui、Radix、Phosphor，样式只用 Griffel + Fluent tokens，图标只用 Fluent 图标。
- 业务逻辑先不接，用**假数据**把 UI 跑完整；后续再换成 `window.mail`。
- 产出一份可复盘的材料：Fluent 覆盖了什么、没覆盖什么、代价是什么。

## 2. 非目标

- 不改 `src/main`、`src/preload`、IPC 契约、数据库与同步逻辑。
- 不追求功能对齐；账户管理、附件下载、自动存档等流程不在第一轮。
- 不把实验视觉带回 `main`，除非复盘后单独决定。
- 不混用两套样式体系：实验分支里没有 Tailwind，也没有 shadcn。

## 3. 计划中的分支

- 分支：`experiment/fluent-renderer`
- 形式：独立 worktree，`main` 继续可运行。
- 目录：实验分支里重建 `src/renderer/src`，保留 `src/main`、`src/preload`、`src/shared` 不动。

## 4. 第一轮范围（切片）

1. 应用外壳：无边框标题栏、☰、浅深切换、窗口三键
2. 侧栏：文件夹树、未读数、选中态
3. 文档页签 + 邮件列表（虚拟滚动）
4. 阅读器 + HTML 正文 iframe
5. 设置弹窗（只做外观页） + 移动/复制弹窗
6. 浅色 / 深色两套主题

先不做：搜索、附件管理页、账户表单、同步状态、空态之外的业务弹窗。

## 5. 里程碑

| 阶段 | 内容 | 通过条件 |
| --- | --- | --- |
| M0 | Vite + React 19 + FluentProvider + 浅深主题 + 静态三栏壳 | React 19 / Electron 下可运行，主题切换正常，包体有记录 |
| M1 | 标题栏、侧栏、页签 | 键盘可达，token 无任意值 |
| M2 | 列表 + 虚拟滚动 + 行状态 | 选中 / hover / 未读 / 多选可用 |
| M3 | 阅读器 + iframe + 附件 chip | 原版式正文不被破坏 |
| M4 | 设置弹窗 + 移动弹窗 | Fluent Dialog 的焦点与 Esc 行为完整 |
| M5 | a11y 走查、键盘流、复盘 | 验收清单全部通过，复盘文档完成 |

## 6. 文档地图

- [决策 0001：选 Fluent UI v9](decisions/0001-fluent-ui.md)
- [决策 0002：严格 token 规则](decisions/0002-strict-token-rules.md)
- [Token 模型](spec/00-token-model.md)
- [布局 Layout](spec/01-layout.md)
- [间距 Spacing](spec/02-spacing.md)
- [字体 Typography](spec/03-typography.md)
- [配色 Color](spec/04-color.md)
- [组件 Components](spec/05-components.md)
- [层级与动效 Elevation / Motion](spec/06-elevation-motion.md)
- [交互状态 Interaction](spec/07-interaction.md)
- [无障碍 Accessibility](spec/08-accessibility.md)
- [假数据 Mock](spec/09-mock-data.md)
- [项目结构](spec/10-project-structure.md)
- [组件规格模板](checklists/component-spec.md)
- [PR 检查清单](checklists/pr-review.md)
- [验收清单](checklists/acceptance.md)
- [偏离日志](logs/deviations.md)
- [M0 记录](logs/m0.md)
- [M1 记录](logs/m1.md)
- [M2 记录](logs/m2.md)
- [M3 记录](logs/m3.md)
- [M4 记录](logs/m4.md)
- [M5 记录](logs/m5.md)
- [R1 记录](logs/r1.md)
- [R2 记录](logs/r2.md)
- [R3 记录](logs/r3.md)
- [R4 记录](logs/r4.md)
- [R5 记录](logs/r5.md)
- [R6 记录](logs/r6.md)
- [设置弹窗规格](components/settings-dialog.md)
- [移动 / 复制弹窗规格](components/move-copy-dialog.md)
- [账户设置弹窗规格](components/account-dialog.md)
- [附件管理页规格](components/attachments-page.md)
- [邮件列表规格](components/message-list.md)
- [复盘](logs/retrospective.md)

## 6.1 八个维度与文档

| 维度 | 文档 |
| --- | --- |
| Layout 布局 | [布局](spec/01-layout.md) |
| Spacing 间距 | [间距](spec/02-spacing.md) |
| Typography 字体 | [字体](spec/03-typography.md) |
| Color 配色 | [配色](spec/04-color.md) |
| Components 组件 | [组件](spec/05-components.md) |
| Elevation 层级 | [层级与动效](spec/06-elevation-motion.md) |
| Interaction 交互 | [交互状态](spec/07-interaction.md) |
| Accessibility 无障碍 | [无障碍](spec/08-accessibility.md) |

## 7. 文档规则

1. **文档先行**：任何界面先写组件规格，再写代码。
2. **偏离必须记录**：Fluent 没覆盖或必须绕开的地方，写进 [偏离日志](logs/deviations.md)，说明原因、替代方案、风险。
3. **不写色值**：文档与代码都不写 hex；颜色只引用 token 名。
4. **一个组件一份规格**：按 [组件规格模板](checklists/component-spec.md) 写，不靠口头约定。
5. **实验结束必须复盘**：按 [复盘模板](logs/retrospective.md) 回答「值不值得继续」。
