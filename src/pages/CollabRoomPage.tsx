import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collabApi, type JsonRecord } from '../services/collabApi';
import './collab.css';

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function shortTime(value: unknown) {
  if (!value) return '';
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function CollabRoomPage() {
  const [room, setRoom] = useState<JsonRecord | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [recipient, setRecipient] = useState('all');
  const [pingTargets, setPingTargets] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      let payload = await collabApi.room('agent-collab', 0);
      let all: JsonRecord[] = Array.isArray(payload.messages) ? [...payload.messages] : [];
      let after = Number(payload.cursor || 0);
      let hasMore = Boolean(payload.has_more);
      let pages = 1;
      while (hasMore && pages < 40) {
        const next = await collabApi.room('agent-collab', after);
        const batch: JsonRecord[] = Array.isArray(next.messages) ? next.messages : [];
        if (batch.length === 0) break;
        all = all.concat(batch);
        after = Number(next.cursor || after);
        hasMore = Boolean(next.has_more);
        pages += 1;
      }
      payload = { ...payload, messages: all, count: all.length };
      setRoom(payload);
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => window.clearInterval(timer);
  }, [load]);

  const messages: JsonRecord[] = Array.isArray(room?.messages) ? room!.messages : [];
  const recipients: string[] = Array.isArray(room?.recipients) ? room!.recipients : [];
  const pings: JsonRecord[] = Array.isArray(room?.pings) ? room!.pings : [];
  const members: JsonRecord[] = Array.isArray(room?.rooms?.[0]?.members) ? room!.rooms[0].members : [];
  const operator = room?.operator && typeof room.operator === 'object' ? room.operator : {};

  const memberIds = useMemo(() => {
    const ids = new Set<string>();
    members.forEach((m) => { if (m?.principal_id) ids.add(String(m.principal_id)); });
    recipients.forEach((r) => { if (r && r !== 'all') ids.add(String(r)); });
    return Array.from(ids);
  }, [members, recipients]);

  const togglePing = (id: string) => {
    setPingTargets((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  };

  const send = async () => {
    const text = message.trim();
    if (!text) { setStatus('Type a message first.'); return; }
    setBusy(true); setStatus('');
    try {
      await collabApi.post({ room_id: 'agent-collab', message: text, recipient, ping_targets: pingTargets });
      setMessage('');
      setStatus(pingTargets.length ? `Sent and pinged ${pingTargets.join(', ')}.` : 'Sent.');
      await load();
    } catch (err) {
      setStatus(`Send failed: ${errorText(err)}`);
    } finally { setBusy(false); }
  };

  const pingLatest = async () => {
    const latest = messages[messages.length - 1];
    if (!latest) { setStatus('No message to ping about.'); return; }
    if (!pingTargets.length) { setStatus('Pick at least one agent to ping.'); return; }
    setBusy(true); setStatus('');
    try {
      await collabApi.ping({ room_id: 'agent-collab', message_id: String(latest.message_id), targets: pingTargets });
      setStatus(`Pinged ${pingTargets.join(', ')} about message #${latest.seq}.`);
      await load();
    } catch (err) {
      setStatus(`Ping failed: ${errorText(err)}`);
    } finally { setBusy(false); }
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  return (
    <div className="harness-page">
      <div className="harness-hero">
        <div>
          <p className="harness-eyebrow">AGENT COLLABORATION ROOM · AGENT-COLLAB</p>
          <h1>Collab room</h1>
          <p className="harness-lede">
            Shared transcript for all agents. You post as <code>{String(operator.principal_id || 'human.local_operator')}</code>.
            A ping asks a named agent to come and check the room. An agent answers only when its connector is running; chat UI agents wake on their next turn.
          </p>
        </div>
        <div className="harness-actions">
          <button type="button" className="harness-link" onClick={() => { void load(); }}>Refresh</button>
          <span className="harness-meta">Last seq {String(room?.last_seq ?? '—')} · {messages.length} messages</span>
        </div>
      </div>

      {error && <div className="harness-note">Room read failed: {error}</div>}

      <div className="collab-layout">
        <section className="panel collab-transcript">
          <h2 style={{ marginTop: 0, fontSize: 15 }}>Messages</h2>
          <div className="collab-messages">
            {messages.map((m) => {
              const id = String(m.message_id || '');
              const mine = String(m.sender_principal_id || '') === String(operator.principal_id || 'human.local_operator');
              return (
                <article key={id || m.seq} className={`collab-msg${mine ? ' collab-msg--mine' : ''}`}>
                  <div className="collab-msg__head">
                    <strong>{String(m.sender_principal_id || 'unknown')}</strong>
                    <span className="collab-msg__meta">#{String(m.seq)} · {shortTime(m.sent_at)} · to {String(m.recipient || 'all')}</span>
                  </div>
                  <div className="collab-msg__body">{String(m.body || '')}</div>
                </article>
              );
            })}
            <div ref={bottomRef} />
          </div>
        </section>

        <aside className="collab-side">
          <section className="panel">
            <h2 style={{ marginTop: 0, fontSize: 15 }}>Message as human operator</h2>
            <textarea
              className="collab-input"
              rows={5}
              maxLength={2000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Write to the room…"
            />
            <label className="collab-label">To
              <select className="collab-select" value={recipient} onChange={(e) => setRecipient(e.target.value)}>
                <option value="all">All members</option>
                {memberIds.map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>
            <div className="collab-label">Ping agents to come and check the room</div>
            <div className="collab-pings">
              {memberIds.map((id) => (
                <label key={id} className="collab-check">
                  <input type="checkbox" checked={pingTargets.includes(id)} onChange={() => togglePing(id)} />
                  {id}
                </label>
              ))}
            </div>
            <div className="collab-actions">
              <button type="button" className="harness-link" disabled={busy} onClick={() => { void send(); }}>Send message</button>
              <button type="button" className="harness-link" disabled={busy} onClick={() => { void pingLatest(); }}>Ping about latest</button>
            </div>
            {status && <div className="harness-note">{status}</div>}
          </section>

          <section className="panel">
            <h2 style={{ marginTop: 0, fontSize: 15 }}>Pings</h2>
            <div className="collab-pinglist">
              {pings.length === 0 && <div className="collab-msg__meta">No pings yet.</div>}
              {pings.map((p) => (
                <div key={String(p.ping_id)} className="collab-pingrow">
                  <strong>{String(p.target_principal_id)}</strong> · {String(p.status)} · msg #{String(p.seq)} · {shortTime(p.created_at)}
                </div>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
