import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);

// Throwaway probe for #71, never merged: shows which controller inputs reach the page.
const probe = document.createElement("pre");
probe.style.cssText = "position:fixed;top:0;right:0;z-index:9999;margin:0;padding:8px;background:#000;color:#0f0;font:18px monospace;pointer-events:none";
document.body.appendChild(probe);
const lines: string[] = [];
const log = (line: string) => {
  lines.unshift(line);
  probe.textContent = lines.slice(0, 12).join("\n");
};
window.history.pushState(null, "", window.location.href);
window.addEventListener("popstate", () => {
  log("popstate");
  window.history.pushState(null, "", window.location.href);
});
window.addEventListener("keydown", (e) => log(`keydown key=${e.key} code=${e.code} keyCode=${e.keyCode}`), true);
let pressed = "";
const poll = () => {
  const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()) : [];
  const now = pads.map((p) => (p ? p.buttons.map((b, i) => (b.pressed ? i : -1)).filter((i) => i >= 0).join(",") : "")).join("|");
  if (now !== pressed) log(`gamepad ${pads.filter(Boolean).length} buttons=${(pressed = now)}`);
  requestAnimationFrame(poll);
};
log(`probe ready, getGamepads=${typeof navigator.getGamepads}`);
poll();
