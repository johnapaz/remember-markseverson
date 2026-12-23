import { useEffect, useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { explain, type Decision, type Photo } from '../data/types.ts';
import { useTitle } from '../lib/hooks.ts';
import { navigate } from '../lib/router.tsx';
import { LocalNotice, Problem } from '../ui/shell.tsx';
import { Cross, describe } from '../ui/viewer.tsx';

const CHOICES: { decision: Decision; label: string; key: string; hint: string }[] = [
  { decision: 'aside', label: 'Set aside', key: 'ArrowLeft', hint: '←' },
  { decision: 'unsure', label: 'Not sure', key: 'ArrowDown', hint: '↓' },
  { decision: 'favorite', label: 'Favorite', key: 'ArrowUp', hint: '↑' },
  { decision: 'approve', label: 'Approve', key: 'ArrowRight', hint: '→' },
];
const EXIT: Record<Decision, string> = {
  approve: 'translate(130vw, 0) rotate(12deg)', aside: 'translate(-130vw, 0) rotate(-12deg)',
  favorite: 'translate(0, -130vh)', unsure: 'translate(0, 130vh)',
};

function choiceFor(dx: number, dy: number, reach: number): Decision | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < reach) return null;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'approve' : 'aside';
  return dy < 0 ? 'favorite' : 'unsure';
}

