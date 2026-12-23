import { useEffect, useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { explain, type Song } from '../data/types.ts';
import { useLoad, usePages } from '../lib/hooks.ts';
import { newId, store } from '../lib/id.ts';
import { musicService } from '../lib/links.ts';
import { Page, Problem } from '../ui/shell.tsx';
import { SongSearch } from './song-search.tsx';

const BLANK = { title: '', artist: '', link: '', story: '' };
type Lookup = 'idle' | 'loading' | 'found' | 'missing';

function SongRow({ song: s }: { song: Song }) {
  const service = s.link ? musicService(s.link) : null;
  const title = s.title || s.artist || (service ? 'Song on ' + service.service : 'Song suggestion');
  return <li class="track">
    <div class="track-main">
      <div class="track-icon" aria-hidden="true">♫</div>
      <div class="track-info">
        {s.id.startsWith('opening-song-') && <p class="opening-label">Opening song</p>}
        <h3>{service ? <a href={service.url} target="_blank" rel="noopener noreferrer">{title}</a> : title}</h3>
        {s.title && s.artist && <p class="track-artist">{s.artist}</p>}
        {s.by && <p class="track-by">Shared by {s.by}</p>}
      </div>
      {service && <a class="button track-play" href={service.url} target="_blank" rel="noopener noreferrer" aria-label={'Listen on ' + service.service + ': ' + title}>
        <span aria-hidden="true">▶</span> <span>Play<span class="track-platform">{' on ' + service.service}</span></span>
      </a>}
    </div>
    {s.story && <p class="song-story">{s.story}</p>}
  </li>;
}

export function Music() {
  const songs = usePages<Song>((c) => data().songs(c));
  const settings = useLoad(() => data().settings());
  const [form, setForm] = useState(BLANK);
  const [by, setBy] = useState(store.get('name') ?? '');
  const [error, setError] = useState<string | null>(null);
  const [lookup, setLookup] = useState<Lookup>('idle');
  const [attempt, setAttempt] = useState(0);
  const [manual, setManual] = useState(false);
  const [extra, setExtra] = useState(false);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const clientId = useRef(newId());
  const title = useRef<HTMLInputElement>(null);
  const link = useRef<HTMLInputElement>(null);
  const latest = useRef('');
  const manualFields = useRef({ title: false, artist: false });
  const service = musicService(form.link);

  useEffect(() => {
    const current = form.link;
    const source = musicService(current);
    if (!source) return;
    let cancelled = false;
    setLookup('loading');
    const timer = window.setTimeout(async () => {
      try {
        const meta = await data().lookupSong(source.url);
        if (cancelled || latest.current !== current) return;
        setForm((f) => ({ ...f,
          title: manualFields.current.title ? f.title : (meta.title || ''),
          artist: manualFields.current.artist ? f.artist : (meta.artist || ''),
        }));
        setLookup(meta.title || meta.artist ? 'found' : 'missing');
        if (!meta.title && !meta.artist) setManual(true);
      } catch {
        if (!cancelled && latest.current === current) { setLookup('missing'); setManual(true); }
      }
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [form.link, attempt]);

  const field = (key: keyof typeof BLANK) => ({
    id: key,
    value: form[key],
    onInput: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      const value = e.currentTarget.value;
      if (key === 'link') {
        if (latest.current.trim() && value !== latest.current) { manualFields.current = { title: false, artist: false }; setManual(false); }
        latest.current = value;
        setForm((f) => ({ ...f, link: value, title: manualFields.current.title ? f.title : '', artist: manualFields.current.artist ? f.artist : '' }));
        setLookup(musicService(value) ? 'loading' : 'idle');
      } else {
        if (key === 'title' || key === 'artist') manualFields.current[key] = true;
        setForm((f) => ({ ...f, [key]: value }));
      }
      setAdded(null);
      setError(null);
    },
  });

  async function send(e: Event) {
    e.preventDefault();
    if (busy || lookup === 'loading') return;
    const clean = (v: string) => v.trim() || undefined;
    if (!clean(form.title) && !clean(form.artist) && !clean(form.link)) {
      setError('Paste a song link, or enter the song name below.');
      link.current?.focus();
      return;
    }
    if (clean(form.link) && !service) {
      setError('Paste a link from Spotify, Apple Music or YouTube, or clear the link to enter a song by name.');
      link.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const song = await data().addSong({
        clientId: clientId.current, title: clean(form.title), artist: clean(form.artist), link: service?.url, by: clean(by), story: clean(form.story),
      });
      store.set('name', by.trim());
      songs.prepend(song);
      latest.current = '';
      manualFields.current = { title: false, artist: false };
      setForm(BLANK);
      setLookup('idle');
      setManual(false);
      setExtra(false);
      clientId.current = newId();
      setAdded((song.title || song.artist || 'Your song') + ' is on the list. Thank you!');
      link.current?.focus();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="Music for Mark" lead="Share a song that reminds you of Mark, or listen to the songs his friends and family have chosen.">
      <div class="music">
        {settings.value?.songsPaused ? (
          <p class="note">New suggestions are paused for the moment. Please come back a little later.</p>
        ) : (
          <div class="music-entry">
          <SongSearch onAdded={songs.prepend}/>
          <form class="form music-form" onSubmit={send} noValidate>
            <h2>Already have a song link?</h2>
            <div class="field">
              <label for="link">Paste a song link</label>
              <input type="url" inputMode="url" placeholder="https://…" maxLength={500} ref={link} {...field('link')} disabled={busy} aria-describedby="link-hint music-status" aria-invalid={!!form.link.trim() && !service} />
              <p class="hint" id="link-hint">Copy a song's link from YouTube, YouTube Music, Spotify or Apple Music.</p>
            </div>
            <div id="music-status" class="music-status" role="status" aria-live="polite">
              {lookup === 'loading' && <p>Finding the song…</p>}
              {lookup === 'found' && !manual && <div class="song-preview">
                <div class="track-icon" aria-hidden="true">♫</div>
                <div><strong>{form.title || 'Song found'}</strong>{form.artist && <p>{form.artist}</p>}<p class="hint">{service?.service}</p></div>
                <button type="button" class="button quiet compact" onClick={() => setManual(true)}>Edit</button>
              </div>}
              {lookup === 'missing' && <p>We couldn’t find the song details. You can add the link anyway, or fill them in below. <button type="button" class="button quiet compact" onClick={() => { setLookup('loading'); setAttempt((a) => a + 1); }}>Try again</button></p>}
              {lookup === 'found' && manual && <p>Song details found. You can edit them below.</p>}
            </div>
            {manual ? <div class="music-manual">
              <div class="field"><label for="title">Song title</label><input type="text" maxLength={200} ref={title} {...field('title')} disabled={busy}/></div>
              <div class="field"><label for="artist">Artist <span class="optional">(optional)</span></label><input type="text" maxLength={200} {...field('artist')} disabled={busy}/></div>
            </div> : lookup === 'idle' && <button type="button" class="music-disclosure" onClick={() => { setManual(true); requestAnimationFrame(() => title.current?.focus()); }}>Don’t have a link? Enter a song by name</button>}
            {extra ? <div class="music-manual">
              <div class="field"><label for="by">Your name <span class="optional">(optional)</span></label><input id="by" type="text" autocomplete="name" maxLength={80} value={by} disabled={busy} onInput={(e) => setBy(e.currentTarget.value)} /></div>
              <div class="field"><label for="story">Why this song? <span class="optional">(optional)</span></label><textarea rows={3} maxLength={2000} {...field('story')} disabled={busy}/></div>
            </div> : <button type="button" class="music-disclosure" onClick={() => setExtra(true)}>+ Add your name or a memory (optional)</button>}
            {error && <p class="form-error" role="alert">{error}</p>}
            <button type="submit" class="button big" disabled={busy || lookup === 'loading'}>{busy ? 'Adding…' : lookup === 'loading' ? 'Finding song…' : 'Add song'}</button>
            {added && <p class="added" role="status">{added}</p>}
            <a class="music-jump" href="#songs-title" onClick={(e) => { e.preventDefault(); document.getElementById('songs-title')?.scrollIntoView({ block: 'start' }); }}>See the songs ↓</a>
          </form>
          </div>
        )}
        <section class="songs" aria-labelledby="songs-title">
          <div class="songs-heading"><h2 id="songs-title">Mark’s soundtrack</h2><span class="hint">{songs.items.length ? songs.items.length + (songs.items.length === 1 ? ' song' : ' songs') : ''}</span></div>
          {songs.state === 'done' && !songs.items.length && <p class="note">No songs yet. Start the list with a favorite.</p>}
          <ul class="track-list">
            {songs.items.slice().sort((a, b) => Number(b.id.startsWith('opening-song-')) - Number(a.id.startsWith('opening-song-')) || a.createdAt.localeCompare(b.createdAt)).map((s) => <SongRow key={s.id} song={s}/>)}
          </ul>
          {songs.state === 'loading' && <p class="note" role="status">Loading songs…</p>}
          {songs.state === 'error' && <Problem message={songs.error!} retry={songs.more} />}
          {songs.state === 'more' && <button type="button" class="button quiet" onClick={songs.more}>Show more songs</button>}
        </section>
      </div>
    </Page>
  );
}
