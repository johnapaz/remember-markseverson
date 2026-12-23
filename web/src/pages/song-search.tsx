import { useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { explain, type Song, type TrackMatch } from '../data/types.ts';
import { newId, store } from '../lib/id.ts';

type Pick = TrackMatch & { clientId: string };
const limit = 10;
export function SongSearch({ onAdded }: { onAdded: (song: Song) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TrackMatch[]>([]);
  const [selected, setSelected] = useState<Pick[]>([]);
  const [by, setBy] = useState(store.get('name') ?? '');
  const [showName, setShowName] = useState(false);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const field = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  async function search(e: Event) {
    e.preventDefault();
    if (query.trim().length < 2 || searching || busy) return;
    const n = ++request.current;
    setSearching(true); setSearched(false); setResults([]); setError('');
    try {
      const rows = await data().searchSongs(query.trim());
      if (request.current === n) { setResults(rows); setSearched(true); }
    } catch {
      if (request.current === n) setError('Song search is unavailable right now. You can try again or paste a link below.');
    } finally { if (request.current === n) setSearching(false); }
  }
  function toggle(track: TrackMatch) {
    if (busy || saved.includes(track.id)) return;
    setError(''); setMessage('');
    setSelected((old) => old.some((p) => p.id === track.id) ? old.filter((p) => p.id !== track.id) : old.length < limit ? [...old, { ...track, clientId: newId() }] : old);
  }
  async function add() {
    if (busy || !selected.length) return;
    setBusy(true); setError(''); setMessage('');
    let count = 0;
    // Submit individually with a stable idempotency key. A partial failure leaves unsaved picks available to retry.
    for (const item of selected) {
      try {
        const song = await data().addSong({ clientId: item.clientId, title: item.title, artist: item.artist, link: item.link, by: by.trim() || undefined });
        onAdded(song);
        setSelected((old) => old.filter((p) => p.id !== item.id));
        setSaved((old) => [...old, item.id]);
        count++;
      } catch (err) {
        setError(explain(err) + ' Your remaining selections are still here. Try adding them again.');
        break;
      }
    }
    if (count) { store.set('name', by.trim()); setMessage(count === 1 ? '1 song added. Thank you!' : count + ' songs added. Thank you!'); }
    setBusy(false);
    field.current?.focus();
  }
  return <section class="song-search" aria-labelledby="search-heading">
    <h2 id="search-heading">Find songs</h2>
    <form class="song-search-form" onSubmit={search}>
      <label for="song-query">Song or artist</label>
      <div class="song-search-input">
        <input id="song-query" type="search" ref={field} placeholder="e.g. Tupac" value={query} maxLength={150} disabled={busy} onInput={(e) => {
          setQuery(e.currentTarget.value); request.current++; setSearching(false); setResults([]); setSearched(false); setError('');
        }} />
        <button type="submit" class="button" disabled={searching || busy || query.trim().length < 2}>{searching ? 'Searching…' : 'Search'}</button>
      </div>
    </form>
    {searching && <p role="status" class="hint">Looking for songs…</p>}
    {searched && !results.length && <p role="status" class="hint">No matches. Try a different spelling or add a link below.</p>}
    {!!results.length && <ul class="search-tracks" aria-label="Search results">{results.map((track) => {
      const picked = selected.some((p) => p.id === track.id);
      const added = saved.includes(track.id);
      return <li key={track.id}><button type="button" class={'search-track' + (picked ? ' picked' : '')} disabled={busy || added || (!picked && selected.length >= limit)} aria-pressed={picked} onClick={() => toggle(track)}>
        <span class="search-track-info"><strong>{track.title}</strong><span>{track.artist}{track.album ? ' · ' + track.album : ''}</span></span>
        <span class="search-check" aria-hidden="true">{added ? 'Added' : picked ? '✓' : '+'}</span>
      </button></li>;
    })}</ul>}
    {!!selected.length && <div class="song-selection">
      <h3>{selected.length} {selected.length === 1 ? 'song selected' : 'songs selected'}</h3>
      <ul>{selected.map((track) => <li key={track.id}><span>{track.title} · {track.artist}</span><button type="button" class="button quiet compact" disabled={busy} aria-label={'Remove ' + track.title} onClick={() => toggle(track)}>×</button></li>)}</ul>
      {selected.length === limit && <p class="hint">Add these 10 songs, then you can choose more.</p>}
      {showName ? <div class="field"><label for="search-name">Your name (optional)</label><input id="search-name" value={by} maxLength={80} autocomplete="name" disabled={busy} onInput={(e) => setBy(e.currentTarget.value)} /></div> : <button class="music-disclosure" type="button" onClick={() => setShowName(true)}>+ Add your name (optional)</button>}
      <button type="button" class="button big" disabled={busy} onClick={add}>{busy ? 'Adding…' : selected.length === 1 ? 'Add 1 song' : 'Add ' + selected.length + ' songs'}</button>
    </div>}
    {message && <p role="status" class="added">{message}</p>}
    {error && <p role="alert" class="form-error">{error}</p>}
  </section>;
}
