import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PLAYER_RADIUS_M,
  TERMINAL_REACH_M,
  buildSpatialPlan,
  isWalkable,
  resolveMove,
  verifyFootprints,
} from '../spatial/floorPlanGeometry';
import { measureFloorPlan } from '../spatial/measureFloorPlan';
import { CORE_COMMANDS, resolveCoreRoute, runCoreCommand, type TerminalRun } from '../spatial/coreTerminal';
import type { FloorPlanDescriptor, Footprint, SpatialPlan } from '../spatial/types';
import './spatial.css';

const MOVE_SPEED_M_PER_S = 3.6;

declare global {
  interface Window {
    __NIBLIT_SPATIAL__?: {
      descriptor: FloorPlanDescriptor;
      plan: SpatialPlan;
      parity: { ok: boolean; issues: string[] };
      remeasure: () => FloorPlanDescriptor;
    };
  }
}

const ROLE_CLASS: Record<Footprint['role'], string> = {
  shell: 'spatial-footprint--shell',
  chrome: 'spatial-footprint--chrome',
  rail: 'spatial-footprint--rail',
  tab: 'spatial-footprint--tab',
  panel: 'spatial-footprint--panel',
  content: 'spatial-footprint--content',
};

function fmt(value: number): string {
  return value.toFixed(2);
}

