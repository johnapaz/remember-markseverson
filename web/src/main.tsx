import '@fontsource-variable/besley/wght.css';
import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import './styles.css';
import { render, type ComponentType, type ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { connect, data } from './data/index.ts';
import { Link, useRoute } from './lib/router.tsx';
import { Home } from './pages/home.tsx';
import { Memories } from './pages/memories.tsx';
import { Music } from './pages/music.tsx';
import { Guestbook } from './pages/guestbook.tsx';
import { Join } from './pages/join.tsx';
import { Share } from './pages/share.tsx';
import { store } from './lib/id.ts';
import { GuestGate } from './ui/guest-gate.tsx';
import { Page, Problem } from './ui/shell.tsx';

const PAGES: Record<string, ComponentType> = {
  '/': Home, '/memories': Memories, '/share': Share, '/music': Music, '/guestbook': Guestbook, '/join': Join,
};
// Guests on phones never download these.
const LAZY: Record<string, () => Promise<ComponentType>> = {
  '/slideshow': async () => (await import('./pages/slideshow.tsx')).Slideshow,
  '/review': async () => (await import('./pages/review.tsx')).Review,
  '/admin': async () => (await import('./pages/admin.tsx')).Admin,
};

const GATED = new Set(['/memories', '/share', '/music', '/guestbook', '/slideshow']);

/** Printed links carry the event code. Keep it on this device and take it out of the address bar. */
function takeCode() {
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  if (!code) return;
  store.set('rm.eventCode', code);
  url.searchParams.delete('code');
  history.replaceState(history.state, '', url);
}

function Lazy({ load }: { load: () => Promise<ComponentType> }) {
  const [Loaded, setLoaded] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(false);
  const attempt = () => {
    setFailed(false);
    load().then((c) => setLoaded(() => c), () => setFailed(true));
  };
  useEffect(attempt, [load]);
  if (Loaded) return <Loaded />;
  if (failed) return <main class="gate"><Problem message="This page didn’t load. Check your connection." retry={attempt} /></main>;
  return null;
}

function Tracked({ path, children }: { path: string; children: ComponentChildren }) {
  useEffect(() => {
    if (path === '/' || GATED.has(path)) void data().recordVisit(path).catch(() => {});
  }, [path]);
  return <>{children}</>;
}

function App() {
  const { path } = useRoute();
  const Static = PAGES[path];
  const load = LAZY[path];
  const page = Static ? <Static key={path} /> : load && <Lazy key={path} load={load} />;
  if (page) {
    const tracked = <Tracked key={path} path={path}>{page}</Tracked>;
    return GATED.has(path) ? <GuestGate key="gate">{tracked}</GuestGate> : tracked;
  }
  return (
    <Page title="Page not found">
      <p>There’s nothing at this address.</p>
      <Link to="/" class="button">Go to the homepage</Link>
    </Page>
  );
}

takeCode();
void connect().then(() => render(<App />, document.getElementById('app')!));
