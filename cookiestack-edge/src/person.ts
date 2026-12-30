// One person in the consent log, read and erased: the same statements for D1 and for the server's own database.
/** Runs one statement; its `?` is the consent id. */
export type Query = (sql: string) => Promise<Record<string, unknown>[]>;
export type Decision = { event_id: string; consent_id: string; host: string; grp: string; variant: string; purposes: string[]; action: string; received: string };

const PERSON = 'FROM decisions WHERE consent_id = ?';

/** The first choice precedes its withdrawal even if a network delay reverses their arrival order. */
export const select = async (query: Query) =>
  (await query(`SELECT event_id, consent_id, host, grp, variant, purposes, action, received ${PERSON} ORDER BY action <> 'first', received, event_id`))
    .map((row) => ({ ...row, purposes: String(row.purposes).split(',').filter(Boolean), received: new Date(Number(row.received)).toISOString() }) as Decision);

/** Removes those decisions, reads again to be sure and returns how many went. */
export async function erase(query: Query) {
  const removed = await query(`DELETE ${PERSON} RETURNING event_id`);
  const left = await select(query);
  if (left.length) throw new Error(`${left.length} entries are still there`);
  return removed.length;
}
