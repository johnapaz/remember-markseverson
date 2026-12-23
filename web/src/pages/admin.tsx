import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { data } from '../data/index.ts';
import { DataError, explain, type AdminItem, type NowShowing, type RemovalRequest, type Settings, type SettingsPatch } from '../data/types.ts';
import { useTitle, useLoad } from '../lib/hooks.ts';
import { musicService, safeUrl } from '../lib/links.ts';
import { Link } from '../lib/router.tsx';
import { LocalNotice, Problem } from '../ui/shell.tsx';
import { describe } from '../ui/viewer.tsx';

const TABS = ['On screen', 'Removal requests', 'Contributions', 'Music', 'Analytics', 'Settings'] as const;
type Tab = (typeof TABS)[number];
const FILTERS = ['Everything', 'Waiting for approval', 'From guests', 'Written', 'Favorites', 'Taken down', 'Set aside by reviewers'] as const;

export function Admin() {
  useTitle('Admin');
  const [access, setAccess] = useState<'checking' | 'in' | 'out'>('checking');
  const [error, setError] = useState<string | null>(null);

  const enter = async () => {
    setError(null);
    try {
      setAccess((await data().adminSession()) ? 'in' : 'out');
    } catch (e) {
      setError(explain(e));
    }
  };
  useEffect(() => void enter(), []);

  if (access === 'in') return <Dashboard onSignedOut={() => setAccess('out')} />;
  return (
    <main class="gate">
      <h1>Admin</h1>
      {error && <Problem message={error} retry={enter} />}
      {!error && access === 'checking' && <p role="status">Opening…</p>}
      {!error && access === 'out' && (
        <>
          <p>You need to sign in. Reloading this page opens the sign-in screen.</p>
          <div class="row">
            <button class="button" type="button" onClick={() => location.reload()}>Sign in</button>
          </div>
        </>
      )}
    </main>
  );
}

