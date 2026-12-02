import './DeskPetAvatar.css';

export type DeskPetState = 'idle' | 'typing_at_desk' | 'analyzing_gguf' | 'awaiting_approval';

interface DeskPetAvatarProps {
  busy: boolean;
  pendingApprovals: number;
  activeToolName?: string;
  modelName?: string;
}

function deriveDeskPetState(
  busy: boolean,
  pendingApprovals: number,
  activeToolName?: string,
): DeskPetState {
  if (pendingApprovals > 0) return 'awaiting_approval';
  if (!busy) return 'idle';
  if ((activeToolName || '').toLowerCase().includes('gguf')) return 'analyzing_gguf';
  return 'typing_at_desk';
}

const STATE_LABELS: Record<DeskPetState, string> = {
  idle: 'Standing by',
  typing_at_desk: 'Working at the desk',
  analyzing_gguf: 'Analyzing with the local model',
  awaiting_approval: 'Waiting for your approval',
};

export default function DeskPetAvatar({
  busy,
  pendingApprovals,
  activeToolName,
  modelName,
}: DeskPetAvatarProps) {
  const state = deriveDeskPetState(busy, pendingApprovals, activeToolName);

  return (
    <aside className={`niblit-desk-pet niblit-desk-pet--${state}`} role="status" aria-live="polite">
      <div className="niblit-desk-pet__scene" aria-hidden="true">
        <svg viewBox="0 0 250 150" focusable="false">
          <defs>
            <linearGradient id="pet-screen" x1="0" x2="1" y1="0" y2="1">
              <stop offset="0" stopColor="#38bdf8" stopOpacity=".9" />
              <stop offset="1" stopColor="#818cf8" stopOpacity=".65" />
            </linearGradient>
            <linearGradient id="pet-body" x1="0" x2="1" y1="0" y2="1">
              <stop offset="0" stopColor="#e2e8f0" />
              <stop offset="1" stopColor="#94a3b8" />
            </linearGradient>
          </defs>
          <ellipse cx="125" cy="137" rx="105" ry="8" className="pet-shadow" />
          <g className="pet-monitor">
            <rect x="143" y="34" width="77" height="57" rx="9" className="pet-monitor__frame" />
            <rect x="149" y="40" width="65" height="44" rx="5" fill="url(#pet-screen)" />
            <path d="M157 54h28m-28 8h42m-42 8h24" className="pet-screen-lines" />
            <path d="M181 91v8m-17 2h34" className="pet-monitor__stand" />
            <circle cx="207" cy="78" r="2" className="pet-monitor__led" />
          </g>
          <g className="pet-character">
            <path d="M79 91c-1-17 9-28 25-31 17-3 33 7 36 25l2 22H80z" fill="url(#pet-body)" />
            <path d="M87 54c-2-23 12-39 31-39 20 0 34 15 32 38-1 17-12 28-31 28-19 0-30-10-32-27z" className="pet-head" />
            <path d="M91 42c5-21 21-29 39-24 8 2 15 8 18 16-9-5-17-7-27-5-10 2-18 7-30 13z" className="pet-cap" />
            <ellipse cx="108" cy="52" rx="3.3" ry="4" className="pet-eye" />
            <ellipse cx="133" cy="52" rx="3.3" ry="4" className="pet-eye" />
            <path d="M113 66q8 7 16 0" className="pet-smile" />
            <path d="M84 94q-18 2-22 17m78-17q18 1 23 15" className="pet-arm pet-arm--left" />
            <path d="M91 107h48" className="pet-body-line" />
          </g>
          <g className="pet-desk">
            <path d="M24 111h202l-8 9H32z" className="pet-desk__top" />
            <path d="M42 120v18m165-18v18" className="pet-desk__leg" />
            <rect x="95" y="105" width="48" height="5" rx="2.5" className="pet-keyboard" />
            <path d="M99 107h39" className="pet-keyboard__keys" />
          </g>
          <g className="pet-data" fill="none">
            <path d="M31 46h18m-9-9v18" />
            <circle cx="42" cy="46" r="12" />
            <path d="M35 83h23m-17-6 17 6-17 6" />
          </g>
        </svg>
      </div>
      <div className="niblit-desk-pet__copy">
        <strong>Niblit at the desk</strong>
        <span>{STATE_LABELS[state]}</span>
        <small>{modelName ? `Model · ${modelName}` : 'Core-governed workspace'}</small>
      </div>
      {pendingApprovals > 0 && (
        <span className="niblit-desk-pet__approval">{pendingApprovals} approval{pendingApprovals === 1 ? '' : 's'} needed</span>
      )}
    </aside>
  );
}
