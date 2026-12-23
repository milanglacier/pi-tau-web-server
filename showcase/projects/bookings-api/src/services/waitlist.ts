import type { PoolClient } from 'pg';

import { notifyPromoted } from './notifications.js';

/** Gives a freed spot to the member who has waited longest. */
export async function promoteFromWaitlist(db: PoolClient, classId: string) {
  const { rows: [next] } = await db.query(
    `DELETE FROM waitlist
      WHERE id = (
        SELECT id FROM waitlist
         WHERE class_id = $1
         ORDER BY is_member DESC, joined_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING member_id`,
    [classId],
  );
  if (!next) return null;
  await db.query('INSERT INTO bookings (class_id, member_id) VALUES ($1, $2)', [classId, next.member_id]);
  await notifyPromoted(db, next.member_id, classId);
  return next.member_id;
}
