import { resolve } from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// Tauri 迁移期的独立渲染进程 dev server（见 docs/tauri/README.md §4.2）。
// 只给 `tauri dev` 用：与 Electron 的 `npm run dev` 互斥，避免两个后端共用同一 dev server /
// 同一数据库；生产构建仍由 electron-vite 输出到 out/renderer。
export default defineConfig({
  root: resolve("src/renderer"),
  base: "./",
  resolve: {
    alias: {
      "@": resolve("src/renderer/src"),
      "@shared": resolve("src/shared"),
      "@fixtures": resolve("fixtures")
    }
  },
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true
  }
})
