import { useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { explain, type Memory } from '../data/types.ts';
import { useLoad, usePages } from '../lib/hooks.ts';
import { newId, store } from '../lib/id.ts';
import { Page, Problem } from '../ui/shell.tsx';

export function Guestbook() {
  const settings = useLoad(() => data().settings());
  const [name, setName] = useState(store.get('name') ?? '');
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const id = useRef(newId());
  const text = useRef<HTMLTextAreaElement>(null);
  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    if (!message.trim()) { setError('Write a message before signing.'); text.current?.focus(); return; }
    setBusy(true); setError(null); setSent('');
    try {
      const result = await data().addMemory({ clientId: id.current, text: message.trim(), by: name.trim() || undefined });
      store.set('name', name.trim());
      id.current = newId();
      setMessage('');
      setSent(result.live ? 'Thank you. Your message is in the guest book and may appear in the slideshow.' : 'Thank you. Your message will appear after the organizer approves it.');
      setRevision(n => n + 1);
    } catch (e) { setError(explain(e)); }
    finally { setBusy(false); }
  }
  return <Page title="Guest book" lead="Leave a memory, a message for Mark’s family, or a few words of love.">
    <div class="guestbook">
      {settings.value?.submissionsPaused ? <p class="note">New messages are paused for the moment.</p> :
        <form class="form" onSubmit={submit}>
          <div class="field"><label for="guest-name">Your name <span class="optional">(optional)</span></label><input id="guest-name" type="text" autoComplete="name" maxLength={80} value={name} onInput={e => setName(e.currentTarget.value)} /></div>
          <div class="field"><label for="guest-message">Your message</label><textarea id="guest-message" ref={text} rows={6} maxLength={4000} value={message} onInput={e => setMessage(e.currentTarget.value)} required /></div>
          <p class="hint">Your name and message may appear in the guest book and at the memorial.</p>
          {error && <p class="form-error" role="alert">{error}</p>}
          <button type="submit" class="button big" disabled={busy}>{busy ? 'Signing…' : 'Sign the guest book'}</button>
          <p class="added" role="status">{sent}</p>
        </form>}
      <GuestbookEntries key={revision} />
    </div>
  </Page>;
}

function GuestbookEntries() {
  const entries = usePages<Memory>(cursor => data().memories(cursor));
  return <section class="guestbook-entries" aria-labelledby="guestbook-entries">
    <h2 id="guestbook-entries">Messages for Mark</h2>
    {entries.state === 'done' && !entries.items.length && <p class="note">Be the first to leave a message.</p>}
    <div class="written">{entries.items.map(entry => <article key={entry.id}><p>{entry.text}</p><footer>{entry.by || 'Anonymous'}</footer></article>)}</div>
    {entries.state === 'loading' && <p role="status" class="note">Loading messages…</p>}
    {entries.state === 'error' && <Problem message={entries.error!} retry={entries.more} />}
    {entries.state === 'more' && <button class="button quiet" type="button" onClick={entries.more}>Show more messages</button>}
  </section>;
}
