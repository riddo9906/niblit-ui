import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { useLiveDesktop } from '../state/liveDesktopStore';

type FeedbackTone = 'ok' | 'refused';
type TouchFeedback = { xPct: number; yPct: number; label: string; id: number; tone: FeedbackTone };

export default function LiveDesktopPanel() {
  const { pathname } = useLocation();
  const {
    live,
    keepInFront,
    setKeepInFront,
    stayOnFeed,
    setStayOnFeed,
    borderOverlay,
    setBorderOverlay,
    directKeys,
    setDirectKeys,
    overlayMode,
    setOverlayMode,
    overlayState,
    showPanel,
    monitors,
    monitor,
    setMonitor,
    fps,
    setFps,
    action,
    setAction,
    textInput,
    setTextInput,
    status,
    streamUrl,
    controlRefusal,
    streamFailure,
    toggleLive,
    refreshStream,
    retryStream,
    noteStreamLoaded,
    reportStreamRefusal,
    syncOverlayState,
    setRemoteOverlay,
    channelTransport,
    channelConnected,
    viewportTransform,
    setViewportZoom,
    resetViewportTransform,
    toggleViewportCollapsed,
    sendControl,
    mapClientToScreen,
  } = useLiveDesktop();

  const [feedback, setFeedback] = useState<TouchFeedback | null>(null);
  const [pipPos, setPipPos] = useState({ right: 20, bottom: 52 });
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pointerStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startScreenX: number;
    startScreenY: number;
    moved: boolean;
    longPressed: boolean;
    holdTimer: number | null;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const lastWheelRef = useRef(0);
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchScrollLastYRef = useRef<number | null>(null);
  const dragWindowRef = useRef<{ startX: number; startY: number; startRight: number; startBottom: number } | null>(null);

  const isDesktopRoute = pathname === '/desktop' || pathname === '/live';
  const effectiveMode = !isDesktopRoute && live ? (overlayMode === 'fullscreen' ? 'fullscreen' : 'pip') : overlayMode;
  const keepAnchored = overlayState?.keep_live_viewport_anchored !== false;
  const overlayActive =
    borderOverlay && Boolean(overlayState?.active && live);
  // The app owns the thickness. If it sent none, show none.
  const overlayThickness =
    typeof overlayState?.thickness_px === 'number' && overlayState.thickness_px > 0
      ? overlayState.thickness_px
      : null;
  const overlayColor =
    typeof overlayState?.color_hex === 'string' && overlayState.color_hex.trim()
      ? overlayState.color_hex.trim()
      : 'rgba(34, 211, 238, 0.88)';
  const targetLabel = overlayState?.resolved_target_type || overlayState?.target_type || 'stage';
  const boundsLabel = overlayState?.resolved_bounds
    ? `${overlayState.resolved_bounds.w}x${overlayState.resolved_bounds.h}@(${overlayState.resolved_bounds.x},${overlayState.resolved_bounds.y})`
    : `M${overlayState?.monitor ?? monitor}`;
  const zoomPercent = Math.round(viewportTransform.zoom * 100);
  const stageScale = viewportTransform.zoom > 1 ? viewportTransform.zoom : 1;
  const stageTranslateXPct = viewportTransform.zoom > 1 ? viewportTransform.panX * 100 * stageScale : 0;
  const stageTranslateYPct = viewportTransform.zoom > 1 ? viewportTransform.panY * 100 * stageScale : 0;

  useEffect(() => {
    function onWindowPointerMove(e: globalThis.PointerEvent) {
      const drag = dragWindowRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      setPipPos({
        right: Math.max(12, Math.min(window.innerWidth - 280, drag.startRight - dx)),
        bottom: Math.max(36, Math.min(window.innerHeight - 190, drag.startBottom - dy)),
      });
    }
    function onWindowPointerUp() {
      dragWindowRef.current = null;
    }
    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
    };
  }, []);

  function showFeedback(
    clientX: number,
    clientY: number,
    label: string,
    tone: FeedbackTone = 'ok',
  ) {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xPct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
    const id = Date.now();
    setFeedback({ xPct, yPct, label, id, tone });
    window.setTimeout(() => {
      setFeedback((cur) => (cur?.id === id ? null : cur));
    }, tone === 'refused' ? 1800 : 550);
  }

  /** Mark a control after the desktop app answers, never before.
   *  A refusal draws a red mark with its code. The blue "sent" mark would be a
   *  guess about delivery, so it is only drawn for an accepted action. */
  function sendWithFeedback(
    clientX: number,
    clientY: number,
    act: string,
    params: Record<string, unknown>,
    label: string,
  ) {
    if (!live) return;
    void sendControl(act, params, stageRef.current).then((outcome) => {
      if (outcome.accepted) {
        showFeedback(clientX, clientY, label, 'ok');
      } else {
        showFeedback(clientX, clientY, `Refused: ${outcome.code ?? 'refused'}`, 'refused');
      }
    });
  }

  function clearHoldTimer() {
    const cur = pointerStateRef.current;
    if (cur?.holdTimer !== null && cur?.holdTimer !== undefined) {
      window.clearTimeout(cur.holdTimer);
      cur.holdTimer = null;
    }
  }

  function handlePointerDown(e: PointerEvent<HTMLImageElement>) {
    e.preventDefault();
    stageRef.current?.focus({ preventScroll: true });
    activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activeTouchesRef.current.size >= 2) {
      clearHoldTimer();
      pointerStateRef.current = null;
      const pts = Array.from(activeTouchesRef.current.values());
      pinchScrollLastYRef.current = (pts[0].y + pts[1].y) / 2;
      return;
    }

    const pt = mapClientToScreen(e.clientX, e.clientY, imgRef.current);
    if (!pt) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic environments without pointer capture.
    }

    const state = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScreenX: pt.x,
      startScreenY: pt.y,
      moved: false,
      longPressed: false,
      holdTimer: null as number | null,
    };

    if (action === 'touch.auto' && e.pointerType !== 'mouse') {
      state.holdTimer = window.setTimeout(() => {
        if (pointerStateRef.current?.pointerId === e.pointerId && !pointerStateRef.current.moved) {
          pointerStateRef.current.longPressed = true;
          sendWithFeedback(e.clientX, e.clientY, 'input.right_click', { x: pt.x, y: pt.y }, 'Right Click');
        }
      }, 520);
    }

    pointerStateRef.current = state;
  }

  function handlePointerMove(e: PointerEvent<HTMLImageElement>) {
    if (activeTouchesRef.current.has(e.pointerId)) {
      activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activeTouchesRef.current.size >= 2 && pinchScrollLastYRef.current !== null) {
      const pts = Array.from(activeTouchesRef.current.values());
      const avgY = (pts[0].y + pts[1].y) / 2;
      const dy = avgY - pinchScrollLastYRef.current;
      if (Math.abs(dy) >= 24) {
        const now = Date.now();
        if (now - lastWheelRef.current >= 110) {
          lastWheelRef.current = now;
          const pt = mapClientToScreen(e.clientX, e.clientY, imgRef.current);
          const amount = dy > 0 ? 3 : -3;
          pinchScrollLastYRef.current = avgY;
          if (pt) {
            sendWithFeedback(e.clientX, e.clientY, 'input.scroll',
              { amount, x: pt.x, y: pt.y }, amount > 0 ? 'Scroll ↑' : 'Scroll ↓');
          }
        }
      }
      return;
    }

    const cur = pointerStateRef.current;
    if (!cur || cur.pointerId !== e.pointerId) return;
    const dist = Math.hypot(e.clientX - cur.startClientX, e.clientY - cur.startClientY);
    if (dist >= 12) {
      cur.moved = true;
      clearHoldTimer();
    }
  }

  function handlePointerUp(e: PointerEvent<HTMLImageElement>) {
    activeTouchesRef.current.delete(e.pointerId);
    if (activeTouchesRef.current.size < 2) {
      pinchScrollLastYRef.current = null;
    }

    const cur = pointerStateRef.current;
    if (!cur || cur.pointerId !== e.pointerId) return;
    clearHoldTimer();
    pointerStateRef.current = null;

    if (cur.longPressed) return;
    const endPt = mapClientToScreen(e.clientX, e.clientY, imgRef.current);
    if (!endPt) return;

    if (cur.moved) {
      if (action === 'touch.scroll') {
        const dy = e.clientY - cur.startClientY;
        const amount = Math.max(-10, Math.min(10, Math.round(dy / 25))) || (dy >= 0 ? 2 : -2);
        sendWithFeedback(e.clientX, e.clientY, 'input.scroll',
          { amount, x: cur.startScreenX, y: cur.startScreenY },
          amount > 0 ? 'Scroll ↑' : 'Scroll ↓');
        return;
      }
      if (action === 'input.move') {
        sendWithFeedback(e.clientX, e.clientY, 'input.move',
          { x: endPt.x, y: endPt.y }, 'Move');
        return;
      }
      sendWithFeedback(e.clientX, e.clientY, 'input.drag', {
        from_x: cur.startScreenX,
        from_y: cur.startScreenY,
        to_x: endPt.x,
        to_y: endPt.y,
        button: 'left',
      }, 'Drag');
      return;
    }

    if (e.button === 2) {
      sendWithFeedback(e.clientX, e.clientY, 'input.right_click',
        { x: endPt.x, y: endPt.y }, 'Right Click');
      return;
    }

    if (action === 'touch.auto') {
      const now = Date.now();
      const prev = lastTapRef.current;
      if (prev && now - prev.time < 320 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 28) {
        lastTapRef.current = null;
        sendWithFeedback(e.clientX, e.clientY, 'input.double_click',
          { x: endPt.x, y: endPt.y }, 'Double Tap');
        return;
      }
      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      sendWithFeedback(e.clientX, e.clientY, 'input.click',
        { x: endPt.x, y: endPt.y }, 'Tap');
      return;
    }

    const resolvedAction = action === 'touch.scroll' ? 'input.click' : action;
    sendWithFeedback(e.clientX, e.clientY, resolvedAction,
      { x: endPt.x, y: endPt.y }, resolvedAction.replace('input.', ''));
  }

  function handlePointerCancel(e: PointerEvent<HTMLImageElement>) {
    activeTouchesRef.current.delete(e.pointerId);
    if (activeTouchesRef.current.size < 2) {
      pinchScrollLastYRef.current = null;
    }
    if (pointerStateRef.current?.pointerId === e.pointerId) {
      clearHoldTimer();
      pointerStateRef.current = null;
    }
  }

  function handleWheel(e: WheelEvent<HTMLImageElement>) {
    if (!live) return;
    e.preventDefault();
    if (e.altKey || e.ctrlKey) {
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      const stageRect = stageRef.current?.getBoundingClientRect() ?? null;
      setViewportZoom(viewportTransform.zoom + delta, e.clientX, e.clientY, stageRect);
      showFeedback(e.clientX, e.clientY, `Zoom ${Math.round((viewportTransform.zoom + delta) * 100)}%`);
      return;
    }
    const now = Date.now();
    if (now - lastWheelRef.current < 110) return;
    lastWheelRef.current = now;
    const pt = mapClientToScreen(e.clientX, e.clientY, imgRef.current);
    const amount = e.deltaY < 0 ? 3 : -3;
    if (pt) {
      void sendControl('input.scroll', { amount, x: pt.x, y: pt.y }, stageRef.current).then((outcome) => {
        if (!outcome.accepted) {
          showFeedback(e.clientX, e.clientY, `Refused: ${outcome.code ?? 'refused'}`, 'refused');
        }
      });
    }
  }

  function handleStageKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!live || !directKeys) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const specialMap: Record<string, string> = {
      Enter: 'enter',
      Tab: 'tab',
      Escape: 'esc',
      Backspace: 'backspace',
      Delete: 'delete',
      Insert: 'insert',
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      Home: 'home',
      End: 'end',
      PageUp: 'pageup',
      PageDown: 'pagedown',
      ' ': 'space',
      CapsLock: 'capslock',
      PrintScreen: 'printscreen',
      ContextMenu: 'apps',
    };
    const punctuationMap: Record<string, string> = {
      ';': 'semicolon', '=': 'equals', ',': 'comma', '-': 'minus', '.': 'period',
      '/': 'slash', '`': 'backtick', '[': 'lbracket', '\\': 'backslash',
      ']': 'rbracket', "'": 'quote',
    };
    const special = specialMap[e.key] || (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key) ? e.key.toLowerCase() : undefined);
    const modifiers: string[] = [];
    if (e.ctrlKey) modifiers.push('ctrl');
    if (e.altKey) modifiers.push('alt');
    if (e.shiftKey) modifiers.push('shift');
    if (e.metaKey) modifiers.push('win');

    // Key combinations go through input.hotkey so the desktop app holds the
    // modifiers. Single keys and typed text stay on input.key / input.type.
    if (modifiers.length > 0) {
      let base: string | undefined = special;
      if (!base && e.key.length === 1) {
        const lower = e.key.toLowerCase();
        if (/^[a-z0-9]$/.test(lower)) base = lower;
        else base = punctuationMap[lower];
      }
      if (base) {
        e.preventDefault();
        // Shift alone on a printable character produces the shifted character;
        // let input.type send the exact character in that case.
        if (modifiers.length === 1 && modifiers[0] === 'shift' && e.key.length === 1) {
          void sendControl('input.type', { text: e.key }, stageRef.current);
          return;
        }
        void sendControl('input.hotkey', { keys: [...modifiers, base] }, stageRef.current);
        return;
      }
    }
    if (special) {
      e.preventDefault();
      void sendControl('input.key', { key: special }, stageRef.current);
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      void sendControl('input.type', { text: e.key }, stageRef.current);
    }
  }

  if (!isDesktopRoute && !live && !showPanel) {
    return null;
  }

  const isFloatingPip = !isDesktopRoute && effectiveMode === 'pip';
  const isFullscreenOverlay = effectiveMode === 'fullscreen';

  return (
    <section
      className="panel"
      style={
        isFullscreenOverlay
          ? {
              position: 'fixed',
              inset: '10px',
              zIndex: 9990,
              marginBottom: 0,
              display: 'flex',
              flexDirection: 'column',
              background: 'rgba(6, 11, 20, 0.96)',
              border: '1px solid rgba(34, 211, 238, 0.45)',
              boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65)',
            }
          : isFloatingPip
            ? {
                position: 'fixed',
                right: `${pipPos.right}px`,
                bottom: `${pipPos.bottom}px`,
                width: 'min(440px, calc(100vw - 24px))',
                zIndex: 9985,
                marginBottom: 0,
                background: 'rgba(6, 11, 20, 0.95)',
                border: '1px solid rgba(34, 211, 238, 0.45)',
                boxShadow: '0 18px 42px rgba(0, 0, 0, 0.6)',
              }
            : { marginBottom: '1rem' }
      }
    >
      <div
        className="section-toolbar"
        style={{
          flexWrap: 'wrap',
          gap: '0.5rem',
          cursor: isFloatingPip ? 'move' : undefined,
        }}
        onPointerDown={(e) => {
          if (!isFloatingPip) return;
          if ((e.target as HTMLElement).closest('button, select, input')) return;
          dragWindowRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            startRight: pipPos.right,
            startBottom: pipPos.bottom,
          };
        }}
      >
        <div>
          <h2>Live Remote Desktop</h2>
          <small>
            {status} · {channelConnected ? `${channelTransport.toUpperCase()} Live` : `${channelTransport} Standby`} · Zoom {zoomPercent}%
          </small>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <select value={monitor} onChange={(e) => setMonitor(Number(e.target.value))}>
            {monitors.map((m) => (
              <option key={m.index} value={m.index}>Monitor {m.index} ({m.width}×{m.height})</option>
            ))}
          </select>
          <select value={fps} onChange={(e) => setFps(Number(e.target.value))}>
            <option value={60}>60 FPS</option>
            <option value={30}>30 FPS</option>
            <option value={15}>15 FPS</option>
          </select>
          <select value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="touch.auto">Touch / Auto (Tap, Drag, Hold)</option>
            <option value="touch.scroll">Touch Swipe Scroll</option>
            <option value="input.click">Left Tap / Click</option>
            <option value="input.double_click">Double Click</option>
            <option value="input.right_click">Right Click</option>
            <option value="input.move">Move Only</option>
          </select>
          <button type="button" onClick={toggleLive}>
            {live ? 'Pause Live' : 'Start Live'}
          </button>
          {live && (
            <button
              type="button"
              onClick={() => {
                refreshStream('manual sync');
                void syncOverlayState();
                if (stayOnFeed) {
                  stageRef.current?.focus({ preventScroll: true });
                }
              }}
              title="Refresh the live stream in-place without exiting or changing your view mode"
            >
              Sync View
            </button>
          )}
          <button
            type="button"
            aria-label="Zoom In Viewport"
            onClick={() => setViewportZoom(viewportTransform.zoom + 0.25)}
            title="Zoom into the embedded live stage without changing the parent application window"
          >
            Zoom +
          </button>
          <button
            type="button"
            aria-label="Zoom Out Viewport"
            onClick={() => setViewportZoom(viewportTransform.zoom - 0.25)}
            title="Zoom out of the embedded live stage without changing the parent application window"
          >
            Zoom -
          </button>
          {viewportTransform.zoom > 1 && (
            <button
              type="button"
              aria-label="Reset Viewport Zoom"
              onClick={resetViewportTransform}
              title="Reset live stage zoom and pan"
            >
              100%
            </button>
          )}
          <button
            type="button"
            aria-label="Collapse Viewport"
            aria-pressed={viewportTransform.collapsed}
            onClick={toggleViewportCollapsed}
            title="Collapse or expand the embedded live viewport without minimizing the parent application"
          >
            {viewportTransform.collapsed ? 'Expand View' : 'Collapse View'}
          </button>
          <button
            type="button"
            aria-pressed={overlayMode === 'pip'}
            onClick={() => setOverlayMode((m) => (m === 'pip' ? 'docked' : 'pip'))}
            title="Float a draggable picture-in-picture desktop overlay across tabs"
          >
            {overlayMode === 'pip' ? 'PiP Overlay: ON' : 'PiP Overlay: OFF'}
          </button>
          <button
            type="button"
            aria-pressed={overlayMode === 'fullscreen'}
            onClick={() => setOverlayMode((m) => (m === 'fullscreen' ? 'pip' : 'fullscreen'))}
            title="Expand into a full-viewport AnyDesk-style remote desktop view"
          >
            {overlayMode === 'fullscreen' ? 'Exit Full View' : 'Full View'}
          </button>
          <button
            type="button"
            aria-pressed={keepInFront}
            onClick={() => setKeepInFront((v) => !v)}
            title="Keep the Niblit window on top (leave off to minimize and use other apps freely)"
          >
            {keepInFront ? 'Keep in Front: ON' : 'Keep in Front: OFF'}
          </button>
          <button
            type="button"
            aria-pressed={stayOnFeed}
            onClick={() => setStayOnFeed((v) => !v)}
            title="Refocus the live stage after desktop actions (leave off to work in other apps freely)"
          >
            {stayOnFeed ? 'Stay on Feed: ON' : 'Stay on Feed: OFF'}
          </button>
          <button
            type="button"
            aria-pressed={borderOverlay}
            onClick={() => {
              const next = !borderOverlay;
              setBorderOverlay(next);
              void setRemoteOverlay({
                monitor,
                active: next,
                keep_live_viewport_anchored: true,
                clear: !next,
              });
            }}
            title="Show a pass-through screen border outline while remote live view and control are active"
          >
            {borderOverlay ? 'Border Overlay: ON' : 'Border Overlay: OFF'}
          </button>
          <button
            type="button"
            aria-pressed={directKeys}
            onClick={() => setDirectKeys((v) => !v)}
            title="Send keyboard input directly to the desktop when the live feed is focused"
          >
            {directKeys ? 'Direct Keys: ON' : 'Direct Keys: OFF'}
          </button>
          <button
            type="button"
            onClick={() => void sendControl('security.set_level', { level: 2, confirm: true, reason: 'Live UI control' }, stageRef.current)}
          >
            Unlock L2 Control
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        data-testid="live-desktop-stage"
        data-overlay-active={overlayActive ? 'true' : 'false'}
        data-stage-anchored={keepAnchored ? 'true' : 'false'}
        data-viewport-collapsed={viewportTransform.collapsed ? 'true' : 'false'}
        data-viewport-zoom={String(viewportTransform.zoom)}
        tabIndex={0}
        onKeyDown={handleStageKeyDown}
        style={{
          position: 'relative',
          marginTop: '0.75rem',
          background: '#060b12',
          border: overlayActive && overlayThickness
            ? `${overlayThickness}px solid ${overlayColor}`
            : '1px solid rgba(148,163,184,0.2)',
          boxShadow: overlayActive ? 'inset 0 0 18px rgba(34, 211, 238, 0.25)' : undefined,
          borderRadius: '10px',
          overflow: 'hidden',
          minHeight: viewportTransform.collapsed ? '52px' : live ? (isFloatingPip ? '180px' : '260px') : '80px',
          maxHeight: viewportTransform.collapsed ? '52px' : undefined,
          flex: isFullscreenOverlay && !viewportTransform.collapsed ? '1 1 auto' : undefined,
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          outline: 'none',
          touchAction: live ? 'none' : 'auto',
          userSelect: 'none',
        }}
      >
        {overlayActive && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              top: 8,
              right: 10,
              zIndex: 4,
              pointerEvents: 'none',
              padding: '2px 8px',
              borderRadius: '999px',
              background: 'rgba(6, 16, 27, 0.85)',
              border: `1px solid ${overlayColor}`,
              color: '#67e8f9',
              fontSize: '0.68rem',
              fontWeight: 700,
              letterSpacing: '0.04em',
            }}
          >
            NDC LIVE · {targetLabel.toUpperCase()} · {boundsLabel} · CONTROL ACTIVE
          </div>
        )}
        {viewportTransform.collapsed ? (
          <div style={{ padding: '0.5rem 0.9rem', width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: '0.82rem' }}>
              Viewport collapsed ({boundsLabel} · {zoomPercent}%)
            </span>
            <button type="button" onClick={toggleViewportCollapsed}>
              Expand Stage
            </button>
          </div>
        ) : live ? (
          <img
            ref={imgRef}
            src={streamUrl}
            alt="Live desktop stream"
            draggable={false}
            onLoad={() => {
              noteStreamLoaded();
              if (stayOnFeed) {
                stageRef.current?.focus({ preventScroll: true });
              }
            }}
            onError={() => {
              if (!live) return;
              // Ask the route once. The store applies backoff and shows one
              // clear message with one Retry action; never hammer the slot.
              void reportStreamRefusal();
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onWheel={handleWheel}
            onContextMenu={(e) => e.preventDefault()}
            style={{
              width: '100%',
              maxHeight: isFullscreenOverlay ? '100%' : isFloatingPip ? '250px' : '72vh',
              height: isFullscreenOverlay ? '100%' : undefined,
              objectFit: 'contain',
              transform: `translate(${stageTranslateXPct}%, ${stageTranslateYPct}%) scale(${stageScale})`,
              transformOrigin: 'center center',
              cursor: 'crosshair',
              touchAction: 'none',
              userSelect: 'none',
            }}
          />
        ) : (
          <span className="muted" style={{ padding: '1rem' }}>Live stream paused.</span>
        )}
        {live && streamFailure && (
          <div
            role="alert"
            data-stream-failure={streamFailure.code}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 5,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.6rem',
              padding: '1rem',
              background: 'rgba(6, 11, 18, 0.9)',
              color: '#e2e8f0',
              textAlign: 'center',
            }}
          >
            <span>{streamFailure.message}</span>
            <button type="button" onClick={retryStream}>Retry</button>
          </div>
        )}
        {feedback && (
          <div
            style={{
              position: 'absolute',
              left: `${feedback.xPct}%`,
              top: `${feedback.yPct}%`,
              transform: 'translate(-50%, -50%)',
              pointerEvents: 'none',
              padding: '2px 7px',
              borderRadius: '999px',
              background: feedback.tone === 'refused' ? 'rgba(248, 113, 113, 0.95)' : 'rgba(56, 189, 248, 0.85)',
              color: feedback.tone === 'refused' ? '#2b0606' : '#06101b',
              fontSize: '0.72rem',
              fontWeight: 700,
              boxShadow: feedback.tone === 'refused'
                ? '0 0 0 6px rgba(248, 113, 113, 0.3)'
                : '0 0 0 6px rgba(56, 189, 248, 0.25)',
            }}
            data-feedback-tone={feedback.tone}
          >
            {feedback.label}
          </div>
        )}
        {controlRefusal && (
          <div
            role="status"
            data-control-refusal={controlRefusal.code}
            style={{
              position: 'absolute',
              left: 10,
              bottom: 8,
              zIndex: 5,
              padding: '2px 8px',
              borderRadius: '999px',
              background: 'rgba(127, 29, 29, 0.92)',
              border: '1px solid rgba(248, 113, 113, 0.8)',
              color: '#fecaca',
              fontSize: '0.7rem',
              fontWeight: 700,
            }}
          >
            Refused {controlRefusal.action}: {controlRefusal.code}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
        <input
          value={textInput}
          onChange={(e) => setTextInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && textInput) {
              void sendControl('input.type', { text: textInput }, stageRef.current);
              setTextInput('');
            }
          }}
          placeholder="Type text to send to desktop…"
          style={{ flex: '1 1 200px' }}
        />
        <button
          type="button"
          onClick={() => {
            if (!textInput) return;
            void sendControl('input.type', { text: textInput }, stageRef.current);
            setTextInput('');
          }}
        >
          Send Text
        </button>
        {(['enter', 'tab', 'esc', 'backspace', 'win'] as const).map((k) => (
          <button key={k} type="button" onClick={() => void sendControl('input.key', { key: k }, stageRef.current)}>
            {k}
          </button>
        ))}
        {(['alt+tab', 'ctrl+c', 'ctrl+v'] as const).map((hk) => (
          <button key={hk} type="button" onClick={() => void sendControl('input.hotkey', { keys: hk.split('+') }, stageRef.current)}>
            {hk}
          </button>
        ))}
        <button type="button" onClick={() => void sendControl('input.scroll', { amount: 4 }, stageRef.current)}>Scroll ↑</button>
        <button type="button" onClick={() => void sendControl('input.scroll', { amount: -4 }, stageRef.current)}>Scroll ↓</button>
      </div>
      <div className="muted" style={{ marginTop: '0.5rem', fontSize: '0.85rem' }}>{status}</div>
    </section>
  );
}
