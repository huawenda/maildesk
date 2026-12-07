import { resolve } from "node:path"
import { defineConfig, externalizeDepsPlugin } from "electron-vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { "@shared": resolve("src/shared") }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { "@shared": resolve("src/shared") }
    }
  },
  renderer: {
    base: "./",
    resolve: {
      alias: {
        "@": resolve("src/renderer/src"),
        "@shared": resolve("src/shared"),
        "@fixtures": resolve("fixtures")
      }
    },
    plugins: [react(), tailwindcss()],
    build: {
      // 产物默认不压缩（注释与换行都还在），安装包体积和首屏解析都吃亏；渲染进程直接开启压缩
      minify: true,
      rollupOptions: {
        output: {
          // 把不常变的依赖拆成独立 chunk：业务代码改动时这几块的 hash 不变，
          // 首屏也能与低频弹窗的 chunk 并行解析（2026-12-07）。
          // Vite 8（Rolldown）只接受函数形式，对象形式会报 ManualChunksFunction。
          manualChunks(id: string) {
            if (!id.includes("node_modules")) return
            if (id.includes("node_modules/react") || id.includes("node_modules/scheduler")) return "react"
            if (id.includes("@base-ui")) return "baseui"
            if (id.includes("@tanstack/react-virtual")) return "virtual"
          }
        }
      }
    }
  }
})
