/* Animated Niblit desk pet seated at a computer desk during active chat/GGUF/MCP tasks */
export function buildDeskPetState(activeTaskCount, isRunning, activeSubsystem = "niblit-core") {
  const running = Boolean(isRunning) || Number(activeTaskCount || 0) > 0;
  return {
    avatar: "niblit-desk-pet",
    posture: "seated-at-computer-desk",
    working: running,
    monitorActive: running,
    pawAnimation: running ? "niblit-paw-type" : "idle",
    activeTaskCount: Math.max(0, Number(activeTaskCount || 0)),
    activeSubsystem: String(activeSubsystem || "niblit-core"),
  };
}
