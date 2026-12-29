/** Parameters that sign a visitor in. `code` counts only next to `state`: on its own it is often a discount code. */
const SIGN_IN = ['access_token', 'refresh_token', 'id_token', 'provider_token', 'provider_refresh_token', 'token_hash', 'token'];

function name(part: string): string {
  const raw = part.includes('=') ? part.slice(0, part.indexOf('=')) : '';
  try { return decodeURIComponent(raw).toLowerCase(); } catch { return raw.toLowerCase(); }
}

/** Split only at the first # and the first ? in each route. Values and retained names keep their original spelling. */
export function withoutSignIn(address: string): string {
  const [base, fragment] = address.split(/#(.*)/s);
  const [path, query] = base.split(/\?(.*)/s);
  const [route, params] = fragment !== undefined && (fragment.startsWith('/') || /^[^=&?]*\?/.test(fragment))
    ? fragment.split(/\?(.*)/s) : [undefined, fragment];
  const search = query?.split('&') ?? [];
  const hash = params?.split('&') ?? [];
  const oauth = [...search, ...hash].some((part) => name(part) === 'state');
  const clean = (prefix: string, parts: string[]) => {
    const kept = parts.filter((part) => {
      const key = name(part);
      return !SIGN_IN.includes(key) && !(oauth && key === 'code');
    });
    if (kept.length === parts.length) return parts.length ? prefix + kept.join('&') : '';
    while (kept.at(-1) === '') kept.pop();
    const first = kept.findIndex(Boolean);
    return first < 0 ? '' : prefix + kept.slice(first).join('&');
  };
  const head = path + clean('?', search);
  if (route) return head + '#' + route + clean('?', hash);
  return head + clean(route === '' ? '#?' : '#', hash);
}