export function Review() {
  useTitle('Review photographs');
  const [access, setAccess] = useState<'checking' | 'in' | 'out'>('checking');
  const [error, setError] = useState<string | null>(null);
  const [queue, setQueue] = useState<Photo[]>([]);
  const [total, setTotal] = useState(0);
  const [at, setAt] = useState(0);
  const [before, setBefore] = useState(0);
  const [large, setLarge] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [said, setSaid] = useState('');
  const [leaving, setLeaving] = useState<{ photo: Photo; decision: Decision } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; dx: number; dy: number } | null>(null);
  const [hint, setHint] = useState<Decision | null>(null);
  const unsaved = useRef(new Map<string, Decision | null>());
  const saving = useRef(false);
  const retry = useRef(0);
  const fetching = useRef(false);
  const token = useRef<string | undefined>(undefined);

  const photo = queue[at];
  const place = useRef(0);
  place.current = at;
  const length = useRef(0);
  length.current = queue.length;

  async function enter() {
    setError(null);
    // The token arrives after the #, which browsers never send to a server, then leaves the address bar.
    token.current ??= new URLSearchParams(location.hash.slice(1)).get('t') ?? undefined;
    try {
      const session = await data().reviewSession(token.current);
      if (!session) return setAccess('out');
      if (token.current) navigate('/review', { replace: true });
      const q = await data().reviewQueue();
      setQueue(q.items);
      setTotal(q.items.length ? q.decided + q.remaining : q.decided);
      setBefore(q.decided);
      setAt(0);
      setAccess('in');
    } catch (e) {
      setError(explain(e));
    }
  }
  useEffect(() => {
    void enter();
    return () => clearTimeout(retry.current);
  }, []);

  /** Photographs come in small batches, reserved for this reviewer. Fetch the next batch early. */
  async function more() {
    if (fetching.current || unsaved.current.size) return;
    fetching.current = true;
    try {
      const q = await data().reviewQueue();
      setQueue((old) => {
        const seen = new Set(old.map((p) => p.id));
        const fresh = q.items.filter((p) => !seen.has(p.id));
        return fresh.length ? [...old, ...fresh] : old;
      });
      setTotal(q.items.length ? q.decided + q.remaining : q.decided);
      setBefore(q.decided - place.current);
    } catch {
      /* the next decision tries again */
    } finally {
      fetching.current = false;
    }
  }

  /** Decisions are saved in the background, so a weak signal never holds up the next photograph. */
  async function flush() {
    if (saving.current) return;
    saving.current = true;
    clearTimeout(retry.current);
    while (unsaved.current.size) {
      const [id, decision] = unsaved.current.entries().next().value!;
      try {
        await data().decide(id, decision);
        if (unsaved.current.get(id) === decision) unsaved.current.delete(id);
        setError(null);
      } catch (e) {
        setError(explain(e));
        retry.current = window.setTimeout(flush, 4000);
        break;
      } finally {
        setWaiting(unsaved.current.size);
      }
    }
    saving.current = false;
    if (!unsaved.current.size && length.current - place.current < 6) void more();
  }

  function decide(decision: Decision) {
    if (!photo) return;
    setLeaving({ photo, decision });
    setTimeout(() => setLeaving(null), 320);
    unsaved.current.set(photo.id, decision);
    setWaiting(unsaved.current.size);
    setSaid(CHOICES.find((c) => c.decision === decision)!.label);
    setHint(null);
    setAt((n) => n + 1);
    void flush();
  }

  function undo() {
    if (at === 0) return;
    const last = queue[at - 1]!;
    unsaved.current.set(last.id, null);
    setWaiting(unsaved.current.size);
    setLeaving(null);
    setAt(at - 1);
    setSaid('Undone');
    void flush();
  }

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (large || e.ctrlKey || e.metaKey) return;
      const choice = CHOICES.find((c) => c.key === e.key);
      if (choice) decide(choice.decision);
      else if (e.key.toLowerCase() === 'z' || e.key === 'Backspace') undo();
      else if (e.key === 'Enter' && !(e.target as Element).closest?.('button, a')) setLarge(!!photo);
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  });

  useEffect(() => {
    if (!waiting) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [waiting > 0]);

  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    d.dx = e.clientX - d.x;
    d.dy = e.clientY - d.y;
    card.current!.style.transform = `translate(${d.dx}px, ${d.dy}px) rotate(${d.dx / 40}deg)`;
    setHint(choiceFor(d.dx, d.dy, 60));
  };
  const drop = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    card.current!.style.transform = '';
    const choice = e.type === 'pointerup' ? choiceFor(d.dx, d.dy, 90) : null;
    setHint(null);
    if (choice) decide(choice);
    else if (e.type === 'pointerup' && Math.hypot(d.dx, d.dy) < 8) setLarge(true);
  };

  if (access !== 'in')
    return (
      <main class="gate">
        <h1>Review photographs</h1>
        {error ? <Problem message={error} retry={enter} /> : access === 'checking' ? <p role="status">Opening…</p> : (
          <p>This page opens from a private invitation. Use the link you were sent, or ask for a new one.</p>
        )}
      </main>
    );

  const decided = Math.max(0, before + at);
  return (
    <main class="review">
      <LocalNotice />
      <header class="review-top">
        <h1>Review photographs</h1>
        <p>{decided} of {Math.max(total, decided)}</p>
        <progress value={decided} max={Math.max(1, total)} aria-label="Photographs reviewed" />
      </header>
      <div class="review-stage">
        {queue[at + 1] && <div class="review-card under" key={`u${queue[at + 1]!.id}`}><img src={queue[at + 1]!.url} alt="" /></div>}
        {photo ? (
          <div
            key={photo.id}
            ref={card}
            class="review-card"
            onPointerDown={(e) => {
              if (drag.current || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
            }}
            onPointerMove={move}
            onPointerUp={drop}
            onPointerCancel={drop}
          >
            <img src={photo.url} alt={describe(photo)} draggable={false} />
            {hint && <strong class={`review-hint ${hint}`}>{CHOICES.find((c) => c.decision === hint)!.label}</strong>}
          </div>
        ) : (
          <div class="review-done">
            <h2>{decided ? 'That’s all of them. Thank you.' : 'Nothing to review yet.'}</h2>
            <p>{decided ? 'More may arrive. Check back any time with the same link.' : 'Photographs will appear here as they arrive.'}</p>
            <button type="button" class="button light" onClick={enter}>Check for more</button>
          </div>
        )}
        {leaving && (
          <div class="review-card gone" key={`g${leaving.photo.id}`} style={{ '--exit': EXIT[leaving.decision] }}>
            <img src={leaving.photo.url} alt="" />
          </div>
        )}
      </div>
      <p class="review-note" role="status">
        {error && waiting ? `${waiting} not saved yet. Trying again.` : said}
      </p>
      <div class="review-buttons">
        {CHOICES.map((c) => (
          <button key={c.decision} type="button" class={c.decision} disabled={!photo} onClick={() => decide(c.decision)}>
            <span aria-hidden="true">{c.hint}</span>
            {c.label}
          </button>
        ))}
      </div>
      <div class="review-extra">
        <button type="button" onClick={undo} disabled={at === 0}>Undo</button>
        <button type="button" onClick={() => setLarge(true)} disabled={!photo}>Enlarge</button>
      </div>
      {large && photo && <Enlarged photo={photo} onClose={() => setLarge(false)} />}
    </main>
  );
}

function Enlarged({ photo, onClose }: { photo: Photo; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog ref={dialog} class="enlarged" aria-label="Enlarged photograph" onClose={onClose} onClick={() => dialog.current!.close()}>
      <img src={photo.url} alt={describe(photo)} />
      <button type="button" class="viewer-close" aria-label="Close"><Cross /></button>
    </dialog>
  );
}
