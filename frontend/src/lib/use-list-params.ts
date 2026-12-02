import { useSearchParams } from 'react-router';

/** List filters persisted in the URL. Changing any filter resets to page 1. */
export function useListParams(defaults: Record<string, string> = {}) {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? defaults[k] ?? '';
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next);
  };
  const query = (keys: string[], limit = 20) => {
    const q: Record<string, string | number> = { page: Number(params.get('page') ?? 1), limit };
    for (const k of keys) if (get(k)) q[k] = get(k);
    return q;
  };
  return { get, set, query, page: Number(params.get('page') ?? 1) };
}
