import { inTransaction } from '../db/pool.js';
import { ClassFullError, NotFoundError } from '../lib/errors.js';
import { promoteFromWaitlist } from './waitlist.js';

export async function createBooking(classId: string, memberId: string) {
  return inTransaction(async (db) => {
    const { rows: [cls] } = await db.query(
      'SELECT id, capacity FROM classes WHERE id = $1',
      [classId],
    );
    if (!cls) throw new NotFoundError('class', classId);

    const { rows: [{ booked }] } = await db.query(
      'SELECT count(*)::int AS booked FROM bookings WHERE class_id = $1 AND cancelled_at IS NULL',
      [classId],
    );
    if (booked >= cls.capacity) throw new ClassFullError(classId);

    const { rows: [booking] } = await db.query(
      'INSERT INTO bookings (class_id, member_id) VALUES ($1, $2) RETURNING *',
      [classId, memberId],
    );
    return booking;
  });
}

export async function cancelBooking(id: string) {
  return inTransaction(async (db) => {
    const { rows: [booking] } = await db.query(
      'UPDATE bookings SET cancelled_at = now() WHERE id = $1 AND cancelled_at IS NULL RETURNING class_id',
      [id],
    );
    if (!booking) throw new NotFoundError('booking', id);
    await promoteFromWaitlist(db, booking.class_id);
  });
}
