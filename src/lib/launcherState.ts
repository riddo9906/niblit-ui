import { useCallback, useEffect, useState } from 'react';

/**
 * Pinned and recent workspaces are presentation state, so they live on this
 * device. They never claim a capability is available; the launcher renders the
 * registry's probed availability next to them.
 */
const PINNED_KEY = 'niblit.launcher.pinned.v1';
const RECENT_KEY = 'niblit.launcher.recent.v1';
const RECENT_LIMIT = 6;

function read(key: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function write(key: string, value: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event('niblit-launcher'));
  } catch {
    /* storage refused; the session still works without persisted pins */
  }
}

export function useLauncherState() {
  const [pinned, setPinned] = useState<string[]>(() => read(PINNED_KEY));
  const [recent, setRecent] = useState<string[]>(() => read(RECENT_KEY));

  useEffect(() => {
    const sync = () => {
      setPinned(read(PINNED_KEY));
      setRecent(read(RECENT_KEY));
    };
    window.addEventListener('niblit-launcher', sync);
    return () => window.removeEventListener('niblit-launcher', sync);
  }, []);

  const togglePinned = useCallback((id: string) => {
    const next = read(PINNED_KEY).includes(id)
      ? read(PINNED_KEY).filter((item) => item !== id)
      : [...read(PINNED_KEY), id];
    write(PINNED_KEY, next);
  }, []);

  const markOpened = useCallback((id: string) => {
    const next = [id, ...read(RECENT_KEY).filter((item) => item !== id)].slice(0, RECENT_LIMIT);
    write(RECENT_KEY, next);
  }, []);

  return { pinned, recent, togglePinned, markOpened };
}
