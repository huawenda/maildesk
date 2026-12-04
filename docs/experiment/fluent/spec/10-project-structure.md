# 项目结构

实验分支的渲染层目录，保持「按职责分层」，不按页面堆文件。

## 1. 目录

```
src/renderer/src/
  app/                应用外壳：FluentProvider、主题、路由/布局
  layout/             三栏外壳、标题栏、页签栏
  features/
    sidebar/          文件夹树、账户标题
    messages/         邮件列表、行、分组、虚拟滚动
    reader/           阅读器、正文 iframe、附件 chip
    settings/         设置弹窗
    transfer/         移动 / 复制弹窗
  components/         跨功能的通用组件（空态、错误态、加载态）
  data/               假数据与数据适配层
  theme/              Fluent theme、品牌 ramp（第一阶段只用默认）
  layout.ts           三栏 / 标题栏 / 行高等结构常量
  styles/global.css   仅 reset 与行为样式
  main.tsx            入口
```

## 2. 命名

- 组件 PascalCase，一个文件一个导出组件。
- hook 用 `use-*.ts`，纯函数放 `lib/`。
- 样式文件跟随组件，用 `makeStyles` 写在组件文件内；不建平行 `.css`。
- 事件回调 `onXxx`，数据接口 `XxxProps`。

## 3. 边界

- `data/` 是唯一数据入口；组件不直接 import fixture。
- `theme/` 是唯一主题入口；组件不直接创建 theme。
- `layout.ts` 是唯一结构常量入口；组件不写魔法宽度。
- `styles/global.css` 只放 reset、`user-select`、滚动条例外；不放颜色。

## 4. 依赖

允许：

- `react` / `react-dom`
- `@fluentui/react-components`
- `@fluentui/react-icons`
- `@tanstack/react-virtual`（列表虚拟化）
- `electron-vite` / Vite 构建链

不允许：

- Tailwind / PostCSS 插件
- shadcn / Radix / Phosphor
- 任何 CSS-in-JS 第二套方案（styled-components、emotion 等）
- 组件库之外再引一套主题系统

## 5. 测试

- 纯逻辑（分组、格式化、数据适配）用 vitest，和现有 `npm test` 一致。
- UI 第一轮不做自动化截图；以键盘流、对比度、组件规格手工验收为主。
- 每个里程碑结束跑一次 typecheck 与构建，并记录包体。

## 6. 完成定义

一个界面算完成，需要：

1. 组件规格已写；
2. 全部状态可用；
3. 键盘可达；
4. 浅色 / 深色检查；
5. 无 hex / 任意值；
6. 偏离日志已更新；
7. PR 检查清单全部通过。
