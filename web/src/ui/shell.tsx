import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { content } from '../content.ts';
import { data } from '../data/index.ts';
import { useTitle } from '../lib/hooks.ts';
import { Link, useRoute } from '../lib/router.tsx';

const NAV = [
  ['/memories', 'Memories'],
  ['/guestbook', 'Guest book'],
  ['/share', 'Share'],
  ['/music', 'Music'],
] as const;

export function LocalNotice() {
  if (!data().local) return null;
  return (
    <p class="local-notice" role="note">
      Preview. Anything added here stays on this device, and nobody else can see it.
    </p>
  );
}

export function Header({ over = false }: { over?: boolean }) {
  const { path } = useRoute();
  return (
    <header class={over ? 'top top-over' : 'top'}>
      <Link to="/" class="top-name" aria-label={`${content.name}, home`}>
        {over ? '' : content.name}
      </Link>
      <nav aria-label="Main">
        {NAV.map(([to, label]) => (
          <Link key={to} to={to} aria-current={path === to ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>
    </header>
  );
}

export function Page({ title, lead, children }: { title: string; lead?: ComponentChildren; children: ComponentChildren }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useTitle(title);
  useEffect(() => {
    // Moves screen readers to the new page, but not on the first load of the site.
    if (history.state?.inApp) heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <>
      <LocalNotice />
      <Header />
      <main class="page">
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {lead && <p class="lead">{lead}</p>}
        {children}
      </main>
      <Footer />
    </>
  );
}

export function Footer() {
  return (
    <footer class="foot">
      <Link to="/">{content.name}</Link>
      <a href={content.fundraiserUrl} target="_blank" rel="noopener">
        Give through GoFundMe
      </a>
    </footer>
  );
}

export function Problem({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div class="problem" role="alert">
      <p>{message}</p>
      {retry && (
        <button type="button" class="button quiet" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
