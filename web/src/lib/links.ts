const HOSTS: [string, RegExp][] = [
  ['Spotify', /^(open\.)?spotify\.(com|link)$/],
  ['Apple Music', /^(geo\.)?(music|itunes)\.apple\.com$/],
  ['YouTube', /^((www|m|music)\.)?youtube\.com$|^youtu\.be$/],
];

function parse(value: string): URL | null {
  const text = value.trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

export function musicService(link: string): { service: string; url: string } | null {
  const url = parse(link);
  const match = url && HOSTS.find(([, host]) => host.test(url.hostname));
  if (!url || !match) return null;
  url.protocol = 'https:';
  return { service: match[0], url: url.href };
}

/** Links that visitors will click must be ordinary web addresses. */
export function safeUrl(value: string): string | null {
  const url = parse(value);
  return url && url.hostname.includes('.') ? url.href : null;
}
