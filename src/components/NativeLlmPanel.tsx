import { useCallback, useEffect, useState } from 'react';
import {
  nativeLlmApi,
  type NativeInferenceHealth,
  type NativeMemoryHealth,
  type NativeModelRecord,
  type NativeResourceSnapshot,
} from '../services/nativeLlmApi';
import { SectionHeader } from './ui/States';
import { StatusDot } from './ui/StatusDot';

export default function NativeLlmPanel() {
  const [models, setModels] = useState<NativeModelRecord[]>([]);
  const [resources, setResources] = useState<NativeResourceSnapshot | null>(null);
  const [memory, setMemory] = useState<NativeMemoryHealth | null>(null);
  const [health, setHealth] = useState<NativeInferenceHealth | null>(null);
  const [chatResult, setChatResult] = useState('');
  const [note, setNote] = useState('');

  const reload = useCallback(async () => {
    try {
      const [m, r, mem] = await Promise.all([
        nativeLlmApi.listModels(),
        nativeLlmApi.resources(),
        nativeLlmApi.memoryHealth(),
      ]);
      setModels(m.models || []);
      setResources(r);
      setMemory(mem);
      setHealth(await nativeLlmApi.inferenceHealth().catch(() => null));
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Native LLM endpoints unavailable');
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function runSmokeTest() {
    setNote('Running governed inference…');
    setChatResult('');
    try {
      const res = await nativeLlmApi.chat(
        [{ role: 'user', content: 'Reply with the single word: ready' }],
        16,
      );
      setChatResult(`${res.provider} · ${res.model_id} · ${JSON.stringify(res.text)}`);
      setNote('Inference smoke test completed.');
    } catch (err) {
      setNote(`Inference smoke test failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await reload();
  }

  async function runAction(label: string, fn: () => Promise<unknown>) {
    setNote(`${label}…`);
    try {
      await fn();
      setNote(`${label} completed.`);
      await reload();
    } catch (err) {
      setNote(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return (
    <div style={{ marginTop: '1.25rem' }}>
      <SectionHeader
        title="Native LLM Registry, Profiles & Resources"
        meta={resources?.primary_gpu ? `${resources.primary_gpu.name} (${resources.primary_gpu.free_vram_mb}/${resources.primary_gpu.total_vram_mb} MiB VRAM)` : undefined}
      >
        <button type="button" className="ops-btn ops-btn--small" onClick={() => void runAction('Scan D:\\models', () => nativeLlmApi.discover(false))}>
          Scan Local GGUFs
        </button>
        <button type="button" className="ops-btn ops-btn--small" onClick={() => void runSmokeTest()}>
          Inference Smoke Test
        </button>
      </SectionHeader>

      {note && <p className="ops-hint">{note}</p>}

      {resources && (
        <div className="ops-table" style={{ marginBottom: '0.75rem' }}>
          <div className="ops-row"><span>CPU / System RAM</span><span>{resources.cpu_count} threads · {resources.system_ram_available_mb} / {resources.system_ram_total_mb} MiB free</span></div>
          <div className="ops-row"><span>GPU Backend</span><span>{resources.vulkan_available && resources.primary_gpu ? `${resources.primary_gpu.device_id}: ${resources.primary_gpu.name}` : 'CPU only'}</span></div>
          <div className="ops-row"><span>Qdrant & Embeddings</span><span>{memory?.healthy ? `Healthy (${memory.active_embedding_profile?.profile_id ?? 'e5-small'}, ${memory.active_embedding_profile?.dimensions ?? 384}d)` : 'Unavailable'}</span></div>
          <div className="ops-row">
            <span>Inference Runtime</span>
            <span>
              {health
                ? health.ready
                  ? `Ready · ${health.binding?.model_id ?? 'no model'}`
                  : `Not ready${health.binding_error ? ` · ${health.binding_error.code}` : ''}`
                : 'Unknown'}
            </span>
          </div>
          <div className="ops-row">
            <span>Active Profile / Provider</span>
            <span>
              {health?.binding
                ? `${health.binding.profile_id} · local_llama_cpp · ${health.binding.runtime_version || 'runtime unrecorded'}`
                : '—'}
            </span>
          </div>
          <div className="ops-row">
            <span>Embeddings / Rerank</span>
            <span>
              {health
                ? `${health.embeddings?.active_provider ?? 'unknown'}${health.embeddings?.remote?.enabled ? ' (remote opt-in)' : ' (local only)'} · rerank ${health.rerank?.available ? 'local' : 'unavailable'}`
                : '—'}
            </span>
          </div>
          {chatResult && (
            <div className="ops-row"><span>Inference Smoke Test</span><span>{chatResult}</span></div>
          )}
        </div>
      )}

      {models.length > 0 && (
        <div className="ops-table">
          <div className="ops-row ops-row--head">
            <span>Model</span>
            <span>Arch / Quant</span>
            <span>Validation</span>
            <span>Profile</span>
            <span>Actions</span>
          </div>
          {models.map((m) => (
            <div key={m.model_id} className="ops-row">
              <span>{m.name}</span>
              <span>{m.architecture || '—'} · {m.quantization || '—'}</span>
              <span><StatusDot kind={m.validation_status === 'verified' ? 'ok' : 'warn'} label={m.validation_status} /></span>
              <span>{m.active_profile_id ? m.active_profile_id.split(':').slice(1, 2)[0] : 'none'}</span>
              <span style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                <button type="button" className="ops-btn ops-btn--small" onClick={() => void runAction(`Validate ${m.model_id}`, () => nativeLlmApi.validate(m.model_id))}>Validate</button>
                {m.active ? (
                  <button type="button" className="ops-btn ops-btn--small" onClick={() => void runAction(`Deactivate ${m.model_id}`, () => nativeLlmApi.deactivate(m.model_id))}>Deactivate</button>
                ) : (
                  <button type="button" className="ops-btn ops-btn--small" onClick={() => void runAction(`Activate ${m.model_id}`, () => nativeLlmApi.activate(m.model_id))}>Activate</button>
                )}
                {m.previous_profile_id && (
                  <button type="button" className="ops-btn ops-btn--small" onClick={() => void runAction(`Rollback ${m.model_id}`, () => nativeLlmApi.rollback(m.model_id))}>Rollback</button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
