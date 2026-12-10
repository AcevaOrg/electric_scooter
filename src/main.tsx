import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";

// On this computer only (no cloud) the data exists nowhere else: ask the browser / desktop app never
// to clear it by itself, e.g. when the disk is nearly full.
if (!import.meta.env.VITE_SUPABASE_URL) {
  void navigator.storage?.persist?.().catch(() => undefined);
}

createRoot(document.getElementById("root")!).render(<App />);
