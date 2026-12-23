import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';

const hashMode = import.meta.env.VITE_ROUTER === 'hash';

export interface Route {
  path: string;
  query: URLSearchParams;
}

function read(): Route {
  const raw = hashMode ? '/' + location.hash.slice(1).replace(/^home$/, '') : location.pathname + location.search;
  const [path = '/', query = ''] = raw.split('?');
  return { path: path.replace(/\/+$/, '') || '/', query: new URLSearchParams(query) };
}

export const href = (to: string) => (hashMode ? `#${to.slice(1) || 'home'}` : to);

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

export function navigate(to: string, options: { replace?: boolean } = {}) {
  history[options.replace ? 'replaceState' : 'pushState']({ inApp: true }, '', href(to));
  notify();
}

export function useRoute(): Route {
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const update = () => setRoute(read());
    listeners.add(update);
    addEventListener('popstate', update);
    addEventListener('hashchange', update);
    return () => {
      listeners.delete(update);
      removeEventListener('popstate', update);
      removeEventListener('hashchange', update);
    };
  }, []);
  return route;
}

interface LinkProps {
  to: string;
  children: ComponentChildren;
  class?: string;
  'aria-label'?: string;
  'aria-current'?: 'page';
}

export function Link({ to, children, ...rest }: LinkProps) {
  return (
    <a
      {...rest}
      href={href(to)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to);
        scrollTo(0, 0);
      }}
    >
      {children}
    </a>
  );
}
