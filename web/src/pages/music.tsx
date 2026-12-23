import { useEffect, useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { explain, type Song } from '../data/types.ts';
import { useLoad, usePages } from '../lib/hooks.ts';
import { newId, store } from '../lib/id.ts';
import { musicService } from '../lib/links.ts';
import { Page, Problem } from '../ui/shell.tsx';

const BLANK = { title: '', artist: '', link: '', story: '' };

export function Music() {
  const songs = usePages<Song>((c) => data().songs(c));
  const settings = useLoad(() => data().settings());
  const [form, setForm] = useState(BLANK);
  const [by, setBy] = useState(store.get('name') ?? '');
  const [error, setError] = useState<{ field?: 'title' | 'link'; text: string } | null>(null);
  const [lookupStatus, setLookupStatus] = useState('');
  const auto = useRef<{ title?: string; artist?: string }>({});
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const clientId = useRef(newId());
  const title = useRef<HTMLInputElement>(null);
  const link = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const service = musicService(form.link);
    let cancelled = false;
    if (!service) { setLookupStatus(''); return; }
    setLookupStatus('Looking up this song…');
    const timer = window.setTimeout(async () => {
      try {
        const meta = await data().lookupSong(service.url);
        if (cancelled) return;
        const previous = auto.current;
        setForm((f) => ({ ...f,
          title: !f.title || f.title === previous.title ? (meta.title || '') : f.title,
          artist: !f.artist || f.artist === previous.artist ? (meta.artist || '') : f.artist,
        }));
        auto.current = meta;
        setLookupStatus(meta.title || meta.artist ? 'Song found! Edit the details if needed.' : 'You can add this link as-is.');
      } catch {
        if (!cancelled) setLookupStatus('You can add this link as-is.');
      }
    }, 450);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [form.link]);

  const field = (key: keyof typeof BLANK) => ({
    id: key,
    value: form[key],
    onInput: (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
      const { value } = e.currentTarget;
      if (key === 'link') {
        const previous = auto.current;
        setForm((f) => ({ ...f, link: value, title: f.title === previous.title ? '' : f.title, artist: f.artist === previous.artist ? '' : f.artist }));
        auto.current = {};
      } else {
        if (key === 'title' || key === 'artist') auto.current = { ...auto.current, [key]: undefined };
        setForm((f) => ({ ...f, [key]: value }));
      }
      setAdded(null);
    },
  });

  async function send(e: Event) {
    e.preventDefault();
    if (busy) return;
    const clean = (v: string) => v.trim() || undefined;
    if (!clean(form.title) && !clean(form.artist) && !clean(form.link)) {
      setError({ field: 'title', text: 'Paste a song link, or add a title or artist.' });
      title.current?.focus();
      return;
    }
    const service = clean(form.link) ? musicService(form.link) : null;
    if (clean(form.link) && !service) {
      setError({ field: 'link', text: 'Use a link from Spotify, Apple Music or YouTube, or leave this empty.' });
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
      auto.current = {};
      setForm(BLANK);
      clientId.current = newId();
      setAdded(`${song.title ?? song.artist ?? 'Your song'} is on the list. Add another if you’d like.`);
      link.current?.focus();
    } catch (err) {
      setError({ text: explain(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="The Soundtrack of Mark’s Life" lead="What song makes you think of Mark?">
      <div class="music">
        {settings.value?.songsPaused ? (
          <p class="note">New suggestions are paused for the moment. Please come back a little later.</p>
        ) : (
          <form class="form" onSubmit={send} noValidate>
            <div class="field">
              <label for="link">Paste a song link</label>
              <input type="url" inputMode="url" placeholder="https://…" maxLength={500} ref={link} {...field('link')} aria-describedby={error?.field === 'link' ? 'music-error' : 'link-hint'} aria-invalid={error?.field === 'link'} />
              <p class="hint" id="link-hint">YouTube, YouTube Music, Spotify or Apple Music — we’ll fill in what we can.</p>
              <p class="hint" role="status">{lookupStatus}</p>
            </div>
            <div class="field">
              <label for="title">Song</label>
              <input type="text" maxLength={200} ref={title} {...field('title')} aria-describedby={error?.field === 'title' ? 'music-error' : 'song-hint'} aria-invalid={error?.field === 'title'} />
              <p class="hint" id="song-hint">Optional if you shared a link</p>
            </div>
            <div class="field">
              <label for="artist">Artist</label>
              <input type="text" maxLength={200} {...field('artist')} />
            </div>
            <div class="field">
              <label for="story">Why this one? <span class="optional">(optional)</span></label>
              <textarea rows={3} maxLength={2000} {...field('story')} />
            </div>
            <div class="field">
              <label for="by">Your name <span class="optional">(optional)</span></label>
              <input id="by" type="text" autocomplete="name" maxLength={80} value={by} onInput={(e) => setBy(e.currentTarget.value)} />
            </div>
            {error && <p class="form-error" id="music-error" role="alert">{error.text}</p>}
            <button type="submit" class="button big" disabled={busy}>{busy ? 'Adding…' : 'Add this song'}</button>
            <p class="added" role="status">{added}</p>
          </form>
        )}
        <section class="songs" aria-labelledby="songs-title">
          <h2 id="songs-title">Songs people chose</h2>
          {songs.state === 'done' && !songs.items.length && <p class="note">No songs yet. Start the list.</p>}
          <ul>
            {songs.items.slice().sort((a, b) => Number(b.id.startsWith('opening-song-')) - Number(a.id.startsWith('opening-song-')) || a.createdAt.localeCompare(b.createdAt)).map((s) => {
              const service = s.link ? musicService(s.link) : null;
              return (
                <li key={s.id}>
                  <h3>{s.title ?? s.artist ?? (service ? `Song on ${service.service}` : 'Song suggestion')}</h3>
                  {s.id.startsWith('opening-song-') && <p class="hint">Opening song</p>}
                  {s.title && s.artist && <p>{s.artist}</p>}
                  {s.story && <p class="song-story">{s.story}</p>}
                  {(s.by || service) && (
                    <p class="song-foot">
                      {s.by && <span>Chosen by {s.by}</span>}
                      {service && <a href={service.url} target="_blank" rel="noopener">Listen on {service.service}</a>}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          {songs.state === 'loading' && <p class="note" role="status">Loading songs…</p>}
          {songs.state === 'error' && <Problem message={songs.error!} retry={songs.more} />}
          {songs.state === 'more' && <button type="button" class="button quiet" onClick={songs.more}>Show more songs</button>}
        </section>
      </div>
    </Page>
  );
}
