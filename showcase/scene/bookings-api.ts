import { bash, edit, filesOf, say, write } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('bookings-api');

const RACE_TEST = `import { beforeEach, expect, test } from 'vitest';

import { createBooking } from '../src/services/bookings.js';
import { makeClass, makeMember, resetDb } from './helpers.js';

beforeEach(resetDb);

test('gives the last spot to only one of twenty members', async () => {
  const cls = await makeClass({ capacity: 10, booked: 9 });
  const members = await Promise.all(Array.from({ length: 20 }, makeMember));

  const results = await Promise.allSettled(members.map((member) => createBooking(cls.id, member.id)));

  expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
});
`;

export const bookingsApi: Project = {
  name: 'bookings-api',
  open: {
    name: 'Two members booked the same last spot',
    model: 'anthropic/claude-opus-5-6', thinking: 'high', minutesAgo: 14, context: 47_000,
    parts: [{
      user: 'Support has a class with capacity 12 and 13 bookings. Both of the last two came in within the same second. How can that happen?',
      steps: [
        read('src/services/bookings.ts', { thinking: 'It sounds like a race between the count and the insert. Look at createBooking.' }),
        bash(`psql -c "SELECT member_id, created_at FROM bookings WHERE class_id = '7d1f' ORDER BY created_at DESC LIMIT 2"`, `  member_id |          created_at
 -----------+-------------------------------
  c41e      | 2026-12-21 18:00:02.418+00
  9a07      | 2026-12-21 18:00:02.391+00`),
        say(`The two requests ran at the same time, 27 ms apart, and both saw a free spot:

1. Request A counts **11** bookings, so there is room
2. Request B counts **11** too, because A has not committed yet
3. Both insert, and the class ends up with **13** of 12

The transaction does not prevent this. By default Postgres lets both read the old count. Locking the class row while booking makes the second request wait and count again.`),
      ],
    }],
    start: {
      user: 'Makes sense. Lock the row, and add a test that fails without the lock.',
      steps: [
        write('test/bookings-race.test.ts', RACE_TEST, {
          thinking: 'Write the test first and watch it fail, so it proves the lock matters. Twenty members at once for one spot should trigger the race every time with a pool of ten connections.',
          text: 'I\'ll write the test first, so we can see it fail without the lock: twenty members try to book one free spot at once.',
        }),
        bash('npm test -- bookings-race', ` ❯ test/bookings-race.test.ts (1 test | 1 failed) 212ms
   × gives the last spot to only one of twenty members
     → expected [ …(10) ] to have a length of 1 but got 10

 Test Files  1 failed (1)`, { failed: true }),
        edit('src/services/bookings.ts', "'SELECT id, capacity FROM classes WHERE id = $1',", "'SELECT id, capacity FROM classes WHERE id = $1 FOR UPDATE',", {
          text: 'It fails as expected: **ten** members got the last spot, one for each database connection. Now the lock.',
        }),
        bash('npm test -- --repeat 50', ` RUN  v3.2.4

 ✓ test/bookings.test.ts (2 tests) 143ms
 ✓ test/waitlist.test.ts (5 tests) 301ms
 ✓ test/bookings-race.test.ts (1 test) 188ms
 ✓ test/bookings-race.test.ts (repeat 2/50) 179ms
 ✓ test/bookings-race.test.ts (repeat 3/50) 183ms
 ✓ test/bookings-race.test.ts (repeat 4/50) 176ms`, {
          text: 'With `FOR UPDATE`, the second request waits for the first and then counts again. I\'ll run the test 50 times, because a race can pass by luck.',
          lineDelay: 500, keepsRunning: true,
        }),
      ],
    },
  },
  saved: [
    {
      name: 'Waitlist: promote members automatically',
      model: 'anthropic/claude-opus-5-6', thinking: 'high', daysAgo: 1, time: '09:35', context: 92_000,
      parts: [{
        user: 'When someone cancels, the first person on the waitlist should get the spot and a message. Design first, no code yet.',
        steps: [
          bash('ls src/services migrations', 'migrations:\n0010_classes_with_counts.sql\n0011_outbox.sql\n\nsrc/services:\nbookings.ts\nnotifications.ts'),
          say('## Proposal\n\n1. **Table** `waitlist` with one row per member and class, ordered by `joined_at`\n2. **On cancel**, the same transaction takes the first row and creates the booking\n3. **Message** goes through the existing `outbox`, so a rollback also drops the message\n\n### Open questions\n\n- Should paying members go before guests?\n- Is there a time before class when we stop promoting? Someone promoted ten minutes before may not make it.'),
        ],
      }, {
        user: 'members first. stop 2 hours before. go ahead',
        steps: [
          read('migrations/0012_waitlist.sql'),
          read('src/services/waitlist.ts'),
          bash('npm test', ' ✓ test/bookings.test.ts (2 tests) 139ms\n ✓ test/waitlist.test.ts (5 tests) 298ms\n\n Test Files  2 passed (2)\n      Tests  7 passed (7)'),
          say('The waitlist works. Members go before guests, and promotion stops two hours before the class. `SKIP LOCKED` makes sure that two cancellations at the same moment promote two different people.'),
        ],
      }],
    },
    {
      model: 'openai/gpt-6.2-sol', thinking: 'medium', daysAgo: 2, time: '15:20', context: 36_000,
      parts: [{
        user: 'GET /v1/classes is slow for the big studio, about 900ms. find the cause',
        steps: [
          read('src/routes/classes.ts'),
          bash('psql -f explain.sql', ' Seq Scan on bookings  (actual time=0.02..811.40 rows=1904233 loops=1)\n   Filter: (cancelled_at IS NULL)\n Execution Time: 874.112 ms'),
          say('The view counts bookings with a full scan over **1.9 million rows**. An index on only the active bookings fixes it:\n\n```sql\nCREATE INDEX CONCURRENTLY bookings_active_by_class\n    ON bookings (class_id)\n WHERE cancelled_at IS NULL;\n```\n\nOn a copy of the data, the request goes from **874 ms to 11 ms**. `CONCURRENTLY` keeps bookings working while the index builds.'),
        ],
      }, { user: 'add it as a migration', steps: [
        write('migrations/0013_active_bookings_index.sql', 'CREATE INDEX CONCURRENTLY bookings_active_by_class\n    ON bookings (class_id)\n WHERE cancelled_at IS NULL;\n'),
        say('Added as `0013_active_bookings_index.sql`. It must run outside a transaction, and the migration script already does that for files with `CONCURRENTLY`.'),
      ] }],
    },
    {
      model: 'anthropic/claude-sonnet-5-6', thinking: 'low', daysAgo: 5, time: '11:02', context: 22_000,
      parts: [{
        user: 'Return 409 with a code when a class is full, the frontend can\'t tell it apart from other errors',
        steps: [
          read('src/lib/errors.ts'),
          bash('npm test', ' Tests  7 passed (7)'),
          say('A full class now returns **409** with a code:\n\n```json\n{ "statusCode": 409, "code": "class_full", "message": "class 7d1f is full" }\n```\n\nThe frontend can check `code` and offer the waitlist.'),
        ],
      }, { user: 'thanks!', steps: [say('You\'re welcome.')] }],
    },
  ],
  live: [
    {
      user: 'How does the waitlist decide who gets a free spot?',
      steps: [
        read('src/services/waitlist.ts', { thinking: 'The answer is in the query that promotes someone. Read it instead of guessing.', text: 'I\'ll check the query that promotes someone.' }),
        read('migrations/0012_waitlist.sql'),
        say(`When someone cancels, \`promoteFromWaitlist()\` picks **one** person, in this order:

1. **Members before guests** (\`is_member DESC\`)
2. **Longest wait first** (\`joined_at\`)

The rest happens in the same transaction as the cancellation:

- the person leaves the waitlist and gets the booking
- a message goes into the \`outbox\` table, so it is sent only if the booking succeeds

If two people cancel at the same moment, \`FOR UPDATE SKIP LOCKED\` makes the second cancellation pick the *next* person instead of the same one.

> A guest can wait a long time in a popular class, because every new member goes ahead of them. If that becomes a complaint, a limit on the wait would be a small change to the \`ORDER BY\`.`),
      ],
    },
  ],
};
