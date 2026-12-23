import type { Photo } from '../data/types.ts';
import { describe } from './viewer.tsx';

/** Rows of whole photographs. Each grows in step with its own shape, so nothing is cropped. */
export function PhotoWall({ photos, onOpen }: { photos: Photo[]; onOpen: (id: string) => void }) {
  return (
    <ul class="wall">
      {photos.map((p) => (
        <li key={p.id} style={{ '--ratio': String(p.width / p.height) }}>
          <button type="button" onClick={() => onOpen(p.id)}>
            <img src={p.thumbUrl} alt={describe(p)} width={p.width} height={p.height} loading="lazy" decoding="async" />
          </button>
        </li>
      ))}
    </ul>
  );
}
