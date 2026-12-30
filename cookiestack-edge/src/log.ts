// The consent log in the instance owner's D1 database: one row per decision, and nothing about the visitor's address, page or device.
import { UUID, type ConsentLog } from './compose';

export interface LogEnv { CONSENT_LOG?: D1Database; CONSENT_LIMIT?: RateLimit }

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS decisions (event_id TEXT PRIMARY KEY, consent_id TEXT NOT NULL, host TEXT NOT NULL, grp TEXT NOT NULL,
    variant TEXT NOT NULL, purposes TEXT NOT NULL, action TEXT NOT NULL, received INTEGER NOT NULL) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS decisions_person ON decisions (consent_id)',
  'CREATE INDEX IF NOT EXISTS decisions_received ON decisions (received)',
];
const HASH = /^[0-9a-f]{64}$/;
const PURPOSES = ['analytics', 'marketing'];
const ACTIONS = ['first', 'again', 'change', 'withdraw'];
export const MAX_BYTES = 1000;
const HOUR = 3_600_000;

const answer = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
const uuid = (value: unknown) => typeof value === 'string' && UUID.test(value);

/** What the request limit counts: an IPv4 address whole, also written as IPv6; of an IPv6 address the /64 network. */
function network(address: string): string {
  if (address.includes('.')) return address.slice(address.lastIndexOf(':') + 1);
  const [head, tail] = address.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head!, ...Array<string>(8 - head!.length - tail.length).fill('0'), ...tail] : head!;
  const words = groups.map((group) => parseInt(group, 16));
  if (words.length === 8 && words[5] === 0xffff && words.slice(0, 5).every((word) => word === 0)) {
    return words.slice(6).flatMap((word) => [word >> 8, word & 0xff]).join('.');
  }
  return words.slice(0, 4).map((word) => word.toString(16)).join(':');
}

/** The body, unless it is longer than the limit: reading stops there, whatever length the request declares. */
async function read(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get('content-length')) > MAX_BYTES) return;
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of request.body ?? []) {
    if ((size += chunk.byteLength) > MAX_BYTES) return;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

export function createLog() {
  let ready = false;
  /** When this running copy deletes by date again. */
  let due = 0;
  /** The Worker makes the table itself, so a publication needs no key to the database. No request waits for another one's work. */
  const prepared = async (db: D1Database) => {
    if (ready) return;
    await db.batch(SCHEMA.map((statement) => db.prepare(statement)));
    ready = true;
  };

  /** One decision from a page of the host. 204 also for a repeat; after 429 and 503 the browser keeps it for later. */
  async function store(request: Request, env: LogEnv, host: string, { accepted }: ConsentLog): Promise<number> {
    const body = await read(request);
    if (body === undefined) return 413;
    let entry;
    try { entry = JSON.parse(body) ?? {}; } catch { return 400; }
    const { eventId, consentId, variant, purposes, action } = entry;
    if (!uuid(eventId) || !uuid(consentId) || typeof variant !== 'string' || !HASH.test(variant) || !ACTIONS.includes(action)
      || !Array.isArray(purposes) || !purposes.every((purpose) => PURPOSES.includes(purpose))) return 400;
    // Modules before 0.6.0 send a first refusal: it is not kept.
    if (action === 'first' && !purposes.length) return 204;
    // Not 400: just after a publication an older Worker may still answer, and the browser would drop the entry.
    const group = Object.hasOwn(accepted, variant) ? accepted[variant] : undefined;
    if (!group) return 503;
    // Only what goes to the database counts. The address is the key of the counter and goes nowhere else.
    const { success } = await env.CONSENT_LIMIT!.limit({ key: `${host} ${network(request.headers.get('cf-connecting-ip') ?? '')}` });
    if (!success) return 429;
    const db = env.CONSENT_LOG!;
    await prepared(db);
    const chosen = purposes.join(',');
    const written = await db.prepare('INSERT INTO decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING')
      .bind(eventId, consentId, host, group, variant, chosen, action, Date.now()).run();
    if (written.meta.changes) return 204;
    const same = await db.prepare('SELECT 1 FROM decisions WHERE event_id = ? AND consent_id = ? AND host = ? AND variant = ? AND purposes = ? AND action = ?')
      .bind(eventId, consentId, host, variant, chosen, action).first();
    return same ? 204 : 409;
  }

  return {
    receive: (request: Request, env: LogEnv, host: string, log: ConsentLog) => store(request, env, host, log).then(answer, () => answer(503)),
    /** At most once a day; a failure is tried again after an hour, so a broken database is not asked on every page view. */
    async expire(db: D1Database, days: number) {
      const now = Date.now();
      if (now < due) return;
      due = now + HOUR;
      try {
        await prepared(db);
        await db.prepare('DELETE FROM decisions WHERE received < ?').bind(now - days * 24 * HOUR).run();
        due = Date.now() + 24 * HOUR;
      } catch {
        due = Date.now() + HOUR;
      }
    },
  };
}