function Dashboard({ onSignedOut }: { onSignedOut: () => void }) {
  const [tab, setTab] = useState<Tab>('On screen');
  const [items, setItems] = useState<AdminItem[] | null>(null);
  const [requests, setRequests] = useState<RemovalRequest[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [now, setNow] = useState<NowShowing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('Everything');
  const [limit, setLimit] = useState(48);
  /** Counts local changes, so a slower background refresh can't overwrite a newer one. */
  const edits = useRef(0);

  const failed = (e: unknown) => {
    if (e instanceof DataError && e.code === 'unauthorized') onSignedOut();
    else setError(explain(e));
  };

  const loading = useRef(false);
  const refresh = async () => {
    if (loading.current) return;
    loading.current = true;
    const started = edits.current;
    try {
      const [i, s, n] = await Promise.all([data().adminItems(), data().adminSettings(), data().nowShowing()]);
      const r = await data().removalRequests();
      if (started !== edits.current) return;
      setItems(i);
      setRequests(r);
      setSettings(s);
      setNow(n);
      setError(null);
    } catch (e) {
      failed(e);
    } finally {
      loading.current = false;
    }
  };
  useEffect(() => {
    void refresh();
    const t = setInterval(() => document.visibilityState === 'visible' && void refresh(), 4000);
    return () => clearInterval(t);
  }, []);

  const act = async (work: () => Promise<unknown>, message: string) => {
    edits.current += 1;
    setError(null);
    try {
      await work();
      setSaid(message);
    } catch (e) {
      failed(e);
    }
    edits.current += 1;
    while (loading.current) await new Promise((r) => setTimeout(r, 50));
    await refresh();
  };
  const hide = (i: AdminItem, hidden: boolean) =>
    act(() => data().setHidden(i, hidden), hidden ? 'Taken down from the site and the slideshow.' : 'Back on the site.');
  const save = (patch: SettingsPatch, message: string) => act(() => data().updateSettings(patch), message);

  if (!items || !settings)
    return <main class="gate"><h1>Admin</h1>{error ? <Problem message={error} retry={refresh} /> : <p role="status">Loading…</p>}</main>;

  const visual = items.filter((i) => i.kind !== 'song');
  const songs = items.filter((i) => i.kind === 'song').sort((a, b) => Number(b.id.startsWith('opening-song-')) - Number(a.id.startsWith('opening-song-')) || a.createdAt.localeCompare(b.createdAt));
  const showing = now && Date.now() - Date.parse(now.at) < 600000 ? visual.find((i) => i.id === now.id && !i.hidden) : undefined;
  const open = requests.filter((r) => !r.item.hidden);
  const waiting = visual.filter((i) => i.pending && !i.hidden && i.contributed);
  const shown = visual.filter((i) => {
    switch (filter) {
      case 'Waiting for approval': return !!i.pending && !i.hidden;
      case 'From guests': return !!i.contributed;
      case 'Written': return i.kind === 'memory' || !!i.photo?.story;
      case 'Favorites': return !!i.photo?.favorite;
      case 'Taken down': return i.hidden;
      case 'Set aside by reviewers': return !!i.setAside;
      default: return true;
    }
  });

  const card = (i: AdminItem, extra?: ComponentChildren) => (
    <Item key={i.id} item={i}>
      {extra}
      {i.pending && !i.hidden && (
        <button type="button" class="button" onClick={() => act(() => data().publish(i), 'Published.')}>Publish</button>
      )}
      <button type="button" class={i.hidden || i.pending ? 'button quiet' : 'button stop'} onClick={() => hide(i, !i.hidden)}>
        {i.hidden ? 'Restore' : i.pending ? 'Don’t show' : 'Take down'}
      </button>
      {i.photo && i.canFavorite && !i.hidden && (
        <button type="button" class="button quiet" aria-pressed={i.photo.favorite} onClick={() => act(() => data().setFavorite(i.id, !i.photo!.favorite), i.photo!.favorite ? 'No longer a favorite.' : 'Marked as a favorite.')}>
          {i.photo.favorite ? '★ Favorite' : '☆ Favorite'}
        </button>
      )}
      {i.photo && settings.canSet.hero && !i.hidden && !i.pending && settings.hero?.photoId !== i.id && (
        <button type="button" class="button quiet" onClick={() => save({ hero: { photoId: i.id, focusX: 0.5, focusY: 0.35 } }, 'Now the homepage photograph. Set its position under Settings.')}>
          Use on homepage
        </button>
      )}
    </Item>
  );

  return (
    <main class="admin">
      <LocalNotice />
      <header class="admin-top">
        <h1>Admin</h1>
        <Link to="/slideshow">Open slideshow</Link>
        <Link to="/">Open site</Link>
      </header>
      <div class="admin-switches">
        <Switch on={settings.submissionsPaused} label="Pause new submissions" onChange={(v) => save({ submissionsPaused: v, songsPaused: v }, v ? 'New submissions are paused.' : 'New submissions are open.')} />
        <Switch on={settings.approveFirst} label="Hold new arrivals for approval" onChange={(v) => save({ approveFirst: v }, v ? 'New arrivals wait for you before anyone sees them.' : 'New arrivals go straight to the site and slideshow.')} />
        <StopEverything stop={() => act(() => data().stopEverything(), 'Stopped. Everything shared in the last few minutes is down, and nothing new can come in.')} />
      </div>
      <nav class="tabs" aria-label="Admin sections">
        {TABS.map((t) => (
          <button key={t} type="button" aria-current={tab === t ? 'true' : undefined} onClick={() => setTab(t)}>
            {t}
            {t === 'Removal requests' && open.length > 0 && <b>{open.length}</b>}
            {t === 'Contributions' && waiting.length > 0 && <b>{waiting.length}</b>}
          </button>
        ))}
      </nav>
      <p class="admin-said" role="status">{said}</p>
      {error && <Problem message={error} retry={refresh} />}

      {tab === 'On screen' && (
        <>
          {data().tracksScreen && <section>
            <h2>Showing now</h2>
            {showing ? <div class="now">{card(showing)}</div> : (
              <p class="note">No slideshow has checked in. To see it here, sign in to Admin on the computer running the slideshow, then open the slideshow in the same browser.</p>
            )}
          </section>}
          <section>
            <h2>Latest arrivals</h2>
            <p class="note">Taking something down clears it from every slideshow within a few seconds. You can restore it later.</p>
            <div class="admin-grid">{(visual.some((i) => i.contributed) ? visual.filter((i) => i.contributed) : visual).slice(0, 12).map((i) => card(i))}</div>
          </section>
        </>
      )}

      {tab === 'Removal requests' && (
        <section>
          <h2>Removal requests</h2>
          {!requests.length && <p class="note">Nobody has asked for a photograph to be removed.</p>}
          <div class="admin-grid">
            {requests.map((r) => (
              <Item key={r.item.id} item={r.item}>
                <div class="reasons">
                  <p>{r.requestIds.length === 1 ? '1 request' : `${r.requestIds.length} requests`}</p>
                  {r.reasons.map((x) => <blockquote>{x}</blockquote>)}
                </div>
                <button type="button" class="button stop" onClick={() => act(() => data().resolveRemoval(r, true), 'Taken down. You can restore it under Contributions.')}>Take down</button>
                <button type="button" class="button quiet" onClick={() => act(() => data().resolveRemoval(r, false), 'Request closed.')}>Keep</button>
              </Item>
            ))}
          </div>
        </section>
      )}

      {tab === 'Contributions' && (
        <section>
          <h2>Contributions</h2>
          <label class="filter">
            Show
            <select value={filter} onChange={(e) => { setFilter(e.currentTarget.value as typeof filter); setLimit(48); }}>
              {FILTERS.map((f) => <option key={f}>{f}</option>)}
            </select>
            <span>{shown.length}</span>
          </label>
          <div class="admin-grid">{shown.slice(0, limit).map((i) => card(i))}</div>
          {!shown.length && <p class="note">Nothing here.</p>}
          {shown.length > limit && <button type="button" class="button quiet" onClick={() => setLimit(limit + 48)}>Show more</button>}
        </section>
      )}

      {tab === 'Music' && (
        <section>
          <h2>Songs people chose</h2>
          {!songs.length && <p class="note">No songs yet.</p>}
          {songs.length > 0 && <CopyList items={songs} />}
          <ul class="admin-songs">
            {songs.map((i) => {
              const s = i.song!;
              const service = s.link ? musicService(s.link) : null;
              return (
                <li key={i.id} class={i.hidden ? 'is-hidden' : ''}>
                  <div>
                    <strong>{[s.title, s.artist].filter(Boolean).join(', ') || (service ? `Song on ${service.service}` : 'Song suggestion')}</strong>
                    {s.story && <p>{s.story}</p>}
                    <p class="hint">{s.by ? `Chosen by ${s.by}` : 'No name given'} {service && <a href={service.url} target="_blank" rel="noopener">{service.service}</a>}</p>
                  </div>
                  <button type="button" class="button quiet" onClick={() => hide(i, !i.hidden)}>{i.hidden ? 'Restore' : 'Take down'}</button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {tab === 'Analytics' && <AnalyticsPanel />}
      {tab === 'Settings' && <SettingsForm settings={settings} save={save} />}
    </main>
  );
}

function AnalyticsPanel() {
  const stats = useLoad(() => data().analytics());
  useEffect(() => {
    const t = setInterval(stats.reload, 15000);
    return () => clearInterval(t);
  }, []);
  const a = stats.value;
  const names: Record<string, string> = { '/': 'Home', '/memories': 'Memories', '/guestbook': 'Guest book', '/share': 'Share', '/music': 'Music', '/slideshow': 'Slideshow' };
  return (
    <section>
      <div class="row"><h2>Analytics</h2><button type="button" class="button quiet" onClick={stats.reload}>Refresh</button></div>
      <p class="note">Anonymous browser counts, not named people. Eastern time. Page views start when tracking was enabled; engagement totals include existing activity.</p>
      {data().local && <p class="note">Visit analytics are available on the live site.</p>}
      {stats.error && <Problem message={stats.error} retry={stats.reload} />}
      {!a && !stats.error && !data().local && <p role="status">Loading analytics…</p>}
      {a && <>
        <div class="analytics-grid">
          {[
            ['Browsers today', a.today.browsers], ['Page views today', a.today.pageviews], ['Page views (30 days)', a.pageviews],
            ['Guest book messages', a.engagement.guestbook_entries], ['Photos shared', a.engagement.guest_photos],
            ['Song suggestions', a.engagement.song_suggestions], ['Hearts', a.engagement.hearts], ['Tears', a.engagement.tears],
            ['Open removal requests', a.engagement.removal_requests],
          ].map(([label, count]) => <div class="analytics-stat" key={label}><strong>{Number(count).toLocaleString()}</strong><span>{label}</span></div>)}
        </div>
        <div class="analytics-tables">
          <section><h3>Page views</h3>{!a.pages.length && <p class="note">No visits recorded yet.</p>}
            <table><thead><tr><th>Page</th><th>Views</th></tr></thead><tbody>{a.pages.map(p => <tr key={p.page}><td>{names[p.page] ?? p.page}</td><td>{p.pageviews}</td></tr>)}</tbody></table>
          </section>
          <section><h3>Daily activity</h3><table><thead><tr><th>Date</th><th>Browsers</th><th>Views</th></tr></thead><tbody>{a.daily.map(d => <tr key={d.day}><td>{d.day}</td><td>{d.browsers}</td><td>{d.pageviews}</td></tr>)}</tbody></table></section>
        </div>
      </>}
    </section>
  );
}

/** Asks once more, because it takes things down and closes the site to new ones. */
function StopEverything({ stop }: { stop: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" class="button stop" onClick={() => setAsking(true)}>Stop everything new</button>;
  return (
    <div class="stop-ask" role="group" aria-label="Stop everything new">
      <p>Close sharing and songs, and take down everything shared in the last few minutes?</p>
      <div class="row">
        <button type="button" class="button stop" onClick={() => { setAsking(false); void stop(); }}>Stop now</button>
        <button type="button" class="button quiet" onClick={() => setAsking(false)}>Never mind</button>
      </div>
    </div>
  );
}

function Item({ item, children }: { item: AdminItem; children: ComponentChildren }) {
  const { photo, memory } = item;
  const by = photo?.by ?? memory?.by;
  return (
    <article class={item.hidden ? 'item is-hidden' : 'item'}>
      {photo && <img src={photo.thumbUrl} alt={describe(photo)} loading="lazy" />}
      {(memory?.text ?? photo?.story) && <p class="item-text">{memory?.text ?? photo?.story}</p>}
      <p class="hint">
        {by ?? 'No name given'}, {new Date(item.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
        {item.hidden ? <strong> Taken down</strong> : item.pending ? <strong> Waiting for approval</strong> : null}
      </p>
      <div class="item-actions">{children}</div>
    </article>
  );
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} class="switch" onClick={() => onChange(!on)}>
      <i aria-hidden="true" />
      {label}
    </button>
  );
}

function CopyList({ items }: { items: AdminItem[] }) {
  const [text, setText] = useState('Copy the list');
  const list = items.filter((i) => !i.hidden).map(({ song: s }) => [s!.title, s!.artist, s!.link].filter(Boolean).join('\t')).join('\n');
  return (
    <button type="button" class="button quiet" onClick={() => navigator.clipboard.writeText(list).then(() => setText('Copied'), () => setText('Couldn’t copy'))}>
      {text}
    </button>
  );
}

function SettingsForm({ settings, save }: { settings: Settings; save: (p: SettingsPatch, m: string) => Promise<void> }) {
  const [url, setUrl] = useState(settings.livestreamUrl ?? '');
  const [error, setError] = useState('');
  const hero = settings.hero;
  const [focus, setFocus] = useState({ x: hero?.focusX ?? 0.5, y: hero?.focusY ?? 0.35 });
  return (
    <>
      <section>
        <h2>Livestream</h2>
        {!settings.canSet.livestream ? (
          <p class="note">The backend can’t save this link yet. Until it can, set it in <code>web/src/content.ts</code>.</p>
        ) : <form class="form" noValidate onSubmit={(e) => {
          e.preventDefault();
          const clean = url.trim() ? safeUrl(url) : null;
          if (url.trim() && !clean) return setError('That doesn’t look like a web address.');
          setError('');
          void save({ livestreamUrl: clean }, clean ? 'Livestream link saved. It’s on the homepage now.' : 'Livestream link removed.');
        }}>
          <div class="field">
            <label for="stream">Link to the livestream</label>
            <input id="stream" type="url" inputMode="url" value={url} onInput={(e) => setUrl(e.currentTarget.value)} />
            <p class="hint">Leave empty to take it off the homepage</p>
          </div>
          {error && <p class="form-error" role="alert">{error}</p>}
          <button class="button" type="submit">Save link</button>
        </form>}
      </section>
      <section>
        <h2>Homepage photograph</h2>
        {!settings.canSet.hero ? <p class="note">The backend can’t save a choice yet. The homepage opens with the first wide favorite.</p> : !hero ? <p class="note">None chosen. Find one under Contributions and select “Use on homepage”.</p> : (
          <>
            <p class="note">Tap the face or the part that must stay in view. The homepage crops around that point on narrow screens.</p>
            <button type="button" class="focus-picker" aria-label="Set the point to keep in view" onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              if (!e.clientX && !e.clientY) return;
              const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
              const y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
              setFocus({ x, y });
              void save({ hero: { photoId: hero.photoId, focusX: x, focusY: y } }, 'Position saved.');
            }}>
              <img src={hero.url} alt="Homepage photograph" />
              <i style={{ left: `${focus.x * 100}%`, top: `${focus.y * 100}%` }} />
            </button>
            <button type="button" class="button quiet" onClick={() => save({ hero: null }, 'Homepage photograph removed.')}>Remove from homepage</button>
          </>
        )}
      </section>
      {!data().local && (
        <section>
          <h2>Opening the site, event code and reviewer links</h2>
          <p class="note">These live in the setup console.</p>
          <a class="button quiet" href="/admin/ops/">Open the setup console</a>
        </section>
      )}
      {data().local && (
        <section>
          <h2>Sample content</h2>
          <p class="note">Remove the sample plates once you’ve added real photographs on this device.</p>
          <button type="button" class="button quiet" onClick={async () => {
            if (import.meta.env.VITE_DATA === 'local') await (await import('../data/local.ts')).clearSamples();
            location.reload();
          }}>Remove samples</button>
        </section>
      )}
    </>
  );
}
