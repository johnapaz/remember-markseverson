import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { content } from '../content.ts';
import { data } from '../data/index.ts';
import { DataError, explain } from '../data/types.ts';
import { store } from '../lib/id.ts';
import { Page } from './shell.tsx';

/** Photographs and memories are for people who were given the event code, on a card or in a link. */
export function GuestGate({ children }: { children: ComponentChildren }) {
  const [state, setState] = useState<'checking' | 'ok' | 'code' | 'holding'>(data().local ? 'ok' : 'checking');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (state !== 'checking') return;
    data().access().then(setState, (e) => {
      // With no answer, let the page itself explain, or carry on from what it already has.
      setState(e instanceof DataError && !store.get('rm.eventCode') && e.code !== 'offline' ? 'code' : 'ok');
    });
  }, []);

  if (state === 'ok') return <>{children}</>;
  if (state === 'checking') return null;
  if (state === 'holding')
    return (
      <Page title="Not open yet">
        <p class="note">This page opens closer to the service. Please come back then.</p>
      </Page>
    );
  return (
    <Page title="Enter the code" lead={`These pages are for ${content.firstName}’s family and friends. The code is on the card or in the message you were given.`}>
      <form
        class="form"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (!code.trim()) return setError('Enter the code first.');
          setBusy(true);
          setError(null);
          try {
            if (await data().enter(code)) setState('ok');
            else setError('That code didn’t work. Check it and try again.');
          } catch (err) {
            setError(explain(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div class="field">
          <label for="code">Code</label>
          <input id="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck={false} value={code} onInput={(e) => setCode(e.currentTarget.value)} />
        </div>
        {error && <p class="form-error" role="alert">{error}</p>}
        <button type="submit" class="button big" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
      </form>
    </Page>
  );
}
