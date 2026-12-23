import type { Page } from '@playwright/test';

/** Draws a JPEG in the browser, so no picture files are kept in the repository. */
export async function jpeg(page: Page, width: number, height: number, color: string): Promise<Buffer> {
  const b64 = await page.evaluate(([w, h, c]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w as number;
    canvas.height = h as number;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = c as string;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg').split(',')[1]!;
  }, [width, height, color]);
  return Buffer.from(b64, 'base64');
}
