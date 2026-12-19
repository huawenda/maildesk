// Vite 构建期环境常量：main / preload / renderer 三侧都会替换 import.meta.env.DEV，
// 用它做编译期门控，生产构建可把整段 dev-only 代码摇掉。
interface ImportMetaEnv {
  readonly DEV: boolean
  readonly PROD: boolean
  readonly MODE: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
