// Route standalone Tauri console actions while keeping paper mode default and pos 622748453 guarded
export function buildConsoleDispatchPayload({
  consoleTarget = "doctor",
  action = "doctor",
  endpointOrRoot = "D:\\BountyForge\\bountyforge-0.2.0-windows",
  commandPayload = "",
} = {}) {
  const allowedTargets = ["bountyforge", "niblit-mcp", "doctor", "auth-command"];
  const target = allowedTargets.includes(consoleTarget) ? consoleTarget : "doctor";
  return {
    console_target: target,
    action,
    endpoint_or_root: endpointOrRoot,
    command_payload: commandPayload || null,
    default_trading_backend: "paper",
    protected_position_id: "622748453",
  };
}
