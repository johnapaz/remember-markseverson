import { content } from '../content.ts';
import { data } from '../data/index.ts';
import { useLoad, useTitle } from '../lib/hooks.ts';
import { safeUrl } from '../lib/links.ts';
import { Link, navigate } from '../lib/router.tsx';
import { PhotoWall } from '../ui/photo-wall.tsx';
import { Footer, Header, LocalNotice } from '../ui/shell.tsx';

export function Home() {
  useTitle();
  const settings = useLoad(() => data().settings());
  const recent = useLoad(() => data().recentPhotos());
  const hero = settings.value?.hero;
  const live = settings.value?.livestreamUrl && safeUrl(settings.value.livestreamUrl);

  return (
    <>
      <LocalNotice />
      <main class="home">
        <section class={hero ? 'hero' : 'hero hero-plain'}>
          <Header over />
          {hero && (
            <img
              class="hero-photo"
              src={hero.url}
              alt={`${content.name}`}
              width={hero.width}
              height={hero.height}
              fetchpriority="high"
              style={{ objectPosition: `${hero.focusX * 100}% ${hero.focusY * 100}%` }}
            />
          )}
          <h1 class="hero-name">
            <span>{content.firstName}</span> <span>{content.lastName}</span>
          </h1>
        </section>

        <section class="welcome">
          <div class="welcome-words">
            <p class="tribute">{content.tribute}</p>
            <p>{content.invitation}</p>
          </div>
          <nav class="paths" aria-label="Ways to remember Mark">
            <Link to="/share" class="button big">
              Share a photo or memory
            </Link>
            <Link to="/guestbook" class="path">
              <strong>Sign the guest book</strong>
              <span>Leave a message for Mark’s family</span>
            </Link>
            <Link to="/music" class="path">
              <strong>Suggest a song</strong>
              <span>What song makes you think of Mark?</span>
            </Link>
            <Link to="/memories" class="path">
              <strong>Look through the photographs</strong>
              <span>And read what people have written</span>
            </Link>
            {live ? (
              <a href={live} class="path" target="_blank" rel="noopener">
                <strong>Watch the service</strong>
                <span>Opens the livestream</span>
              </a>
            ) : (
              <p class="path path-later">
                <strong>Watch the service</strong>
                <span>The livestream link will be here before it begins</span>
              </p>
            )}
            <a href={content.fundraiserUrl} class="path" target="_blank" rel="noopener">
              <strong>Give through GoFundMe</strong>
              <span>Opens the fundraiser in memory of Mark</span>
            </a>
          </nav>
        </section>

        {!!recent.value?.length && (
          <section class="recent" aria-labelledby="recent-title">
            <h2 id="recent-title">Photographs</h2>
            <PhotoWall photos={recent.value.slice(0, 7)} onOpen={(id) => navigate(`/memories?photo=${encodeURIComponent(id)}`)} />
            <Link to="/memories" class="button">
              See all the photographs
            </Link>
          </section>
        )}
      </main>
      <Footer />
    </>
  );
}