export default function SpatialPage() {
  const [descriptor, setDescriptor] = useState<FloorPlanDescriptor | null>(null);
  const [plan, setPlan] = useState<SpatialPlan | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [commandIndex, setCommandIndex] = useState(0);
  const [lastRun, setLastRun] = useState<TerminalRun | null>(null);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const planRef = useRef<SpatialPlan | null>(null);
  const posRef = useRef<{ x: number; y: number } | null>(null);
  const keys = useRef<Set<string>>(new Set());

  const capture = useCallback(() => {
    const next = measureFloorPlan(document);
    setDescriptor(next);
    return next;
  }, []);

  useEffect(() => {
    capture();
  }, [capture]);

  useEffect(() => {
    if (!descriptor) return;
    const next = buildSpatialPlan(descriptor);
    planRef.current = next;
    posRef.current = next.spawn;
    setPlan(next);
    setPos(next.spawn);
    setNotice(null);
  }, [descriptor]);

  // Re-measure when the window changes: the geometry must follow the real shell.
  useEffect(() => {
    let timer: number | null = null;
    const onResize = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => capture(), 200);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [capture]);

  useEffect(() => {
    let frame = 0;
    let last = performance.now();
    const tick = (time: number) => {
      const dt = Math.min((time - last) / 1000, 0.05);
      last = time;
      const currentPlan = planRef.current;
      const current = posRef.current;
      if (currentPlan && current) {
        let dx = 0;
        let dy = 0;
        if (keys.current.has('arrowleft') || keys.current.has('a')) dx -= 1;
        if (keys.current.has('arrowright') || keys.current.has('d')) dx += 1;
        if (keys.current.has('arrowup') || keys.current.has('w')) dy -= 1;
        if (keys.current.has('arrowdown') || keys.current.has('s')) dy += 1;
        if (dx !== 0 || dy !== 0) {
          const length = Math.hypot(dx, dy);
          const stepX = (dx / length) * MOVE_SPEED_M_PER_S * dt;
          const stepY = (dy / length) * MOVE_SPEED_M_PER_S * dt;
          const moved = resolveMove(currentPlan, current, stepX, stepY);
          if (moved.x !== current.x || moved.y !== current.y) {
            posRef.current = moved;
            setPos(moved);
          }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const inReach = Boolean(
    plan && pos && Math.hypot(pos.x - plan.terminal.x, pos.y - plan.terminal.y) <= TERMINAL_REACH_M,
  );

  const runTerminal = useCallback(async () => {
    const currentPlan = planRef.current;
    const current = posRef.current;
    if (!currentPlan || !current || running) return;
    if (Math.hypot(current.x - currentPlan.terminal.x, current.y - currentPlan.terminal.y) > TERMINAL_REACH_M) {
      setNotice('The terminal is out of reach. Walk to it first.');
      return;
    }
    setNotice(null);
    setRunning(true);
    try {
      const run = await runCoreCommand(CORE_COMMANDS[commandIndex]);
      setLastRun(run);
    } finally {
      setRunning(false);
    }
  }, [commandIndex, running]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const key = event.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'].includes(key)) {
        event.preventDefault();
        keys.current.add(key);
      }
      if (key === 'e' || key === 'enter') {
        event.preventDefault();
        void runTerminal();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => keys.current.delete(event.key.toLowerCase());
    const onBlur = () => keys.current.clear();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [runTerminal]);

  const parity = useMemo(
    () => (descriptor && plan ? verifyFootprints(descriptor, plan.footprints) : null),
    [descriptor, plan],
  );

  useEffect(() => {
    if (!descriptor || !plan || !parity) return;
    window.__NIBLIT_SPATIAL__ = {
      descriptor,
      plan,
      parity: { ok: parity.ok, issues: parity.issues },
      remeasure: capture,
    };
  }, [descriptor, plan, parity, capture]);

  const downloadDescriptor = () => {
    if (!descriptor) return;
    const blob = new Blob([JSON.stringify(descriptor, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `niblit-floorplan-${descriptor.captured_at.replace(/[:.]/g, '-')}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!descriptor || !plan) {
    return (
      <section className="spatial-page spatial-page--loading">
        <p>Measuring the live shell…</p>
      </section>
    );
  }

  const { bounds } = plan;
  const activeCommand = CORE_COMMANDS[commandIndex];
  const measured = descriptor.regions.filter((region) => region.rect !== null);

  return (
    <section className="spatial-page">
      <div className="spatial-main">
        <header className="spatial-head">
          <div>
            <h1 className="spatial-title">Spatial floor plan · Phase 0</h1>
            <p className="spatial-sub">
              Generated from a live measurement at {descriptor.captured_at} · viewport{' '}
              {descriptor.viewport.width}×{descriptor.viewport.height} ·{' '}
              {descriptor.pixels_per_metre} px per metre · {plan.rooms.length} rooms · {plan.doors.length} doors
            </p>
          </div>
          <div className="spatial-actions">
            <button type="button" className="spatial-btn" onClick={() => capture()}>
              Re-measure
            </button>
            <button type="button" className="spatial-btn" onClick={downloadDescriptor}>
              Download descriptor
            </button>
          </div>
        </header>

        <div className="spatial-stage">
          <svg
            className="spatial-svg"
            viewBox={`0 0 ${bounds.width.toFixed(2)} ${bounds.height.toFixed(2)}`}
            preserveAspectRatio="xMidYMid meet"
            style={{ aspectRatio: `${bounds.width.toFixed(2)} / ${bounds.height.toFixed(2)}` }}
            role="img"
            aria-label="Flat floor plan measured from the live Niblit shell"
          >
            <defs>
              <pattern id="spatial-grid" width="1" height="1" patternUnits="userSpaceOnUse">
                <path d="M 1 0 L 0 0 0 1" fill="none" className="spatial-grid-line" vectorEffect="non-scaling-stroke" />
              </pattern>
            </defs>
            <rect x={0} y={0} width={bounds.width} height={bounds.height} fill="url(#spatial-grid)" />

            {plan.footprints.map((footprint) => (
              <g key={footprint.region_id}>
                <rect
                  className={`spatial-footprint ${ROLE_CLASS[footprint.role]}`}
                  x={footprint.metres.x}
                  y={footprint.metres.y}
                  width={footprint.metres.w}
                  height={footprint.metres.h}
                  vectorEffect="non-scaling-stroke"
                  data-region={footprint.region_id}
                />
                {footprint.role !== 'shell' && (
                  <text
                    className="spatial-label"
                    x={footprint.metres.x + 0.3}
                    y={footprint.metres.y + 0.7}
                  >
                    {footprint.label}
                  </text>
                )}
              </g>
            ))}

            {plan.doors.map((door) => (
              <rect
                key={door.id}
                className="spatial-door"
                x={door.metres.x}
                y={door.metres.y}
                width={door.metres.w}
                height={door.metres.h}
                vectorEffect="non-scaling-stroke"
                data-door={door.id}
              />
            ))}

            <g className="spatial-terminal" transform={`translate(${plan.terminal.x} ${plan.terminal.y})`}>
              <rect x={-0.5} y={-0.35} width={1} height={0.7} rx={0.12} vectorEffect="non-scaling-stroke" />
              <text x={0} y={-0.55} textAnchor="middle" className="spatial-label spatial-label--strong">
                CORE 8801
              </text>
            </g>

            {pos && (
              <g className="spatial-player" transform={`translate(${pos.x} ${pos.y})`}>
                <circle r={PLAYER_RADIUS_M} vectorEffect="non-scaling-stroke" data-player="self" />
                <circle r={PLAYER_RADIUS_M * 0.35} className="spatial-player__core" />
              </g>
            )}
          </svg>
        </div>

        <div className="spatial-hint">
          {inReach ? (
            <span className="spatial-hint--ready">
              At the terminal. Press E or Enter to run “{activeCommand.label}”.
            </span>
          ) : (
            <span>Move with WASD or the arrow keys. Walk to the CORE 8801 terminal to use it.</span>
          )}
        </div>

        <div className="spatial-table-wrap">
          <table className="spatial-table">
            <caption>Measured regions, in page pixels and in plan metres</caption>
            <thead>
              <tr>
                <th scope="col">Region</th>
                <th scope="col">Role</th>
                <th scope="col">x</th>
                <th scope="col">y</th>
                <th scope="col">w</th>
                <th scope="col">h</th>
                <th scope="col">Metres</th>
              </tr>
            </thead>
            <tbody>
              {measured.map((region) => {
                const footprint = plan.footprints.find((item) => item.region_id === region.id);
                const rect = region.rect;
                if (!rect) return null;
                return (
                  <tr key={region.id}>
                    <th scope="row">{region.label}</th>
                    <td>{region.role}</td>
                    <td>{rect.x}</td>
                    <td>{rect.y}</td>
                    <td>{rect.w}</td>
                    <td>{rect.h}</td>
                    <td>
                      {footprint
                        ? `${fmt(footprint.metres.x)}, ${fmt(footprint.metres.y)} · ${fmt(footprint.metres.w)}×${fmt(footprint.metres.h)}`
                        : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <aside className="spatial-side">
        <div className={`spatial-parity ${parity?.ok ? 'spatial-parity--ok' : 'spatial-parity--bad'}`}>
          <strong>{parity?.ok ? 'Parity: PASS' : 'Parity: FAIL'}</strong>
          <span>
            {plan.footprints.length} footprints compared with {measured.length} measured rects
          </span>
          {parity && !parity.ok && (
            <ul>
              {parity.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="spatial-console">
          <div className="spatial-console__head">
            <span>Terminal · {plan.terminal.room_id}</span>
            <span className={inReach ? 'spatial-console__status' : 'spatial-console__status spatial-console__status--idle'}>
              {inReach ? 'in reach' : 'out of reach'}
            </span>
          </div>

          <div className="spatial-console__commands">
            {CORE_COMMANDS.map((command, index) => (
              <button
                key={command.id}
                type="button"
                className={index === commandIndex ? 'spatial-cmd spatial-cmd--active' : 'spatial-cmd'}
                aria-pressed={index === commandIndex}
                onClick={() => setCommandIndex(index)}
                disabled={running}
              >
                {command.method} {command.path}
              </button>
            ))}
          </div>

          <p className="spatial-console__route">
            GET {resolveCoreRoute(activeCommand.path).url} · read-only ·{' '}
            {resolveCoreRoute(activeCommand.path).via === 'dev-proxy' ? 'dev proxy' : 'direct to Core'}
          </p>

          <button
            type="button"
            className="spatial-btn spatial-btn--primary"
            onClick={() => void runTerminal()}
            disabled={!inReach || running}
            title={inReach ? 'Run this read-only Core call' : 'Walk to the terminal first'}
          >
            {running ? 'Running…' : `Run at terminal (E)`}
          </button>

          {notice && <p className="spatial-console__notice">{notice}</p>}

          {lastRun ? (
            <div className="spatial-console__output">
              <div className="spatial-console__line">
                <span className="spatial-console__key">command</span>
                <span>{lastRun.command.method} {lastRun.url}</span>
              </div>
              <div className="spatial-console__line">
                <span className="spatial-console__key">route</span>
                <span>
                  {lastRun.via === 'dev-proxy' ? 'dev proxy (same origin)' : 'direct to Core'} · {lastRun.reason}
                </span>
              </div>
              <div className="spatial-console__line">
                <span className="spatial-console__key">started</span>
                <span>{lastRun.started_at}</span>
              </div>
              <div className="spatial-console__line">
                <span className="spatial-console__key">result</span>
                <span className={lastRun.ok ? 'spatial-console__ok' : 'spatial-console__bad'}>
                  {lastRun.error ? 'request failed' : `HTTP ${lastRun.status}`} · {lastRun.duration_ms} ms
                </span>
              </div>
              <pre className="spatial-console__body">
                {lastRun.error ?? (lastRun.body || '(empty response body)')}
              </pre>
            </div>
          ) : (
            <p className="spatial-console__empty">
              No command has run yet. The terminal shows only what Core returns.
            </p>
          )}
        </div>

        <div className="spatial-meta">
          <div className="spatial-console__line">
            <span className="spatial-console__key">schema</span>
            <span>{descriptor.schema}</span>
          </div>
          <div className="spatial-console__line">
            <span className="spatial-console__key">origin</span>
            <span>
              {descriptor.origin.x}, {descriptor.origin.y} (shell top-left, page px)
            </span>
          </div>
          <div className="spatial-console__line">
            <span className="spatial-console__key">player</span>
            <span>
              {pos ? `${fmt(pos.x)}, ${fmt(pos.y)} m` : '—'} · radius {PLAYER_RADIUS_M} m
            </span>
          </div>
          <div className="spatial-console__line">
            <span className="spatial-console__key">doors</span>
            <span>{plan.doors.map((door) => door.id).join(', ') || 'none'}</span>
          </div>
          <div className="spatial-console__line">
            <span className="spatial-console__key">walkable</span>
            <span>{isWalkable(plan, plan.spawn.x, plan.spawn.y) ? 'spawn stands on floor' : 'spawn is blocked'}</span>
          </div>
        </div>
      </aside>
    </section>
  );
}
