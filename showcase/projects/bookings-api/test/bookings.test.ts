import { beforeEach, expect, test } from 'vitest';

import { createBooking } from '../src/services/bookings.js';
import { makeClass, makeMember, resetDb } from './helpers.js';

beforeEach(resetDb);

test('books a free spot', async () => {
  const cls = await makeClass({ capacity: 2 });
  const booking = await createBooking(cls.id, (await makeMember()).id);
  expect(booking.class_id).toBe(cls.id);
});

test('refuses a full class', async () => {
  const cls = await makeClass({ capacity: 1, booked: 1 });
  await expect(createBooking(cls.id, (await makeMember()).id)).rejects.toThrow('is full');
});
