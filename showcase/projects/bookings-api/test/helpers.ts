import { pool } from '../src/db/pool.js';

export async function resetDb() {
  await pool.query('TRUNCATE bookings, waitlist, outbox, classes, members CASCADE');
}

export async function makeMember() {
  const { rows: [member] } = await pool.query("INSERT INTO members (name) VALUES ('Test member') RETURNING *");
  return member;
}

export async function makeClass({ capacity, booked = 0 }: { capacity: number; booked?: number }) {
  const { rows: [cls] } = await pool.query(
    "INSERT INTO classes (title, starts_at, capacity) VALUES ('Morning yoga', now() + interval '1 day', $1) RETURNING *",
    [capacity],
  );
  for (let i = 0; i < booked; i++) {
    await pool.query('INSERT INTO bookings (class_id, member_id) VALUES ($1, $2)', [cls.id, (await makeMember()).id]);
  }
  return cls;
}
