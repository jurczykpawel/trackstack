// The Meta pixel of a brand file: made for "new", and looked at with the same key that sends the events.
import { nameOf, unfilled } from './google.ts';

type Secret = (entry: string) => string;
type Named = { id: string; name: string };
const GRAPH = 'https://graph.facebook.com/v25.0/';

/** One call of the Graph API, sent once; its error carries numbers only. */
async function graph(token: string, path: string, body?: object) {
  const res = await fetch(`${GRAPH}${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }).catch(() => undefined);
  const answer = await res?.json().catch(() => null);
  if (res?.ok && answer && !answer.error) return answer;
  const code: number | undefined = answer?.error?.code;
  throw Object.assign(new Error(res ? `Meta -> ${res.status}${code ? `, code ${code}` : ''}` : 'Meta: connection failed'), { code });
}

async function all(token: string, path: string): Promise<Named[]> {
  const found: Named[] = [];
  for (let after = ''; ;) {
    // The address in `paging.next` holds the key, so only the cursor is taken from it.
    const page = await graph(token, `${path}?fields=id,name${after}`);
    // A pixel without its number would pass for a missing one, and a second would be made.
    if (!Array.isArray(page.data) || page.data.some((one: any) => !one?.id)) throw new Error('Meta: incomplete answer');
    found.push(...page.data);
    if (!page.paging?.next) return found;
    after = `&after=${encodeURIComponent(page.paging.cursors.after)}`;
  }
}

const listed = (found: Named[]) => found.map((one) => `${one.name} (${one.id})`).join(', ');
/** Only for such a key does a refused read mean that access is missing. */
const canCheck = async (token: string) => (await graph(token, 'me/permissions')).data.some((one: any) => one.permission === 'ads_management' && one.status === 'granted');
const expired = (entry: string) => `the Meta key in "${entry}" has expired or was revoked (code 190): make a new one and save it in that entry`;
async function step(token: string, what: string) {
  const user = await graph(token, 'me?fields=name').then((me) => me.name as string, () => 'the user of the key');
  return `in Meta: Business settings → System users → ${user} → Assign assets → ${what}`;
}

/** Everything about "new" pixels that can be read before anything is written, and what makes them afterwards. */
export async function chooseMeta(files: Record<string, string>, secret: Secret, env = process.env) {
  const problems: string[] = [], lines: string[] = [], made = new Set<string>();
  const chosen = new Map<string, { token: string; account: string }>();
  for (const { entry, field } of unfilled(files)) {
    // `check` tells of a missing capi_token_entry, and the caller of a secret it cannot read.
    if (field !== 'meta_pixel_id' || !entry.capi_token_entry) continue;
    let token: string;
    try { token = secret(entry.capi_token_entry); } catch { continue; }
    const name = nameOf(entry, field);
    try {
      if (!await canCheck(token)) {
        problems.push(`Meta: to make "${name}" the key in "${entry.capi_token_entry}" has to be a system user token with ads_management, not one from Events Manager; or write the number of a pixel instead of "new"`);
        continue;
      }
      const accounts = await all(token, 'me/adaccounts'), wanted = env.META_AD_ACCOUNT_ID?.replace(/^act_/, '');
      const account = wanted ? accounts.find((one) => one.id === `act_${wanted}`) : accounts.length === 1 ? accounts[0] : undefined;
      if (!account) {
        problems.push(accounts.length ? `Meta: set META_AD_ACCOUNT_ID to one of the ad accounts: ${listed(accounts)}`
          : `Meta: the key sees no ad account; ${await step(token, 'the ad account')}`);
        continue;
      }
      chosen.set(name, { token, account: account.id });
      const pixels = await all(token, `${account.id}/adspixels`);
      lines.push(`+ Meta pixel "${name}" in the ad account ${account.name} (${account.id})`,
        pixels.length ? `  pixels of this account: ${listed(pixels)}; to use one, write its number instead of "new"` : '  this account has no pixel yet');
    } catch (error) {
      const { code, message } = error as Error & { code?: number };
      problems.push(code === 190 ? `Meta: ${expired(entry.capi_token_entry)}` : `Meta: "${name}" cannot be prepared (${message}); try again later`);
    }
  }
  /** The number of the pixel with our name, asking for one only when the account has none. */
  async function make(entry: { domain: string }, say: (line: string) => void) {
    const name = nameOf(entry, 'meta_pixel_id'), { token, account } = chosen.get(name)!, path = `${account}/adspixels`;
    let id = (await all(token, path)).find((one) => one.name === name)?.id;
    try {
      id ??= (await graph(token, path, { name })).id as string | undefined;
      if (!id) throw new Error('Meta: incomplete answer');
    } catch (error) {
      const { code, message } = error as Error & { code?: number };
      if (code === 6200 || code === 6202) throw new Error(`Meta: this ad account takes no second pixel. Write one of its numbers instead of "new": ${listed(await all(token, path))}`);
      if (code === 200) throw new Error(`Meta: the key may not make a pixel; ${await step(token, 'the ad account with full control')}`);
      throw new Error(`Meta: no answer that "${name}" was made (${message}). It was asked for once; run publish again, which first looks for it by name.`);
    }
    say(`Meta: ${id} is "${name}"`);
    made.add(id);
    return id;
  }
  return { problems, lines, made, make };
}

/** What there is to say about pixels in use; none of it stops a publication. */
export async function pixelNotes(entries: { meta_pixel_id: string; capi_token_entry?: string }[], secret: Secret) {
  const unchecked = new Set<string>(), left = new Set<string>();
  for (const { meta_pixel_id: id, capi_token_entry: entry } of entries) {
    const token = secret(entry!);
    try {
      if (await canCheck(token)) await graph(token, `${id}?fields=id`);
      else unchecked.add(`Meta: access to pixel ${id} cannot be checked from outside with a key without ads_management; see its events in Events Manager → pixel ${id}`);
    } catch (error) {
      const { code, message } = error as Error & { code?: number };
      left.add(code === 190 ? `pixel ${id}: ${expired(entry!)}`
        : code === 100 ? `pixel ${id}: the key in "${entry}" has no access to it, or the number is wrong; ${await step(token, `the pixel ${id} with "Manage pixel"`)}`
          : `pixel ${id} was not checked (${message}); run publish again later`);
    }
  }
  return { unchecked: [...unchecked], left: [...left] };
}
