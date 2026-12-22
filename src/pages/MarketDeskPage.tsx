import MarketDeskFrame from '../components/MarketDeskFrame';

/**
 * Market desk tab.
 *
 * One market surface: the Core-hosted trading desk. It carries the broker
 * quotes, the completed candles, the reviewed paper/demo session workflow and
 * Niblit's recorded market cognition. The earlier React panels were a second
 * view of the same engine that could not read the terminal, so they are gone.
 * Nothing they offered is missing here.
 */
export default function MarketDeskPage() {
  return (
    <div className="ops-page market-desk-page">
      <header className="ops-header">
        <div>
          <h1 className="ops-title">Market desk</h1>
          <p className="ops-sub">
            Trading and market cognition in one tab: broker quotes, completed candles, reviewed
            paper and demo sessions, and the desk's own recorded reasoning.
          </p>
        </div>
      </header>
      <MarketDeskFrame />
    </div>
  );
}
