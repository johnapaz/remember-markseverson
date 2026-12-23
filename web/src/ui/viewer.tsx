import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { explain, type Photo, type ReactionType } from '../data/types.ts';

interface Props {
  photos: Photo[];
  startId: string;
  onMove: (id: string) => void;
  onClose: () => void;
  onChange: (photo: Photo) => void;
  onNearEnd?: () => void;
}

/** Fullscreen photographs. Swiping is the browser's own scrolling, so it feels right on every phone. */
export function Viewer({ photos, startId, onMove, onClose, onChange, onNearEnd }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(() => Math.max(0, photos.findIndex((p) => p.id === startId)));
  const current = useRef(index);
  const photo = photos[Math.min(index, photos.length - 1)]!;

  const place = (i: number, smooth = false) => {
    const el = strip.current;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el?.scrollTo({ left: i * el.clientWidth, behavior: smooth && !calm ? 'smooth' : 'instant' });
  };

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    place(current.current);
    document.documentElement.classList.add('locked');
    const resized = new ResizeObserver(() => place(current.current));
    resized.observe(strip.current!);
    return () => {
      resized.disconnect();
      document.documentElement.classList.remove('locked');
      if (el.open) el.close();
    };
  }, []);

  const scrolled = () => {
    const el = strip.current!;
    const i = Math.min(photos.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth)));
    if (i === current.current || !Number.isFinite(i)) return;
    current.current = i;
    setIndex(i);
    onMove(photos[i]!.id);
    if (i >= photos.length - 6) onNearEnd?.();
  };

  const go = (step: number) => {
    const next = current.current + step;
    if (next >= 0 && next < photos.length) place(next, true);
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if ((e.target as Element).closest?.('textarea')) return;
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, [photos.length]);

  return (
    <dialog
      ref={dialog}
      class="viewer"
      aria-label={`Photograph ${index + 1} of ${photos.length}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div class="viewer-strip" ref={strip} onScroll={scrolled}>
        {photos.map((p, i) => (
          <div class="viewer-slot" key={p.id} aria-hidden={i !== index}>
            {Math.abs(i - index) <= 2 && (
              <img
                src={p.url}
                alt={describe(p)}
                width={p.width}
                height={p.height}
                style={{ backgroundImage: `url("${p.thumbUrl}")` }}
                draggable={false}
              />
            )}
          </div>
        ))}
      </div>
      <button type="button" class="viewer-close" autofocus onClick={onClose} aria-label="Close photograph">
        <Cross />
      </button>
      {index > 0 && (
        <button type="button" class="viewer-step back" onClick={() => go(-1)} aria-label="Previous photograph">
          <Chevron />
        </button>
      )}
      {index < photos.length - 1 && (
        <button type="button" class="viewer-step" onClick={() => go(1)} aria-label="Next photograph">
          <Chevron />
        </button>
      )}
      <PhotoPanel key={photo.id} photo={photo} onChange={onChange} />
    </dialog>
  );
}

export function describe(p: Photo): string {
  return p.caption ?? (p.by ? `Photograph shared by ${p.by}` : 'Photograph of Mark or someone close to him');
}

function PhotoPanel({ photo, onChange }: { photo: Photo; onChange: (p: Photo) => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');

  async function react(type: ReactionType) {
    const on = !photo.mine[type];
    const before = photo;
    setError(null);
    onChange({ ...photo, [type]: Math.max(0, photo[type] + (on ? 1 : -1)), mine: { ...photo.mine, [type]: on } });
    try {
      onChange(await data().react(photo.id, type, on));
    } catch (e) {
      onChange(before);
      setError(explain(e));
    }
  }

  async function removal(on: boolean) {
    setBusy(true);
    setError(null);
    try {
      if (on) await data().requestRemoval(photo.id, reason.trim() || undefined);
      else await data().cancelRemoval(photo.id);
      onChange({ ...photo, mine: { ...photo.mine, removal: on } });
      setAsking(false);
      setSaid(on ? 'Removal requested.' : 'Removal request withdrawn.');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="viewer-panel">
      {(photo.caption || photo.story || photo.by) && (
        <div class="viewer-words" tabIndex={photo.story ? 0 : undefined}>
          {photo.caption && <p class="viewer-caption">{photo.caption}</p>}
          {photo.story && <p class="viewer-story">{photo.story}</p>}
          {photo.by && <p class="viewer-by">Shared by {photo.by}</p>}
        </div>
      )}
      {asking ? (
        <form
          class="removal"
          onSubmit={(e) => {
            e.preventDefault();
            void removal(true);
          }}
        >
          <p id="removal-title">
            <strong>Ask for this photograph to be taken down?</strong> Only the people looking after this site will see
            your request.
          </p>
          <label>
            Reason, if you’d like to give one
            <textarea rows={2} maxLength={500} value={reason} onInput={(e) => setReason(e.currentTarget.value)} />
          </label>
          <div class="row">
            <button type="submit" class="button light" disabled={busy}>
              Request removal
            </button>
            <button type="button" class="button ghost" onClick={() => setAsking(false)}>
              Never mind
            </button>
          </div>
        </form>
      ) : (
        <div class="reactions">
          <button type="button" aria-pressed={photo.mine.love} onClick={() => react('love')}>
            <span aria-hidden="true">❤️</span> Love {photo.love > 0 && <b>{photo.love}</b>}
          </button>
          <button type="button" aria-pressed={photo.mine.moved} onClick={() => react('moved')}>
            <span aria-hidden="true">😢</span> Moved {photo.moved > 0 && <b>{photo.moved}</b>}
          </button>
          {photo.mine.removal ? (
            <button type="button" class="apart" disabled={busy} onClick={() => removal(false)}>
              Undo removal request
            </button>
          ) : (
            <button type="button" class="apart" onClick={() => setAsking(true)}>
              <span aria-hidden="true">❌</span> Request removal
            </button>
          )}
        </div>
      )}
      <p class="viewer-status" role="status">
        {error ?? said}
      </p>
    </div>
  );
}

export const Cross = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
  </svg>
);
const Chevron = () => (
  <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
    <path d="M9 4l8 8-8 8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);
