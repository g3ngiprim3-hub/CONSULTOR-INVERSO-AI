import React from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App";

registerSW({
  immediate: true,
  onRegisteredSW(swUrl) {
    console.info("PWA Service Worker registered:", swUrl);
  },
  onRegisterError(error) {
    console.warn("PWA Service Worker registration error:", error);
  },
});

const rootElement = document.getElementById("root");
if (rootElement) {
  const root = createRoot(rootElement);
  root.render(<App />);
}
