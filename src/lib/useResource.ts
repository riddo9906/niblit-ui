import { useCallback, useEffect, useRef, useState } from 'react';

export interface Resource<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/**
 * Minimal polling resource hook.
 *
 * The control plane and market surfaces are live state: they refresh on an
 * interval while mounted and re-fetch immediately after a mutation. ``error``
 * always carries the real message from the server so a panel can show why it is
 * empty instead of pretending the subsystem is idle.
 */
export function useResource<T>(loader: () => Promise<T>, options: { intervalMs?: number; enabled?: boolean } = {}): Resource<T> {
  const { intervalMs = 0, enabled = true } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const mounted = useRef(true);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    loaderRef
      .current()
      .then((value) => {
        if (cancelled || !mounted.current) return;
        setData(value);
        setError(null);
      })
      .catch((exc: unknown) => {
        if (cancelled || !mounted.current) return;
        setError(exc instanceof Error ? exc.message : String(exc));
      })
      .finally(() => {
        if (!cancelled && mounted.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [nonce, enabled]);

  useEffect(() => {
    if (!intervalMs || !enabled) return;
    const timer = setInterval(() => setNonce((value) => value + 1), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, enabled]);

  return { data, error, loading, reload };
}
