// Format marked chart strategy points and intraday session summaries for Market Desk UI
const PROTECTED_POSITION_ID = "622748453";

export function formatChartStrategyOverlay(strategyPayload = {}) {
  const markers = Array.isArray(strategyPayload.chart_markers)
    ? strategyPayload.chart_markers.map((marker, idx) => ({
        id: `${marker.role || "MARKER"}_${idx}`,
        role: marker.role || "INFO",
        price: Number(marker.price),
        label: marker.label || marker.role || "Marker",
      }))
    : [];

  return {
    symbol: strategyPayload.symbol || "ETHUSDm",
    timeframe: strategyPayload.timeframe || "M15",
    signal: strategyPayload.signal || "HOLD",
    rationale: strategyPayload.rationale || "",
    markers,
    backendDefault: "paper",
    dispatched: false,
    protectedPositionExcluded: PROTECTED_POSITION_ID,
  };
}

export function buildIntradayReviewSummary(reviewPayload = {}) {
  const rawActions = Array.isArray(reviewPayload.position_actions) ? reviewPayload.position_actions : [];
  const filteredActions = rawActions.filter(
    (item) => String(item?.ticket || item?.id || "") !== PROTECTED_POSITION_ID && item?.action !== "SKIP_PROTECTED"
  );

  return {
    configuredSymbols: Array.isArray(reviewPayload.configured_symbols)
      ? reviewPayload.configured_symbols
      : ["ETHUSDm", "BTCUSDm"],
    durationMinutes: Number(reviewPayload.duration_minutes) || 180,
    lotSize: Number(reviewPayload.lot_size) || 0.01,
    maxTotalTrades: Number(reviewPayload.max_total_trades) || 3,
    openedTradesCount: Number(reviewPayload.opened_trades_count) || 0,
    maxSimultaneousTrades: Number(reviewPayload.max_simultaneous_trades) || 2,
    earlyCutsTriggered: Number(reviewPayload.early_cuts_triggered) || 0,
    trackedActionsCount: filteredActions.length,
    backendDefault: "paper",
    dispatched: false,
    protectedPositionExcluded: PROTECTED_POSITION_ID,
  };
}
