import { describe, expect, it } from "vitest"
import {
  REPEATABLE_HOTKEYS,
  layerShouldBlock,
  normalizeHotkey,
  shouldIgnoreHotkey
} from "./hotkeys"

const event = (patch: Partial<KeyboardEvent> = {}) =>
  ({
    key: "a",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...patch
  }) as KeyboardEvent

describe("normalizeHotkey", () => {
  it("Ctrl 与 Meta 统一成 ctrl", () => {
    expect(normalizeHotkey(event({ key: "A", ctrlKey: true }))).toBe("ctrl+a")
    expect(normalizeHotkey(event({ key: "A", metaKey: true }))).toBe("ctrl+a")
  })

  it("Shift / Alt 与特殊键", () => {
    expect(normalizeHotkey(event({ key: "Tab", ctrlKey: true, shiftKey: true }))).toBe(
      "ctrl+shift+tab"
    )
    expect(normalizeHotkey(event({ key: "?" }))).toBe("?")
    expect(normalizeHotkey(event({ key: ",", ctrlKey: true }))).toBe("ctrl+,")
  })
})

describe("shouldIgnoreHotkey", () => {
  it("局部已消费 / 输入法组词 / 打开浮层时忽略", () => {
    expect(shouldIgnoreHotkey({ combo: "delete", defaultPrevented: true })).toBe(true)
    expect(shouldIgnoreHotkey({ combo: "delete", composing: true })).toBe(true)
    expect(shouldIgnoreHotkey({ combo: "delete", layerOpen: true })).toBe(true)
  })

  it("长按只放行列表导航", () => {
    expect(REPEATABLE_HOTKEYS.has("j")).toBe(true)
    expect(shouldIgnoreHotkey({ combo: "j", repeat: true })).toBe(false)
    expect(shouldIgnoreHotkey({ combo: "delete", repeat: true })).toBe(true)
    expect(shouldIgnoreHotkey({ combo: "ctrl+w", repeat: true })).toBe(true)
    expect(shouldIgnoreHotkey({ combo: "f", repeat: true })).toBe(true)
  })

  it("普通按键正常放行", () => {
    expect(shouldIgnoreHotkey({ combo: "delete" })).toBe(false)
  })
})

describe("layerShouldBlock", () => {
  it("菜单打开时只放行全局命令", () => {
    const menu = { menu: true, modal: false }
    expect(layerShouldBlock("delete", menu)).toBe(true)
    expect(layerShouldBlock("ctrl+a", menu)).toBe(true)
    expect(layerShouldBlock("ctrl+k", menu)).toBe(false)
    expect(layerShouldBlock("ctrl+r", menu)).toBe(false)
    expect(layerShouldBlock("ctrl+,", menu)).toBe(false)
    expect(layerShouldBlock("delete", { menu: false, modal: false })).toBe(false)
  })

  it("模态层打开时全部拦下，包括全局命令", () => {
    const modal = { menu: true, modal: true }
    expect(layerShouldBlock("delete", modal)).toBe(true)
    expect(layerShouldBlock("ctrl+k", modal)).toBe(true)
    expect(layerShouldBlock("ctrl+r", modal)).toBe(true)
  })
})
