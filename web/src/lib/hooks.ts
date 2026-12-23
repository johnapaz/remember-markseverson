import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Page } from '../data/types.ts';
import { explain } from '../data/types.ts';

export function useTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} | Mark Severson` : 'Mark Severson';
  }, [title]);
}

export interface Loaded<T> {
  value: T | null;
  error: string | null;
  reload: () => void;
  set: (value: T) => void;
}

export function useLoad<T>(load: () => Promise<T>): Loaded<T> {
  const [value, set] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fn = useRef(load);
  fn.current = load;
  const reload = useCallback(() => {
    fn.current().then(
      (v) => {
        set(() => v);
        setError(null);
      },
      (e) => setError(explain(e)),
    );
  }, []);
  useEffect(reload, [reload]);
  return { value, error, reload, set: (v) => set(() => v) };
}

export function usePages<T extends { id: string }>(load: (cursor?: string) => Promise<Page<T>>) {
  const [items, setItems] = useState<T[]>([]);
  const [state, setState] = useState<'loading' | 'more' | 'done' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const cursor = useRef<string | undefined>(undefined);
  const busy = useRef(false);
  const more = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState('loading');
    try {
      const page = await load(cursor.current);
      cursor.current = page.nextCursor ?? undefined;
      setItems((old) => {
        const seen = new Set(old.map((i) => i.id));
        return [...old, ...page.items.filter((i) => !seen.has(i.id))];
      });
      setState(page.nextCursor ? 'more' : 'done');
    } catch (e) {
      setError(explain(e));
      setState('error');
    } finally {
      busy.current = false;
    }
  }, []);
  useEffect(() => void more(), []);
  const update = (item: T) => setItems((old) => old.map((i) => (i.id === item.id ? item : i)));
  const prepend = (item: T) => setItems((old) => [item, ...old.filter((i) => i.id !== item.id)]);
  return { items, state, error, more, update, prepend };
}
