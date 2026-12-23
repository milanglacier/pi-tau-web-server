import { describe, expect, test } from 'vitest';

import { dayKey } from './days';

describe('dayKey', () => {
  test.each([
    ['America/Los_Angeles', '2026-03-07'],
    ['Europe/Berlin', '2026-03-08'],
    ['Asia/Tokyo', '2026-03-08'],
  ])('uses the day in %s', (timeZone, expected) => {
    expect(dayKey(new Date('2026-03-08T02:30:00Z'), timeZone)).toBe(expected);
  });
});
