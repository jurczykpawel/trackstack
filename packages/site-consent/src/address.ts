/** Parameters that sign a visitor in. `code` counts only next to `state`: on its own it is often a discount code. */
const SIGN_IN = ['access_token', 'refresh_token', 'id_token', 'provider_token', 'provider_refresh_token', 'token_hash', 'token'];

/** The address without those parameters, after `?` and after `#`; everything else stays character for character. */
export function withoutSignIn(address: string): string {
  const [path, ...rest] = address.split(/([?#&])/);
  const name = (part: string) => (part.includes('=') ? part.slice(0, part.indexOf('=')).toLowerCase() : '');
  let result = path!;
  let inQuery = false;
  let opening = ''; // the `?` or `#` of a removed parameter, for the next one that stays
  const oauth = rest.some((part) => name(part) === 'state');
  for (let i = 0; i < rest.length; i += 2) {
    const separator = rest[i]!;
    const part = rest[i + 1]!;
    inQuery ||= separator !== '&';
    if (inQuery && (SIGN_IN.includes(name(part)) || (oauth && name(part) === 'code'))) {
      if (separator !== '&') opening = separator;
    } else if (separator !== '&' || !opening || part) {
      result += (separator === '&' && opening) || separator;
      result += part;
      opening = '';
    }
  }
  return result;
}
