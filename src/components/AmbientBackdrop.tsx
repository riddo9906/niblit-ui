/**
 * Live ambient backdrop.
 *
 * A single fixed layer behind the interface: soft colour fields plus Niblit's
 * mark pulsing slowly. It is decorative only (`aria-hidden`, `pointer-events:
 * none`) and it never intercepts input. The pulse is disabled by the existing
 * `data-reduced-motion` preference rule, so no separate motion logic is needed.
 *
 * Visibility is driven by `--ambient-strength` (set from the transparency
 * preference): the more transparent the interface, the more of the mark shows.
 */
export default function AmbientBackdrop() {
  return (
    <div className="ambient-backdrop" aria-hidden="true">
      <div className="ambient-backdrop__field ambient-backdrop__field--blue" />
      <div className="ambient-backdrop__field ambient-backdrop__field--violet" />
      <div className="ambient-backdrop__grid" />
      <div className="ambient-backdrop__mark">
        <svg viewBox="0 0 200 200" role="presentation" focusable="false">
          <defs>
            <linearGradient id="niblit-ambient-stroke" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#3b82f6" />
              <stop offset="55%" stopColor="#6366f1" />
              <stop offset="100%" stopColor="#a78bfa" />
            </linearGradient>
            <radialGradient id="niblit-ambient-core" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#dbeafe" />
              <stop offset="100%" stopColor="#3b82f6" />
            </radialGradient>
          </defs>
          <circle className="ambient-ring ambient-ring--outer" cx="100" cy="100" r="92" />
          <circle className="ambient-ring ambient-ring--mid" cx="100" cy="100" r="70" />
          <path className="ambient-mark" d="M62 140V60l76 80V60" />
          <circle className="ambient-core" cx="100" cy="100" r="7" />
        </svg>
      </div>
    </div>
  );
}
