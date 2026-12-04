import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { FluentApp } from "./app/FluentApp"
import "./styles/fluent.css"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <FluentApp />
  </StrictMode>
)
