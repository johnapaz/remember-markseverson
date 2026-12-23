import { useEffect, useRef, useState } from 'preact/hooks';
import { content } from '../content.ts';
import { data } from '../data/index.ts';
import { explain, type Photo, type ReactionType } from '../data/types.ts';
import { useTitle } from '../lib/hooks.ts';
import { useRoute } from '../lib/router.tsx';
import { SlideshowEngine, type EngineState, type Slide } from '../lib/slideshow-engine.ts';
import { describe } from '../ui/viewer.tsx';

const FADE = 1800;

/**
 * Address options: ?reactions=0 hides live reactions, ?invite=15 adds a "share a photo" slide with a
 * QR code after every 15 slides.
 */
export function Slideshow() {
  useTitle('Slideshow');
  const { query } = useRoute();
  const [state, setState] = useState<EngineState | null>(null);
  const [layers, setLayers] = useState<Slide[]>([]);
  const [controls, setControls] = useState(false);
  const [showReactions, setShowReactions] = useState(query.get('reactions') !== '0');
  const [burst, setBurst] = useState<{ key: number; photoId: string; type: ReactionType }[]>([]);
  const engine = useRef<SlideshowEngine | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const hideControls = useRef(0);
  const touch = matchMedia('(pointer: coarse)').matches;
  const [photoActions, setPhotoActions] = useState<Record<string, Photo['mine']>>({});
  const [busyPhoto, setBusyPhoto] = useState<string | null>(null);
  const inFlight = useRef(false);
  const [feedback, setFeedback] = useState<{ id: string; message: string } | null>(null);

  useEffect(() => {
    let key = 0;
    const e = new SlideshowEngine({
      api: data(),
      inviteEvery: Math.max(0, Number(query.get('invite')) || 0),
      onState: setState,
      onReactions: (list) => {
        const items = list.slice(-6).map((r) => ({ ...r, key: ++key }));
        setBurst((old) => [...old, ...items].slice(-12));
        setTimeout(() => setBurst((old) => old.filter((b) => !items.includes(b as (typeof items)[number]))), 5000);
      },
    });
    engine.current = e;
    e.start();
    return () => e.stop();
  }, []);

  // The outgoing slide stays underneath until the new one has faded in over it.
  const slide = state?.slide ?? null;
  useEffect(() => {
    if (!slide) {
      setLayers([]);
      return;
    }
    setLayers((old) => [...old.filter((l) => l.key !== slide.key).slice(-1), slide]);
    const done = setTimeout(() => setLayers([slide]), FADE + 200);
    return () => clearTimeout(done);
  }, [slide?.key]);

  // Keeps the television or laptop from going to sleep.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const hold = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        lock = await navigator.wakeLock?.request('screen');
      } catch {
        /* the device's own sleep setting applies */
      }
    };
    void hold();
    document.addEventListener('visibilitychange', hold);
    return () => {
      document.removeEventListener('visibilitychange', hold);
      void lock?.release();
    };
  }, []);

  const reveal = () => {
    setControls(true);
    clearTimeout(hideControls.current);
    hideControls.current = window.setTimeout(() => {
      if (root.current?.querySelector('.show-controls :focus-visible')) reveal();
      else setControls(false);
    }, 3500);
  };

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else root.current?.requestFullscreen?.().catch(() => {});
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const onButton = (e.target as Element).closest?.('button');
      if (e.key === 'ArrowRight') engine.current?.next();
      else if (e.key === 'ArrowLeft') engine.current?.previous();
      else if (e.key === ' ' && !onButton) {
        engine.current?.togglePause();
        reveal();
      } else if (e.key.toLowerCase() === 'f') fullscreen();
      else if (e.key.toLowerCase() === 'r') setShowReactions((v) => !v);
      else if (e.key.toLowerCase() === 'h') engine.current?.hideHere();
      else {
        reveal();
        return;
      }
      e.preventDefault();
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, []);

  const current = burst.filter((b) => b.photoId === slide?.id);
  const currentPhoto = slide?.kind === 'photo' ? slide.photo : null;
  const mine = currentPhoto ? (photoActions[currentPhoto.id] ?? currentPhoto.mine) : null;

  // Capture the exact photo at the moment of the tap, even if the slideshow advances during the request.
  async function act(photo: Photo, action: ReactionType | 'removal') {
    if (inFlight.current) return;
    inFlight.current = true;
    const prev = photoActions[photo.id] ?? photo.mine;
    const on = !prev[action];
    setBusyPhoto(photo.id);
    setFeedback(null);
    try {
      let next: Photo['mine'];
      if (action === 'removal') {
        if (on) await data().requestRemoval(photo.id);
        else await data().cancelRemoval(photo.id);
        next = { ...prev, removal: on };
      } else {
        next = (await data().react(photo.id, action, on)).mine;
      }
      setPhotoActions((old) => ({ ...old, [photo.id]: next }));
      setFeedback({ id: photo.id, message: action === 'removal'
        ? (on ? 'Removal requested privately.' : 'Removal request withdrawn.')
        : (on ? (action === 'love' ? 'Heart sent.' : 'Tear sent.') : 'Reaction removed.') });
    } catch (e) {
      setFeedback({ id: photo.id, message: explain(e) });
    } finally {
      inFlight.current = false;
      setBusyPhoto(null);
    }
  }

  return (
    <main ref={root} class={controls ? 'show show-awake' : 'show'} onPointerMove={(e) => e.movementX || e.movementY ? reveal() : undefined} onPointerDown={reveal} onDblClick={(e) => { if (!(e.target as Element).closest('button')) fullscreen(); }}>
      <h1 class="sr">Slideshow in memory of {content.name}</h1>
      {!layers.length && (
        <div class="show-rest">
          <p class="show-name">{content.name}</p>
          {state && !state.count && state.online && <p>Share a photograph at {content.site}/share</p>}
        </div>
      )}
      {layers.map((l) => (
        <SlideView key={l.key} slide={l} />
      ))}
      {showReactions && (
        <div class="show-reactions" aria-hidden="true">
          {current.map((b, i) => (
            <span key={b.key} style={{ right: `${(i % 4) * 5}vmin` }}>{b.type === 'love' ? '❤️' : '😢'}</span>
          ))}
        </div>
      )}
      <div class={`show-controls${touch ? ' show-touch' : ''}`}>
        <div class="show-playback" inert={!controls}>
          <button type="button" onClick={() => engine.current?.previous()}>Back</button>
          <button type="button" onClick={() => engine.current?.togglePause()}>{state?.paused ? 'Play' : 'Pause'}</button>
          <button type="button" onClick={() => engine.current?.next()}>Next</button>
          {document.fullscreenEnabled && <button type="button" onClick={fullscreen}>Fullscreen</button>}
          <button type="button" onClick={() => setShowReactions((v) => !v)} aria-pressed={showReactions}>Show reactions</button>
          <button type="button" onClick={() => engine.current?.hideHere()}>Hide on this device</button>
          {state && !state.online && <span role="status">No connection. Showing what has already loaded.</span>}
        </div>
        {currentPhoto && mine && (
          <div class="show-photo-actions" inert={!touch && !controls} aria-label="React to this photo">
            <button type="button" aria-pressed={mine.love} disabled={busyPhoto !== null} onClick={() => void act(currentPhoto, 'love')}>❤️ Love</button>
            <button type="button" aria-pressed={mine.moved} disabled={busyPhoto !== null} onClick={() => void act(currentPhoto, 'moved')}>😢 Moved</button>
            <button type="button" aria-pressed={mine.removal} disabled={busyPhoto !== null} onClick={() => void act(currentPhoto, 'removal')}>❌ {mine.removal ? 'Undo request' : 'Remove?'}</button>
            <span class="show-action-status" role="status">{feedback?.id === currentPhoto.id ? feedback.message : ''}</span>
          </div>
        )}
      </div>
    </main>
  );
}

