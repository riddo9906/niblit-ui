import { Navigate } from 'react-router-dom';

/**
 * The trading desk is the market desk: one Core-hosted surface for quotes,
 * candles and reviewed paper/demo sessions. This route keeps old links working
 * and never starts a second copy of the desk.
 */
export default function TradingPage() {
  return <Navigate to="/market" replace />;
}
