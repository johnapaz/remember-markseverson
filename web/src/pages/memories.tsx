import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import type { Memory, Photo } from '../data/types.ts';
import { usePages } from '../lib/hooks.ts';
import { Link, navigate, useRoute } from '../lib/router.tsx';
import { PhotoWall } from '../ui/photo-wall.tsx';
import { Page, Problem } from '../ui/shell.tsx';
import { Viewer } from '../ui/viewer.tsx';

const GROUP = 10;

export function Memories() {
  const photos = usePages<Photo>((c) => data().photos(c));
  const memories = usePages<Memory>((c) => data().memories(c));
  const { query } = useRoute();
  const openId = query.get('photo');
  const [linked, setLinked] = useState<Photo | null>(null);
  const [missing, setMissing] = useState(false);
  const pushed = useRef(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const known = photos.items.some((p) => p.id === openId);

  // A shared link may point to a photograph further down than what has loaded.
  useEffect(() => {
    if (!openId || known || photos.state === 'loading' || linked?.id === openId) return;
    data().photo(openId).then(setLinked, () => {
      setMissing(true);
      navigate('/memories', { replace: true });
    });
  }, [openId, known, photos.state]);

  useEffect(() => {
    if (photos.state !== 'more' || !sentinel.current) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void photos.more(), { rootMargin: '900px' });
    seen.observe(sentinel.current);
    return () => seen.disconnect();
  }, [photos.state, photos.items.length]);

  const close = () => {
    if (pushed.current) {
      pushed.current = false;
      history.back();
    } else navigate('/memories', { replace: true });
  };

  const sections: ComponentChildren[] = [];
  const groups = Math.ceil(photos.items.length / GROUP);
  const each = Math.max(1, Math.ceil(memories.items.length / Math.max(1, groups)));
  const settled = photos.state === 'done';
  for (let g = 0; g < Math.max(groups, 1); g++) {
    const group = photos.items.slice(g * GROUP, (g + 1) * GROUP);
    if (group.length)
      sections.push(
        <PhotoWall
          key={`p${g}`}
          photos={group}
          onOpen={(id) => {
            pushed.current = true;
            navigate(`/memories?photo=${encodeURIComponent(id)}`);
          }}
        />,
      );
    const last = g >= groups - 1 && settled;
    const words = memories.items.slice(g * each, last || !groups ? undefined : (g + 1) * each);
    if (words.length) sections.push(<Written key={`m${g}`} items={words} />);
  }

  const viewing = openId ? (known ? photos.items : linked?.id === openId ? [linked] : null) : null;
  const empty = settled && memories.state === 'done' && !photos.items.length && !memories.items.length;

  return (
    <Page title="Memories" lead={<>Tap a photograph to see it whole. If you have one to add, <Link to="/share">share it here</Link>.</>}>
      {missing && <p class="note" role="status">That photograph is no longer here.</p>}
      {sections}
      {empty && (
        <div class="empty">
          <p>Nothing has been shared yet. Yours could be the first.</p>
          <Link to="/share" class="button">Share a photo or memory</Link>
        </div>
      )}
      {photos.state === 'loading' && <p class="note" role="status">Loading photographs…</p>}
      {photos.state === 'error' && <Problem message={photos.error!} retry={photos.more} />}
      {photos.state === 'more' && (
        <div ref={sentinel} class="more">
          <button type="button" class="button quiet" onClick={photos.more}>Show more photographs</button>
        </div>
      )}
      {memories.state === 'more' && (
        <button type="button" class="button quiet" onClick={memories.more}>Show more written memories</button>
      )}
      {memories.state === 'error' && photos.state !== 'error' && <Problem message={memories.error!} retry={memories.more} />}
      {viewing && (
        <Viewer
          photos={viewing}
          startId={openId!}
          onMove={(id) => navigate(`/memories?photo=${encodeURIComponent(id)}`, { replace: true })}
          onClose={close}
          onChange={(p) => {
            photos.update(p);
            if (linked?.id === p.id) setLinked(p);
          }}
          onNearEnd={() => photos.state === 'more' && void photos.more()}
        />
      )}
    </Page>
  );
}

function Written({ items }: { items: Memory[] }) {
  return (
    <div class="written">
      {items.map((m) => (
        <article key={m.id}>
          <p>{m.text}</p>
          {m.by && <footer>{m.by}</footer>}
        </article>
      ))}
    </div>
  );
}
