import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import "./i18n";
import { installGlobalErrorHandlers } from "./lib/telemetry";
import { applyUiStyle } from "./lib/ux/uiStyle";

installGlobalErrorHandlers();
// До первой отрисовки, чтобы страница не мигнула прежним видом.
applyUiStyle(window.location.pathname);

createRoot(document.getElementById("root")!).render(<App />);
