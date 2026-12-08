import { useEffect, useState } from 'react';
import LiveDesktopPanel from './LiveDesktopPanel';
import { controlPlaneApi, type AgentTaskRecord } from '../services/controlPlaneApi';
import {
  guffApi,
  type GuffCouncilSession,
  type GuffMetricsResponse,
  type GuffReviewReport,
} from '../services/guffApi';

export default function GuffCouncilPanel({ defaultTarget = '.' }: { defaultTarget?: string }) {
  const [metrics, setMetrics] = useState<GuffMetricsResponse | null>(null);
  const [metricsError, setMetricsError] = useState('');
  const [target, setTarget] = useState(defaultTarget);
  const [goal, setGoal] = useState('');
  const [diffText, setDiffText] = useState('');
  const [useLiveLlm, setUseLiveLlm] = useState(false);
  const [includeLiveFrame, setIncludeLiveFrame] = useState(false);
  const [liveMonitor, setLiveMonitor] = useState(0);
  const [showLiveDesktop, setShowLiveDesktop] = useState(false);
  const [busy, setBusy] = useState<'review' | 'council' | null>(null);
  const [actionError, setActionError] = useState('');
  const [reviewReport, setReviewReport] = useState<GuffReviewReport | null>(null);
  const [councilSession, setCouncilSession] = useState<GuffCouncilSession | null>(null);
  const [asTask, setAsTask] = useState(false);
  const [tasks, setTasks] = useState<AgentTaskRecord[] | null>(null);
  const [tasksError, setTasksError] = useState('');

  const loadMetrics = (signal?: AbortSignal) => {
    guffApi.metrics(signal)
      .then((data) => {
        setMetrics(data);
        setMetricsError('');
      })
      .catch((cause: Error) => {
        if (!signal?.aborted) setMetricsError(cause.message);
      });
  };

  const loadTasks = () => {
    controlPlaneApi
      .tasks()
      .then((data) => {
        setTasks(data.tasks);
        setTasksError('');
      })
      .catch((cause: Error) => setTasksError(cause.message));
  };

  useEffect(() => {
    const controller = new AbortController();
    loadMetrics(controller.signal);
    loadTasks();
    return () => controller.abort();
  }, []);

  const handleReview = async () => {
    setBusy('review');
    setActionError('');
    try {
      const report = await guffApi.review({
        target: target.trim() || '.',
        diff_text: diffText,
      });
      setReviewReport(report);
      loadMetrics();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleCouncil = async () => {
    if (!goal.trim()) return;
    setBusy('council');
    setActionError('');
    try {
      const result = await guffApi.runCouncil({
        goal: goal.trim(),
        target: target.trim() || '.',
        diff_text: diffText,
        use_live_llm: useLiveLlm,
        include_live_frame: includeLiveFrame,
        live_monitor: liveMonitor,
        as_task: asTask,
        // The operator pressed Run with the durable-task box checked: that
        // click is the explicit authorization the task gate now requires.
        auto_authorize: asTask,
      });
      // A durable run returns { task, session }; a direct run returns the session.
      setCouncilSession('session' in result ? result.session : result);
      loadMetrics();
      loadTasks();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="panel" aria-label="GUFF Council and Code Review">
      <div className="arch-section__heading">
        <div>
          <p className="arch-eyebrow">GUFF COLLABORATIVE INTELLIGENCE</p>
          <h2>Specialist Council &amp; Native Code Review</h2>
        </div>
        <button type="button" onClick={() => loadMetrics()} disabled={busy !== null}>
          Refresh metrics
        </button>
      </div>

      {metricsError && <p className="arch-error" role="alert">GUFF metrics unavailable: {metricsError}</p>}

      {metrics && metrics.identity_source && (
        <p className="arch-service-detail">
          Model identity source: {metrics.identity_source}
          {metrics.registry ? (metrics.registry.verified ? ' (verified)' : ' (unverified)') : ''}
        </p>
      )}

      <div aria-label="GUFF task ledger" style={{ marginBottom: '1rem' }}>
        <p className="arch-eyebrow">DURABLE TASKS</p>
        {tasksError && <p className="arch-error" role="alert">Task ledger unavailable: {tasksError}</p>}
        {tasks && tasks.length === 0 && (
          <p className="arch-service-detail">No durable tasks recorded.</p>
        )}
        {tasks && tasks.length > 0 && (
          <ul>
            {tasks.map((task) => (
              <li key={task.id}>
                <strong>{task.state}</strong> · {task.intent}
                <span className="arch-service-detail"> · {task.steps.length} step(s) · {task.id}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {metrics && (
        <div className="arch-service-list" style={{ marginBottom: '1rem' }}>
          {Object.entries(metrics.roles).map(([role, modelId]) => {
            const stat = metrics.specialists?.[role];
            return (
              <div className="arch-service-row" key={role}>
                <span className="arch-service-name">{role}</span>
                <span className="arch-service-detail">{modelId}</span>
                <span className="search-badge search-badge--neutral">
                  {stat ? `${stat.calls} calls · ${Math.round(stat.pass_rate * 100)}% pass` : 'ready'}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ display: 'grid', gap: '0.75rem' }}>
        <input
          aria-label="GUFF repository or file target"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder="Repository root or file path (default .)"
        />
        <input
          aria-label="GUFF Council goal"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="Describe engineering objective for GUFF Council…"
        />
        <textarea
          aria-label="Optional diff text for GUFF review"
          rows={3}
          value={diffText}
          onChange={(e) => setDiffText(e.target.value)}
          placeholder="Optional unified diff or patch excerpt for review…"
        />
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <input
            type="checkbox"
            checked={useLiveLlm}
            onChange={(e) => setUseLiveLlm(e.target.checked)}
          />
          Use live GGUF/Cloud specialist inference
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <input
            type="checkbox"
            checked={asTask}
            onChange={(e) => setAsTask(e.target.checked)}
            disabled={includeLiveFrame}
          />
          Run as durable task (ledger + pause/cancel/recovery)
        </label>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={includeLiveFrame}
              onChange={(e) => setIncludeLiveFrame(e.target.checked)}
            />
            Include live NDC desktop frame (Vision)
          </label>
          <select
            aria-label="Live NDC monitor index"
            value={liveMonitor}
            onChange={(e) => setLiveMonitor(Number(e.target.value))}
            disabled={!includeLiveFrame}
          >
            <option value={0}>Monitor 0</option>
            <option value={1}>Monitor 1</option>
          </select>
          <button
            type="button"
            onClick={() => setShowLiveDesktop((v) => !v)}
          >
            {showLiveDesktop ? 'Hide Live Feed & Control' : 'Live Feed & Control'}
          </button>
        </div>
        {showLiveDesktop && <LiveDesktopPanel />}
        <div className="domain-ask__actions">
          <button type="button" onClick={handleReview} disabled={busy !== null}>
            {busy === 'review' ? 'Reviewing…' : 'Run Code Review'}
          </button>
          <button type="button" onClick={handleCouncil} disabled={busy !== null || !goal.trim()}>
            {busy === 'council' ? 'Convening Council…' : 'Run GUFF Council'}
          </button>
        </div>
      </div>

      {actionError && <p className="arch-error" role="alert">{actionError}</p>}

      {reviewReport && (
        <div style={{ marginTop: '1rem' }}>
          <h3>Code Review: {reviewReport.approved ? 'APPROVED' : 'CHANGES REQUESTED'} ({reviewReport.score}/100 · {reviewReport.risk_level} risk)</h3>
          <p>{reviewReport.summary}</p>
          {reviewReport.challenges.length > 0 && (
            <ul>
              {reviewReport.challenges.map((c, idx) => (
                <li key={idx}>[{c.challenger} · {c.severity}] {c.claim}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {councilSession && (
        <div style={{ marginTop: '1rem' }}>
          <h3>Council Verdict: {councilSession.verdict} (consensus: {councilSession.consensus ? 'yes' : 'no'})</h3>
          {councilSession.dissent.length > 0 && (
            <ul>
              {councilSession.dissent.map((d, idx) => (
                <li key={idx}>Dissent: {d}</li>
              ))}
            </ul>
          )}
          <ul>
            {councilSession.contributions.map((c, idx) => (
              <li key={idx}><strong>{c.role}</strong> ({c.model_id}): {c.summary}</li>
            ))}
          </ul>
          {councilSession.visual_evidence && councilSession.visual_evidence.length > 0 && (
            <div style={{ marginTop: '0.75rem' }}>
              <h4>Vision Evidence ({councilSession.visual_evidence.length})</h4>
              <ul>
                {councilSession.visual_evidence.map((ev, idx) => (
                  <li key={idx}>
                    {String(ev.content || 'Visual frame')}
                    {ev.vision_note ? ` — ${String(ev.vision_note)}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
