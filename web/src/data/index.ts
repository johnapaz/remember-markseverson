import type { DataAdapter } from './types.ts';

let adapter: DataAdapter;

export async function connect(): Promise<void> {
  // Vite replaces the condition at build time, so a production build carries no local-mode code.
  if (import.meta.env.VITE_DATA === 'local') {
    adapter = (await import('./local.ts')).createLocalAdapter();
  } else {
    adapter = (await import('./api.ts')).createApiAdapter(import.meta.env.VITE_API_BASE ?? '/api/v1');
  }
}

export function data(): DataAdapter {
  return adapter;
}
