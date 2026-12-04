# PR 检查清单

实验分支每个 PR / 每次提交前逐项确认。

## 约束

- [ ] 没有引入 Tailwind、shadcn、Radix、Phosphor
- [ ] 没有 hex / rgb / hsl 字面量
- [ ] 没有任意字号 / 行高 / 间距 / 圆角
- [ ] 布局常量只出现在 `layout.ts`，并已在布局文档登记
- [ ] Fluent 组件内部样式覆写数：0（或已记录偏离）
- [ ] 新 token：0（或已说明为什么 Fluent 不够）

## 视觉

- [ ] hover / pressed / focus-visible / selected / disabled 都已检查
- [ ] 选中与 hover 不连成一块
- [ ] 画布与列表没有多余阴影
- [ ] 浅色 / 深色都检查

## 行为

- [ ] 键盘可完成相关流程
- [ ] Dialog 焦点陷阱、Esc、关闭后焦点回归
- [ ] 输入框内不触发单键快捷键
- [ ] 加载 / 空 / 错误状态有反馈

## 文档

- [ ] 组件规格已写
- [ ] 偏离日志已更新
- [ ] README 的里程碑状态已更新

## 构建

- [ ] `npm run typecheck`
- [ ] 实验分支的构建命令通过
- [ ] 包体变化有记录（M0 起）
