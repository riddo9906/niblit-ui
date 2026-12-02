// Standalone Tauri console view state and typed invoke/event bridge helpers
import { buildConsoleDispatchPayload } from "./tauriConsoleRouter.js";

const TAURI_CONSOLE_ID_MAP = {
  bountyforge: "bountyforge",
  "niblit-mcp": "governed-mcp",
  "governed-mcp": "governed-mcp",
  doctor: "doctor",
  "auth-command": "auth-command",
};

export const STANDALONE_CONSOLES = [
  { id: "bountyforge", title: "BountyForge Console", route: "#/console/bountyforge" },
  { id: "niblit-mcp", title: "Niblit Governed MCP Console", route: "#/console/governed-mcp" },
  { id: "doctor", title: "Niblit Doctor Console", route: "#/console/doctor" },
  { id: "auth-command", title: "Auth, Reconnection & Command", route: "#/console/auth-command" },
];

export function resolveTauriConsoleId(target = "doctor") {
  return TAURI_CONSOLE_ID_MAP[target] || "doctor";
}

export function createConsoleViewState(target = "doctor", sessionReady = false, authConfigured = false) {
  const normalizedTarget = target === "governed-mcp" ? "niblit-mcp" : target;
  const dispatch = buildConsoleDispatchPayload({
    consoleTarget: normalizedTarget,
    action: normalizedTarget === "doctor" ? "doctor" : "inspect",
  });
  return {
    target: dispatch.console_target,
    tauriConsoleId: resolveTauriConsoleId(dispatch.console_target),
    backendMode: "paper",
    excludedPositionId: "622748453",
    sessionReady: Boolean(sessionReady),
    authConfigured: Boolean(authConfigured),
    operatorConsoleUrl: "http://127.0.0.1:8799/",
    hybridTheme: "ubuntu-ios-oneui-vscode",
    dispatch,
  };
}

export async function invokeTauriConsole(invokeFn, target = "doctor") {
  if (typeof invokeFn !== "function") {
    throw new Error("Tauri invoke function is unavailable in this environment");
  }
  const consoleId = resolveTauriConsoleId(target);
  return invokeFn("open_standalone_console", { consoleId });
}

export async function probeLoopbackServices(invokeFn) {
  if (typeof invokeFn !== "function") {
    throw new Error("Tauri invoke function is unavailable in this environment");
  }
  return invokeFn("probe_niblit_services");
}

export async function runReadOnlyBountyForgeDoctor(invokeFn) {
  if (typeof invokeFn !== "function") {
    throw new Error("Tauri invoke function is unavailable in this environment");
  }
  return invokeFn("run_bountyforge_doctor");
}
