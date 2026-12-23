import { useRef, useState } from 'preact/hooks';
import { newId, visitorId } from '../lib/id.ts';
import { Page } from '../ui/shell.tsx';

type Kind = 'message' | 'song';
type Result = { accepted?: boolean; error?: { message?: string } };

function JoinForm({ kind }: { kind: Kind }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const key = useRef(newId());
  const message = kind === 'message';

  async function submit(e: Event) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget as HTMLFormElement;
    const fields = new FormData(form);
    const get = (name: string) => String(fields.get(name) || '').trim();
    if (message ? !get('message') : !get('title') && !get('artist') && !get('url')) {
      setError(message ? 'Please write a message.' : 'Please paste a music link or enter a song title.');
      return;
    }
    setBusy(true);
    setError('');
    setSent(false);
    try {
      const body = message
        ? { kind, name: get('name'), message: get('message') }
        : { kind, name: get('name'), title: get('title'), artist: get('artist'), url: get('url'), story: get('story') };
      const response = await fetch('/api/v1/public/join', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Visitor-Id': visitorId(), 'Idempotency-Key': key.current },
        body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
      });
      const result = await response.json().catch(() => ({})) as Result;
      if (!response.ok || !result.accepted) throw new Error(result.error?.message || 'We couldn’t receive your submission. Please try again.');
      key.current = newId();
      form.reset();
      setSent(true);
    } catch (err) {
      setError(err instanceof Error && err.name !== 'TimeoutError' ? err.message : 'We couldn’t confirm your submission. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <section aria-labelledby={kind + '-title'}>
    <h2 id={kind + '-title'}>{message ? 'Sign the guestbook' : 'Share a song'}</h2>
    <form class="form" onSubmit={submit}>
      <fieldset disabled={busy} style={{ border: 'none', padding: 0, margin: 0, minWidth: 0 }}>
        <div class="field"><label for={kind + '-name'}>Your name <span class="optional">(optional)</span></label><input id={kind + '-name'} name="name" autocomplete="name" maxLength={80} /></div>
        {message ? <div class="field"><label for="join-message">Your message</label><textarea id="join-message" name="message" rows={5} maxLength={4000} required /></div> : <>
          <div class="field"><label for="join-url">Paste a music link</label><input id="join-url" name="url" type="url" inputMode="url" maxLength={500} placeholder="YouTube, Spotify or Apple Music" /><p class="hint">A link is enough. Or enter the song below.</p></div>
          <div class="field"><label for="join-song">Song title <span class="optional">(optional)</span></label><input id="join-song" name="title" maxLength={200} /></div>
          <div class="field"><label for="join-artist">Artist <span class="optional">(optional)</span></label><input id="join-artist" name="artist" maxLength={200} /></div>
          <div class="field"><label for="join-story">Why this song? <span class="optional">(optional)</span></label><textarea id="join-story" name="story" rows={3} maxLength={2000} /></div>
        </>}
        {error && <p class="form-error" role="alert">{error}</p>}
        <button type="submit" class="button big" disabled={busy}>{busy ? 'Sending…' : message ? 'Sign the guestbook' : 'Add song'}</button>
      </fieldset>
      {sent && <p class="added" role="status">Thank you. Your {message ? 'message' : 'song'} has been received for review. You can share another if you’d like.</p>}
    </form>
  </section>;
}

export function Join() {
  return <Page title="Help us remember" lead="You don’t have to have known Mark. Leave a message, or share a song that reminds you of someone you’ve loved and lost.">
    <p class="hint">No account or code needed. Submissions will be reviewed before appearing at the memorial.</p>
    <div class="guestbook"><JoinForm kind="message" /></div>
    <div class="music"><JoinForm kind="song" /></div>
  </Page>;
}
