import type { PoolClient } from 'pg';

/** Queues the message in the same transaction, so a rollback also drops it. */
export async function notifyPromoted(db: PoolClient, memberId: string, classId: string) {
  await db.query(
    `INSERT INTO outbox (kind, payload) VALUES ('waitlist.promoted', $1)`,
    [{ memberId, classId }],
  );
}
