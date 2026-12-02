// Market Desk connection & control state preserving paper default and position 622748453 guard
import { buildIntradayReviewSummary, formatChartStrategyOverlay } from "./chartStrategyMarkers.js";

export function buildMarketDeskState({
  connected = false,
  backendMode = "paper",
  selectedAccountLabel = "Paper / Governed Projection",
  approvalTokenPresent = false,
  durationMinutes = 180,
  lotSize = 0.01,
  maxTotalTrades = 3,
  maxSimultaneousTrades = 2,
  maxActiveSymbols = 2,
  activeSymbols = ["ETHUSDm", "BTCUSDm"],
  earlyCutThresholdUsd = -0.35,
  chartMarkers = [],
  strategyOverlay = null,
  intradayReview = null,
} = {}) {
  const normalizedMode = ["paper", "demo", "live"].includes(backendMode) ? backendMode : "paper";
  const canSubmitOrder = normalizedMode !== "paper" && Boolean(connected) && Boolean(approvalTokenPresent);
  const symbolLimit = Math.max(1, Number(maxActiveSymbols) || 2);
  const symbolsList = Array.isArray(activeSymbols) ? activeSymbols.slice(0, symbolLimit) : ["ETHUSDm", "BTCUSDm"];
  const formattedOverlay = strategyOverlay
    ? formatChartStrategyOverlay(strategyOverlay)
    : formatChartStrategyOverlay({
        symbol: symbolsList[0] || "ETHUSDm",
        timeframe: "M15",
        signal: "HOLD",
        chart_markers: chartMarkers,
      });
  return {
    connected: Boolean(connected),
    backendMode: normalizedMode,
    selectedAccountLabel: String(selectedAccountLabel),
    canSubmitOrder,
    requiresCoreApproval: normalizedMode !== "paper",
    protectedPositionExcluded: "622748453",
    dispatched: false,
    sessionConfig: {
      durationMinutes: Math.max(1, Number(durationMinutes) || 180),
      lotSize: Math.max(0.01, Number(lotSize) || 0.01),
      maxTotalTrades: Math.max(1, Number(maxTotalTrades) || 3),
      maxSimultaneousTrades: Math.max(1, Number(maxSimultaneousTrades) || 2),
      maxActiveSymbols: symbolLimit,
      activeSymbols: symbolsList,
      earlyCutThresholdUsd: Math.min(0, Number(earlyCutThresholdUsd) || -0.35),
    },
    chartMarkers: formattedOverlay.markers,
    strategyOverlay: formattedOverlay,
    intradayReview: buildIntradayReviewSummary(
      intradayReview || {
        configured_symbols: symbolsList,
        duration_minutes: durationMinutes,
        lot_size: lotSize,
        max_total_trades: maxTotalTrades,
        max_simultaneous_trades: maxSimultaneousTrades,
      }
    ),
  };
}
