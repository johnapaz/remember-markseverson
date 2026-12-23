import { useEffect, useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { DataError, explain, type PreparedPhoto } from '../data/types.ts';
import { useLoad } from '../lib/hooks.ts';
import { newId, store } from '../lib/id.ts';
import { preparePhoto } from '../lib/prepare-photo.ts';
import { Link } from '../lib/router.tsx';
import { Page } from '../ui/shell.tsx';
import { Cross } from '../ui/viewer.tsx';

interface Pick {
  key: string;
  name: string;
  state: 'preparing' | 'ready' | 'sending' | 'sent' | 'failed' | 'unreadable';
  progress: number;
  photo?: PreparedPhoto;
  preview?: string;
}

const TEXT_LIMIT = 4000;

export function Share() {
  const settings = useLoad(() => data().settings());
  const [picks, setPicks] = useState<Pick[]>([]);
  const [name, setName] = useState(store.get('name') ?? '');
  const [text, setText] = useState(store.get('draft') ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ photos: number; memory: boolean; live: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const result = useRef<HTMLHeadingElement>(null);
  const memoryId = useRef(newId());
  /** What already arrived in an earlier, partly failed attempt. */
  const arrived = useRef({ photos: 0, text: false, live: true });
  const queue = useRef<Promise<void>>(Promise.resolve());

  const change = (key: string, patch: Partial<Pick>) =>
    setPicks((all) => all.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);
  useEffect(() => {
    if (!sending) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [sending]);

  function choose(files: FileList | null) {
    setError(null);
    for (const file of Array.from(files ?? [])) {
      const key = newId();
      setPicks((all) => [...all, { key, name: file.name, state: 'preparing', progress: 0 }]);
      // One at a time: a phone can run out of memory opening many large photographs together.
      queue.current = queue.current.then(async () => {
        try {
          const photo = await preparePhoto(file);
          change(key, { state: 'ready', photo, preview: URL.createObjectURL(photo.thumb) });
        } catch {
          change(key, { state: 'unreadable' });
        }
      });
    }
    if (input.current) input.current.value = '';
  }

  function drop(pick: Pick) {
    if (pick.preview) URL.revokeObjectURL(pick.preview);
    setPicks((all) => all.filter((p) => p.key !== pick.key));
  }

  const preparing = picks.some((p) => p.state === 'preparing');
  const toSend = picks.filter((p) => p.photo && p.state !== 'sent');
  const words = text.trim();

  async function send(e: Event) {
    e.preventDefault();
    if (sending || preparing) return;
    if (!toSend.length && !words) {
      setError('Add a photograph or write a few words first.');
      return;
    }
    setSending(true);
    setError(null);
    const by = name.trim() || undefined;
    store.set('name', name.trim());
    let failure: unknown = null;

    for (const pick of toSend) {
      change(pick.key, { state: 'sending', progress: 0 });
      // The writing travels with the first photograph that arrives, and is shown beside it.
      const story = words && !arrived.current.text ? words : undefined;
      try {
        const { live } = await data().uploadPhoto({ ...pick.photo!, by, story }, (progress) => change(pick.key, { progress }));
        arrived.current.live &&= live;
        change(pick.key, { state: 'sent', progress: 1 });
        arrived.current.photos += 1;
        if (story) arrived.current.text = true;
      } catch (err) {
        failure = err;
        change(pick.key, { state: 'failed', progress: 0 });
        if (err instanceof DataError && ['offline', 'paused', 'not_open', 'rate_limited', 'unauthorized'].includes(err.code)) break;
      }
    }
    if (words && !arrived.current.text && !toSend.length) {
      try {
        const { live } = await data().addMemory({ clientId: memoryId.current, text: words, by });
        arrived.current.live &&= live;
        arrived.current.text = true;
      } catch (err) {
        failure = err;
      }
    }
    setSending(false);

    if (failure) {
      const sent = arrived.current.photos;
      setError(`${sent ? `${sent} of your photographs arrived. ` : ''}${explain(failure)} What you added is still here.`);
      return;
    }
    setDone({ photos: arrived.current.photos, memory: arrived.current.text, live: arrived.current.live });
    picks.forEach((p) => p.preview && URL.revokeObjectURL(p.preview));
    setPicks([]);
    setText('');
    store.remove('draft');
    arrived.current = { photos: 0, text: false, live: true };
    memoryId.current = newId();
    scrollTo(0, 0);
  }

  if (done) {
    const what = [
      done.photos === 1 ? 'your photograph' : done.photos > 1 ? `your ${done.photos} photographs` : '',
      done.memory ? 'your memory' : '',
    ].filter(Boolean).join(' and ');
    const plural = done.photos > 1 || (done.photos > 0 && done.memory);
    return (
      <Page title="Share">
        <section class="thanks">
          <h2 ref={result} tabIndex={-1}>Thank you. We have {what}.</h2>
          <p>
            {done.live
              ? `${plural ? 'They’re' : 'It’s'} on the site now and may appear in the slideshow within a few moments.`
              : `${plural ? 'They’ll' : 'It’ll'} appear once someone looking after the site has approved ${plural ? 'them' : 'it'}.`}
          </p>
          <div class="row">
            <button type="button" class="button" onClick={() => setDone(null)}>Share something else</button>
            <Link to="/memories" class="button quiet">See the photographs</Link>
          </div>
        </section>
      </Page>
    );
  }

  if (settings.value?.submissionsPaused)
    return (
      <Page title="Share">
        <p class="note">New photographs and memories are paused for the moment. Please come back a little later.</p>
        <Link to="/memories" class="button">See the photographs</Link>
      </Page>
    );

  const share = toSend.length + arrived.current.photos;
  const overall = share ? (arrived.current.photos + toSend.reduce((sum, p) => sum + p.progress, 0)) / share : 0;

  return (
    <Page title="Share" lead="Add photographs, write down a memory, or both. You don’t need an account.">
      <form class="form" onSubmit={send} noValidate>
        <fieldset disabled={sending}>
          <div class="field">
            <input
              ref={input}
              id="photos"
              class="file"
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => choose(e.currentTarget.files)}
            />
            <label for="photos" class={picks.length ? 'button quiet' : 'picker'}>
              {picks.length ? 'Add more photographs' : (
                <>
                  <strong>Choose photographs</strong>
                  <span>You can pick several at once</span>
                </>
              )}
            </label>
            {picks.length > 0 && (
              <ul class="picks">
                {picks.map((p, i) => (
                  <li key={p.key} class={`pick ${p.state}`}>
                    {p.preview ? <img src={p.preview} alt={`Photograph ${i + 1} to share`} /> : <span>{p.state === 'unreadable' ? 'This phone or browser can’t open this one' : 'Getting ready…'}</span>}
                    {p.state === 'sending' && <progress value={p.progress} aria-label={`Sending photograph ${i + 1}`} />}
                    {p.state === 'sent' && <em>Sent</em>}
                    {p.state === 'failed' && <em>Not sent yet</em>}
                    {!sending && p.state !== 'sent' && (
                      <button type="button" onClick={() => drop(p)} aria-label={`Take out photograph ${i + 1}`}>
                        <Cross />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div class="field">
            <label for="memory">A memory <span class="optional">(optional with photographs)</span></label>
            {arrived.current.text && <p class="hint">Your memory has already been saved. Retrying will send only the remaining photos.</p>}
            <textarea readOnly={arrived.current.text} id="memory" rows={6} maxLength={TEXT_LIMIT} value={text} onInput={(e) => {
              setText(e.currentTarget.value);
              store.set('draft', e.currentTarget.value); // Written at once, in case the phone closes the page.
            }} />
            {text.length > TEXT_LIMIT - 400 && <p class="hint">{TEXT_LIMIT - text.length} characters left</p>}
          </div>
          <div class="field">
            <label for="name">Your name <span class="optional">(optional)</span></label>
            <input id="name" type="text" autocomplete="name" maxLength={80} value={name} onInput={(e) => setName(e.currentTarget.value)} />
          </div>
        </fieldset>
        <p class="public">
          What you share can be seen by anyone with this site’s address, and may appear on the screen at the service right away.
        </p>
        {error && <p class="form-error" role="alert">{error}</p>}
        <button type="submit" class="button big" disabled={sending || preparing}>
          {sending ? 'Sharing…' : preparing ? 'Getting photographs ready…' : 'Share'}
        </button>
        {sending && share > 0 && (
          <div class="overall">
            <progress value={overall} aria-label="Sending" />
            <p role="status">Keep this page open. {picks.filter((p) => p.state === 'sent').length} of {share} sent</p>
          </div>
        )}
      </form>
    </Page>
  );
}
