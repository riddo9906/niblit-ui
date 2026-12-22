import { Navigate } from 'react-router-dom';

/**
 * The old Market cognition tab read Cloud's MCS view, which could not reach the
 * broker. Market cognition now lives in the one market desk tab, next to the
 * data it reasons about, so this route keeps old links working.
 */
export default function McsPage() {
  return <Navigate to="/market" replace />;
}
