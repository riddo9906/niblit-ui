import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { apiUrl } from '../../config/api';

export interface ArtifactRef {
  artifact_id: string;
  filename: string;
  size: number;
  sha256: string;
  expires_at: number;
  download_path: string;
}

function humanSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function expiryLabel(epochSeconds: number): string {
  if (!Number.isFinite(epochSeconds)) return 'expires automatically';
  const when = new Date(epochSeconds * 1000);
  return `expires ${when.toLocaleString()}`;
}

export default function ArtifactCard({ artifact }: { artifact: ArtifactRef }) {
  const [state, setState] = useState<'idle' | 'working' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const url = apiUrl(artifact.download_path);

  async function save() {
    setState('working');
    setMessage('');
    try {
      if (isTauri()) {
        // The desktop shell is cross-origin to Core, so fetch the bytes through
        // the verified binding wrapper and save them locally.
        const response = await fetch(url);
        if (!response.ok) throw new Error(`Download failed (HTTP ${response.status})`);
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = artifact.filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
      } else {
        // The mirror is same-origin with the proxy. Mint a short-lived,
        // path-scoped HttpOnly grant, then let a plain link download so the
        // Android WebView hands the file to its DownloadManager.
        const grant = await fetch(apiUrl(`/api/artifacts/${artifact.artifact_id}/download-grant`), {
          method: 'POST',
          credentials: 'include',
        });
        if (!grant.ok) throw new Error(`Download was not authorised (HTTP ${grant.status})`);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = artifact.filename;
        anchor.rel = 'noopener';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      }
      setState('idle');
    } catch (error) {
      setState('error');
      setMessage(error instanceof Error ? error.message : 'Download failed');
    }
  }

  return (
    <div className="artifact-card">
      <div className="artifact-card__icon" aria-hidden="true">PDF</div>
      <div className="artifact-card__body">
        <strong className="artifact-card__name">{artifact.filename}</strong>
        <span className="artifact-card__meta">
          {humanSize(artifact.size)} · SHA-256 {artifact.sha256.slice(0, 16)}… · {expiryLabel(artifact.expires_at)}
        </span>
        {message && <span className="artifact-card__error" role="alert">{message}</span>}
      </div>
      <button
        type="button"
        className="artifact-card__action"
        onClick={() => void save()}
        disabled={state === 'working'}
      >
        {state === 'working' ? 'Preparing…' : 'Download'}
      </button>
    </div>
  );
}
