/** Parameters that sign a visitor in. `code` counts only next to `state`: on its own it is often a discount code. */
const SIGN_IN = ['access_token', 'refresh_token', 'id_token', 'provider_token', 'provider_refresh_token', 'token_hash', 'token'];

function name(part: string): string {
  const raw = part.includes('=') ? part.slice(0, part.indexOf('=')) : '';
  try { return decodeURIComponent(raw).toLowerCase(); } catch { return raw.toLowerCase(); }
}

function split(part = '') {
  return [...part.matchAll(/(^#\/|[?#&])([^?#&]*)/g)].map(([, mark, text]) => ({ mark, text, key: name(text) }));
}

/** The first # ends the query. Within each part a sign-in value runs up to the next &. */
export function withoutSignIn(address: string): string {
  const [base, fragment] = address.split(/(#.*)/s);
  const [path, query] = base.split(/(\?.*)/s);
  const search = split(query);
  const hash = split(fragment);
  // A state in a #/ route path does not qualify a discount code in that route's query.
  const first = hash.findIndex(({ mark }) => mark === '?' || mark === '#');
  const routeEnd = fragment?.startsWith('#/') && hash[first]?.mark === '?' ? first : 0;
  const hasState = (pieces: typeof hash) => pieces.some(({ key }) => key === 'state');
  const oauth = hasState(search) || hasState(hash);
  const routeOAuth = hasState(search) || hasState(hash.slice(routeEnd));

  const clean = (pieces: typeof hash, routeQuery = pieces.length) => {
    let out = '', dropped = '';
    for (const [i, { mark, text, key }] of pieces.entries()) {
      if (dropped && (mark !== '&' || !text)) continue;
      if (SIGN_IN.includes(key) || (key === 'code' && (i < routeQuery ? oauth : routeOAuth))) {
        if (mark === '#/') out = mark;
        dropped ||= mark;
        continue;
      }
      out += (dropped === '#/' ? '' : dropped || mark) + text;
      dropped = '';
    }
    return out;
  };
  return path + clean(search) + clean(hash, routeEnd);
}
