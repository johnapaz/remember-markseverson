/**
 * Every word about Mark on the site lives here, so family can change it in one place.
 * The descriptions come from the owner's project brief. Do not add facts that nobody has supplied.
 */
export const content = {
  name: 'Mark Severson',
  firstName: 'Mark',
  lastName: 'Severson',
  tribute: 'A gentle giant and a humble genius. A father, a tinkerer, and an extraordinarily generous friend.',
  invitation:
    'This is a place for the people who love him. Add a photograph, write down a story, or name a song that makes you think of him.',
  site: 'markseverson.net',
  /** Used until the livestream link can be saved from the admin page. For example 'https://youtube.com/live/…'. */
  livestreamUrl: null as string | null,
  fundraiserUrl: 'https://gofund.me/06fb65601',
} as const;
