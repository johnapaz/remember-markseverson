/** Seconds on screen, from the brief. */
export const SECONDS = { normal: 6, favorite: 9, fresh: 12 } as const;

/** An unhurried pace for a mixed-age room reading from a distance. */
const WORDS_PER_SECOND = 2.2;
const PART_LENGTH = 300;

export function photoSeconds(photo: { favorite: boolean }, isNew: boolean): number {
  if (isNew) return SECONDS.fresh;
  return photo.favorite ? SECONDS.favorite : SECONDS.normal;
}

export function readingSeconds(text: string, least = 8): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(least, Math.round(3 + words / WORDS_PER_SECOND));
}

/** A line break takes up about as much of the screen as this many letters. */
const BREAK = 30;
const room = (text: string) => text.length + BREAK * (text.match(/\n/g)?.length ?? 0);

/** Splits long writing into screen-sized parts, at line or sentence ends where it can. */
export function paginate(text: string, limit = PART_LENGTH): string[] {
  const chunk = new RegExp(`.{1,${Math.floor(limit / 2)}}`, 'gu');
  const parts: string[] = [];
  let current = '';
  const add = (piece: string, joiner: string) => {
    if (current && room(current + joiner + piece) > limit) {
      parts.push(current);
      current = '';
    }
    current = current ? current + joiner + piece : piece;
  };
  const lines = text.replace(/\r\n?/g, '\n').trim().split(/(\n\s*\n|\n)/);
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const gap = i === 0 ? '' : lines[i - 1] === '\n' ? '\n' : '\n\n';
    if (line.length <= limit) {
      add(line, gap);
      continue;
    }
    // Too long for one screen: break after sentences, then words, then anywhere.
    let joiner = gap;
    for (const sentence of line.split(/(?<=[.!?…]["'”’)]*)\s+/)) {
      const pieces = sentence.length <= limit ? [sentence] : sentence.split(/\s+/);
      for (const piece of pieces.flatMap((p) => (p.length <= limit ? [p] : p.match(chunk)!))) {
        add(piece, joiner);
        joiner = ' ';
      }
    }
  }
  if (current) parts.push(current);
  return parts;
}
