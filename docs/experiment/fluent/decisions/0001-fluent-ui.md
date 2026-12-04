# 0001：实验分支采用 Fluent UI v9 / Fluent 2

- 状态：已决定（文件阶段，未创建分支）
- 日期：2026-12-04

## 背景

MailDesk 现有渲染层是 Tailwind + shadcn/Radix + 自定义 token，组件够用但缺少一套成体系的约束，视觉容易随感觉漂移。实验分支要从零重建前端，在成熟设计体系里严格实现，用来训练系统化前端能力。

## 候选

| 候选 | 结论 | 原因 |
| --- | --- | --- |
| Fluent UI v9 / Fluent 2 | **采用** | 真正的 design system（token 分层、type ramp、spacing、elevation、motion、a11y）；Windows 桌面语义最贴；M365 实战；React 实现完整 |
| Carbon（IBM） | 备选，不在本轮 | 规范最像教材，2x Grid / type sets 很强；但 IBM 视觉与组件 API 偏企业，本轮先聚焦一个体系 |
| Ant Design | 不采用 | component-first；CSS-in-JS 与 React 19 需额外兼容；a11y 相对弱；企业后台视觉与本项目不贴 |
| Material Web | 排除 | 官方已进入维护模式，且是 Web Components + Lit，不是 React 组件 |
| MUI（Material） | 不采用 | 若要 Material 应选 MUI，但 Material 视觉与本项目不天然贴合 |
| Mantine / Radix Themes / Primer | 不作为主实验 | 分别偏通用、偏轻规范、偏开发者工具视觉，体系完整度不如 Fluent/Carbon |

## 决策

1. 实验使用 **Fluent UI v9**（`@fluentui/react-components`）与 **Fluent 2** 设计规范。
2. 第一阶段只用 **默认品牌蓝**；品牌色 ramp 放到复盘后再讨论。
3. 图标统一用 **`@fluentui/react-icons`**，不保留 Phosphor。
4. 业务逻辑先不接，用**假数据**；组件只依赖一个可替换的数据适配层。
5. 实验分支完全移除 Tailwind、shadcn/ui、Radix、Phosphor。
6. `main` 不动；实验在独立 worktree / 分支里进行。

## 后果

- 需要重新学习 Griffel 的样式写法、Fluent 的 token 命名与主题定制。
- Fluent 没有 Ant 那种现成 Layout / Grid 组件，三栏外壳仍要自己搭，但要用 token。
- Fluent 默认的 type ramp 比现有界面更大，第一轮先接受它的密度，不靠半像素字号硬压；密度问题记入偏离日志。
- 包体、启动时间、与 iframe 正文的协作方式都要在 M0 / M3 记录。
- 实验产物与 `main` 视觉不同步是预期结果，不是回归。
