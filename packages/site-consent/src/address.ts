/** Parameters that sign a visitor in. `code` counts only next to `state`: on its own it is often a discount code. */
const SIGN_IN = ['access_token', 'refresh_token', 'id_token', 'provider_token', 'provider_refresh_token', 'token_hash', 'token'];

function name(part: string): string {
  const raw = part.includes('=') ? part.slice(0, part.indexOf('=')) : '';
  try { return decodeURIComponent(raw).toLowerCase(); } catch { return raw.toLowerCase(); }
}

/** Values and retained names keep their original spelling. */
export function withoutSignIn(address: string): string {
  const [base, fragment] = address.split(/#(.*)/s);
  const [path, query] = base.split(/\?(.*)/s);
  const search = query?.split('&') ?? [];
  const signInNames = (parts: string[]) => [...search, ...parts].some((part) => name(part) === 'state')
    ? [...SIGN_IN, 'code'] : SIGN_IN;

  // Keep the leading slash even if the parameters start immediately after it.
  const root = fragment?.startsWith('/') ? '/' : '';
  const body = fragment?.slice(root.length);
  const parts = body?.split('&') ?? [];
  // A second # starts parameters only if a name=value pair follows it before the next ? or #.
  const [prefix, mark, params] = body?.split(/(\?|#(?=[^?#]*=))(.*)/s) ?? [];
  const startsRouteQuery = () => {
    if (!root) return !/[=&]/.test(prefix);
    // A ? or # inside a sign-in value belongs to that value.
    const keys = signInNames(parts);
    return !prefix.split('&').some((part) => keys.includes(name(part)));
  };
  const separator = mark && startsRouteQuery() ? mark : '';
  const route = separator ? root + prefix : root;
  const hash = separator ? params.split('&') : parts;

  const keys = signInNames(hash);
  const clean = (prefix: string, parts: string[]) => {
    const kept = parts.filter((part) => !keys.includes(name(part)));
    if (kept.length === parts.length) return parts.length ? prefix + kept.join('&') : '';
    while (kept.at(-1) === '') kept.pop();
    const first = kept.findIndex(Boolean);
    return first < 0 ? '' : prefix + kept.slice(first).join('&');
  };
  const head = path + clean('?', search);
  if (route) return head + '#' + route + clean(separator, hash);
  return head + clean('#' + separator, hash);
}
