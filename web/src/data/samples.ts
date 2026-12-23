import type { Memory, Photo } from './types.ts';

/** Plain tonal plates, clearly marked. They stand in for photographs until real ones are loaded. */
const TONES = [
  ['#8d7a68', '#5e4c40'], ['#5f6f7c', '#2c3b4d'], ['#b09a7f', '#7b6350'], ['#7c8073', '#4a4f45'],
  ['#a5826a', '#6a4a3b'], ['#6b6d78', '#3b3c47'], ['#c0a988', '#8f7658'], ['#6f5d53', '#3a2e28'],
];
const SHAPES: [number, number][] = [
  [1600, 1067], [1067, 1600], [1600, 1200], [1200, 1600], [1600, 900], [1400, 1400], [1600, 1067], [900, 1600], [2000, 900],
];

function plate(n: number, w: number, h: number): string {
  const [a, b] = TONES[n % TONES.length]!;
  const s = Math.min(w, h);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<linearGradient id="g" x1="0" y1="0" x2=".4" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<text x="${w / 2}" y="${h / 2}" fill="#fff" fill-opacity=".72" text-anchor="middle" font-family="Georgia,serif" font-size="${s * 0.07}">Sample photo ${n + 1}</text>
</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const day = (n: number) => new Date(Date.UTC(2026, 11, 1, 12, n)).toISOString();

export function samplePhotos(): Photo[] {
  return Array.from({ length: 18 }, (_, n) => {
    const [width, height] = SHAPES[n % SHAPES.length]!;
    const url = plate(n, width, height);
    return {
      id: `sample-${n + 1}`, url, thumbUrl: url, width, height,
      by: n % 3 === 0 ? 'Sample name' : undefined,
      caption: n % 4 === 0 ? 'Sample caption, where a few words about the photograph go.' : undefined,
      story:
        n === 2
          ? 'Sample story. When someone writes about a photograph, their words sit beside it here and in the slideshow, and the slide stays up long enough to read. This text is only a placeholder and says nothing about Mark.'
          : undefined,
      favorite: n % 7 === 0,
      createdAt: day(n), love: 0, moved: 0,
      mine: { love: false, moved: false, removal: false },
    };
  });
}

export function sampleMemories(): Memory[] {
  return [
    {
      id: 'sample-m1', by: 'Sample name', createdAt: day(30),
      text: 'Sample memory. Someone’s written story will appear here in their own words, at whatever length they choose.',
    },
    {
      id: 'sample-m2', createdAt: day(31),
      text: 'Sample memory without a name. A longer one shows how several sentences read on a phone and across the room on a television.\n\nIt can have more than one paragraph. This text is only a placeholder.',
    },
  ];
}
