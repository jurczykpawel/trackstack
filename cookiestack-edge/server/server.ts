// The Worker's handler and log on a plain server: node:http for the network, node:sqlite for D1, memory for the rate limit.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { UUID } from '../src/compose.ts';
import { createHandler } from '../src/handler.ts';
import { MAX_BYTES, SCHEMA } from '../src/log.ts';
import { erase, select, type Query } from '../src/person.ts';

/** What the log asks of D1. */
function d1(db: DatabaseSync) {
  const statement = (sql: string, params: SQLInputValue[] = []) => ({
    bind: (...values: SQLInputValue[]) => statement(sql, values),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
    first: async () => db.prepare(sql).get(...params) ?? null,
  });
  return { prepare: statement, batch: async (list: ReturnType<typeof statement>[]) => { for (const one of list) await one.run(); } };
}

/** The rate limit binding in memory. Keys are forgotten with their window, so it does not grow. */
export function limiter({ limit, period }: { limit: number; period: number }) {
  let window = 0;
  const counts = new Map<string, number>();
  return {
    get size() { return counts.size; },
    async limit({ key }: { key: string }) {
      const now = Math.floor(Date.now() / (period * 1000));
      if (now !== window) { window = now; counts.clear(); }
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { success: count <= limit };
    },
  };
}

/** Read here, and no further than any route takes: an endless body is left unread and its connection closed. */
const bodyOf = (request: IncomingMessage) => new Promise<{ body: Buffer<ArrayBuffer>; whole: boolean }>((done) => {
  const chunks: Buffer[] = [];
  let size = 0;
  const end = (whole: boolean) => done({ body: Buffer.concat(chunks), whole });
  request.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    if ((size += chunk.length) > MAX_BYTES) { request.pause(); end(false); }
  });
  request.on('end', () => end(true)).on('close', () => end(false));
});

/** The visitor as the nearest proxy saw them: it adds the last entry, what comes before is anyone's to write. */
function addressOf(request: IncomingMessage, header: string) {
  return String(request.headers[header] ?? '').split(',').at(-1)!.trim() || request.socket.remoteAddress!;
}

function serve(instance: Parameters<typeof createHandler>[0], limit: Parameters<typeof limiter>[0], db: DatabaseSync) {
  const handler = createHandler(instance);
  const env = { CONSENT_LOG: d1(db), CONSENT_LIMIT: limiter(limit) };
  const context = { passThroughOnException() {}, waitUntil(work: Promise<unknown>) { work.catch(() => {}); } };
  const header = (process.env.CLIENT_IP_HEADER || 'x-forwarded-for').toLowerCase();

  // Nothing about a request is ever written out: it is visitor data.
  const server = createServer(async (incoming, outgoing) => {
    try {
      if (incoming.url === '/healthz') { outgoing.end('ok'); return; }
      const url = URL.parse(`https://${incoming.headers.host}${incoming.url}`);
      if (!incoming.headers.host || !url || url.username || url.password) { outgoing.writeHead(400).end(); return; }
      const { body, whole } = await bodyOf(incoming);
      const headers = new Headers(incoming.headers as Record<string, string>);
      headers.set('cf-connecting-ip', addressOf(incoming, header));
      const method = incoming.method!;
      const request = new Request(url, { method, headers, body: method === 'GET' || method === 'HEAD' ? null : body });
      const answer = await handler.fetch!(request as never, env as never, context as never) as Response;
      outgoing.statusCode = answer.status;
      outgoing.setHeaders(answer.headers);
      if (!whole) outgoing.setHeader('connection', 'close');
      outgoing.end(Buffer.from(await answer.arrayBuffer()));
    } catch {
      // The browser keeps a decision for retry on 503 and drops it on 400.
      outgoing.writeHead(503).end();
    }
  });
  server.requestTimeout = 10_000;
  // Without Docker only the proxy on this machine reaches it, so the address it adds can be trusted.
  const host = process.env.HOST || '127.0.0.1';
  server.listen(Number(process.env.PORT ?? 8790), host, () => console.log(`listening on ${host}:${(server.address() as AddressInfo).port}`));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    server.close(() => db.close());
    server.closeAllConnections();
  });
}

/** `node server.mjs` serves; `decisions` and `erase` answer a person who asks for their data. */
export async function run(instance: Parameters<typeof createHandler>[0], limit: Parameters<typeof limiter>[0]) {
  const [command, consentId = ''] = process.argv.slice(2);
  const id = consentId.toLowerCase();
  if (command && !((command === 'decisions' || command === 'erase') && UUID.test(id))) {
    console.error('Usage: node server.mjs [decisions|erase <consentId: the whole id from the consent cookie>]');
    process.exitCode = 1;
    return;
  }
  // A command may run while the server writes: it waits for its turn.
  const db = new DatabaseSync(process.env.CONSENT_DB || join(import.meta.dirname, 'consent.db'), { timeout: 5000 });
  db.exec('PRAGMA secure_delete = ON');
  for (const statement of SCHEMA) db.exec(statement);
  if (!command) return serve(instance, limit, db);
  const query: Query = async (sql) => db.prepare(sql).all(id);
  console.log(command === 'erase' ? `removed: ${await erase(query)}` : JSON.stringify(await select(query), null, 2));
  db.close();
}