function SlideView({ slide }: { slide: Slide }) {
  const quick = slide.quick ? ' quick' : '';
  if (slide.kind === 'invite')
    return (
      <section class={`slide slide-invite${quick}`}>
        <img src={`${import.meta.env.BASE_URL}qr-share.svg`} alt="QR code" />
        <div>
          <p class="slide-big">Do you have a photograph of {content.firstName}?</p>
          <p>Point your phone’s camera at the code, or go to {content.site}/share</p>
        </div>
      </section>
    );
  if (slide.kind === 'memory')
    return (
      <section class={`slide slide-memory${quick}`}>
        <Words text={slide.words} by={slide.by} more={slide.more} />
      </section>
    );
  const { photo } = slide;
  return (
    <section class={`slide slide-photo${slide.words ? ' with-words' : ''}${quick}`}>
      <div class="slide-back" style={{ backgroundImage: `url("${photo.thumbUrl}")` }} />
      <div class="slide-frame">
        <img src={photo.url} alt={describe(photo)} />
      </div>
      {slide.words ? (
        <Words text={slide.words} by={photo.by} more={slide.more} />
      ) : (
        (photo.caption || photo.by) && (
          <p class="slide-caption">
            {photo.caption}
            {photo.by && <span>Shared by {photo.by}</span>}
          </p>
        )
      )}
    </section>
  );
}

function Words({ text, by, more }: { text: string; by?: string; more?: boolean }) {
  return (
    <div class={text.length < 110 ? 'words words-short' : 'words'}>
      <p>{text}</p>
      {(by || more) && (
        <footer>
          {by}
          {more && <div>The rest is at {content.site}/memories</div>}
        </footer>
      )}
    </div>
  );
}
