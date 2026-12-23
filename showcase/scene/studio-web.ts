import { bash, edit, filesOf, readText, say, write } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('studio-web');

const DAYS_WITH_BUG = `import type { StudioClass } from '../types';

export function groupByDay(classes: StudioClass[]): Map<string, StudioClass[]> {
  return Map.groupBy(classes, (cls) => new Date(cls.startsAt).toISOString().slice(0, 10));
}
`;

const DAYS_TEST = `import { describe, expect, test } from 'vitest';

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
`;

export const studioWeb: Project = {
  name: 'studio-web',
  open: {
    name: 'Calendar shows evening classes on the wrong day',
    model: 'anthropic/claude-opus-5-6', thinking: 'high', minutesAgo: 52, context: 118_000,
    parts: [
      {
        user: 'A studio in Los Angeles says their Saturday 6:30pm class shows up under Sunday in the week calendar. Berlin looks fine. Can you find out why and fix it?',
        steps: [
          bash('rg -n "toISOString|getDay|startsAt" src', `src/calendar/ClassCard.tsx:7:  const time = new Date(cls.startsAt).toLocaleTimeString();
src/calendar/days.ts:4:  return Map.groupBy(classes, (cls) => new Date(cls.startsAt).toISOString().slice(0, 10));
src/types.ts:4:  startsAt: string;`, {
            thinking: 'Evening in Los Angeles is already the next day in UTC. If the grouping uses the UTC date, a 6:30pm class moves to Sunday. Berlin is ahead of UTC, so its evening classes stay on the same day, which fits the report. Find where the day is computed.',
            text: 'Los Angeles evenings fall on the next day in UTC, so I suspect the grouping uses the UTC date. I\'ll look for where the day is computed.',
          }),
          readText('src/calendar/days.ts', DAYS_WITH_BUG),
          edit('src/calendar/days.ts', DAYS_WITH_BUG.split('\n').slice(2, 5).join('\n'), `/** The calendar day of a moment in the studio's time zone, such as "2026-03-08". */
export function dayKey(moment: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(moment);
}

export function groupByDay(classes: StudioClass[], timeZone: string): Map<string, StudioClass[]> {
  return Map.groupBy(classes, (cls) => dayKey(new Date(cls.startsAt), timeZone));
}`, {
            thinking: 'toISOString() always gives the UTC date. The studio has a timeZone field, so group by the day in that zone. The browser zone would be wrong too: a member who is travelling should still see the studio\'s day.',
            text: 'That\'s it: `toISOString()` gives the UTC date. The day should come from the **studio\'s** time zone. The browser\'s zone would be wrong too, because a member who is travelling would see other days than the studio.',
          }),
          edit('src/calendar/WeekCalendar.tsx', 'const byDay = groupByDay(classes);', 'const byDay = groupByDay(classes, timeZone);'),
          write('src/calendar/days.test.ts', DAYS_TEST, { text: 'Now a test with one moment that falls on different days in different zones.' }),
          bash('npm test', ` ✓ src/calendar/days.test.ts (3 tests) 9ms
 ✓ src/calendar/ClassCard.test.tsx (4 tests) 41ms
 ✓ src/calendar/WeekCalendar.test.tsx (6 tests) 88ms

 Test Files  3 passed (3)
      Tests  13 passed (13)
   Duration  1.42s`),
          say(`Fixed. The calendar grouped classes by their **UTC date**, so any class that starts after 4pm in Los Angeles moved to the next day.

| Class starts at | Los Angeles | UTC | Shown before | Shown now |
| --- | --- | --- | --- | --- |
| \`2026-03-08T02:30Z\` | Sat 6:30 PM | Sun 2:30 AM | Sunday ❌ | Saturday ✅ |
| \`2026-03-07T18:00Z\` | Sat 10:00 AM | Sat 6:00 PM | Saturday | Saturday |

The day now comes from the studio's time zone:

\`\`\`ts
export function dayKey(moment: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(moment);
}
\`\`\`

- \`days.ts\` has the new \`dayKey()\`, and \`groupByDay()\` uses it
- \`WeekCalendar.tsx\` passes the studio's time zone
- \`days.test.ts\` checks one moment in three time zones

All 13 tests pass.`),
        ],
      },
      {
        user: 'nice. does the time on the card have the same problem?',
        steps: [
          readText('src/calendar/ClassCard.tsx', `import type { StudioClass } from '../types';

export function ClassCard({ cls }: { cls: StudioClass }) {
  const free = cls.capacity - cls.booked;
  const time = new Date(cls.startsAt).toLocaleTimeString();
  return (
    <article className="class-card" data-full={free === 0}>
`, { thinking: 'toLocaleTimeString() without a timeZone uses the browser zone. Check the card.' }),
          edit('src/calendar/ClassCard.tsx', 'const time = new Date(cls.startsAt).toLocaleTimeString();', "const time = new Intl.DateTimeFormat('en', { timeZone, timeStyle: 'short' }).format(new Date(cls.startsAt));", {
            text: 'Yes, in a milder form. The card uses the browser\'s time zone, so it is right at home and wrong when you travel. I\'ll use the studio\'s zone there as well.',
          }),
          bash('npm test && npm run lint', ` Test Files  3 passed (3)
      Tests  13 passed (13)

> studio-web@ lint
> eslint src`),
          say('Fixed too. The card now shows the studio\'s local time, for example **6:30 PM** instead of **3:30 AM** for someone looking from Berlin. It also drops the seconds.'),
        ],
      },
      {
        user: 'great, commit both',
        steps: [
          bash('git add -A && git commit -q -F - <<\'MSG\'\nfix: show classes on the studio\'s day and at the studio\'s time\n\nThe calendar grouped classes by their UTC date, so evening classes in\nAmerica moved to the next day.\nMSG\ngit log --oneline -1', "4be1c07 fix: show classes on the studio's day and at the studio's time"),
          say('Committed as `4be1c07` on `fix/calendar-days`.'),
        ],
      },
    ],
  },
  saved: [
    {
      model: 'anthropic/claude-sonnet-5-6', thinking: 'medium', daysAgo: 1, time: '16:12', context: 41_000,
      parts: [{
        user: 'the calendar page takes 3s to become usable on my phone, what is in the bundle?',
        steps: [
          bash('npx vite-bundle-visualizer --template raw-data | jq -r .top', `moment-timezone   312 kB
react-dom         138 kB
lodash             71 kB
src                44 kB`),
          bash('rg -n "moment|lodash" src', `src/lib/format.ts:1:import moment from 'moment-timezone';
src/lib/sort.ts:1:import _ from 'lodash';`),
          say('Two libraries make up most of it, and each is used in one place:\n\n| Library | Size | Used for | Replacement |\n| --- | ---: | --- | --- |\n| `moment-timezone` | 312 kB | one date label | `Intl.DateTimeFormat` |\n| `lodash` | 71 kB | `sortBy` | `toSorted()` |\n\nRemoving both takes the bundle from **565 kB to 182 kB**. Want me to do it?'),
        ],
      }, {
        user: 'yes please',
        steps: [
          bash('npm uninstall moment-timezone lodash && npm run build', 'removed 3 packages\ndist/assets/index-B7xk2.js   181.92 kB │ gzip: 58.31 kB\n✓ built in 1.88s'),
          say('Done. The bundle is now **182 kB** (58 kB gzipped), down from 565 kB.'),
        ],
      }],
    },
    {
      name: 'Keyboard navigation in the week view',
      model: 'anthropic/claude-opus-5-6', thinking: 'high', daysAgo: 3, time: '10:40', context: 63_000,
      parts: [{
        user: 'Make the week calendar usable with the keyboard only: arrows move between classes, Enter opens one.',
        steps: [
          read('src/calendar/WeekCalendar.tsx', { thinking: 'One tab stop for the grid, arrow keys inside it.' }),
          bash('npm test', ' Test Files  4 passed (4)\n      Tests  21 passed (21)'),
          say('The calendar is now one tab stop, and the arrow keys move inside it:\n\n- **← →** go to the nearest class on the previous or next day\n- **↑ ↓** move within a day\n- **Enter** opens the class, and **Esc** returns to where you were\n\nI checked it with VoiceOver: it reads the day, the time and the free spots.'),
        ],
      }, { user: 'perfect', steps: [say('Glad it works for you.')] }],
    },
    {
      model: 'google/gemini-4-neon', thinking: 'medium', daysAgo: 6, time: '14:05', context: 28_000,
      parts: [{
        user: 'Dark mode: the full classes are almost unreadable, fix the contrast',
        steps: [
          read('src/calendar/calendar.css'),
          say('The card gets `opacity: 0.65`, which also fades its text. On the dark background that leaves a contrast of **2.9:1**, and body text needs 4.5:1. I\'ll fade only the border and keep the text at full strength.'),
        ],
      }, {
        user: 'ok do that',
        steps: [
          edit('src/calendar/calendar.css', '.class-card[data-full="true"] { opacity: 0.65; }', '.class-card[data-full="true"] { border-style: dashed; color: var(--text-muted); }'),
          say('Full classes now have a dashed border and muted text with a contrast of **5.6:1** in dark mode and 6.1:1 in light mode.'),
        ],
      }],
    },
  ],
  live: [
    {
      user: 'Show a friendly message for days with no classes',
      steps: [
        read('src/calendar/WeekCalendar.tsx', {
          thinking: 'An empty day renders only its heading, which looks like something failed to load. Add a short message per day. Check how the component builds its days first.',
          text: 'I\'ll look at how the calendar renders a day.',
        }),
        edit('src/calendar/WeekCalendar.tsx', `          {(byDay.get(day.key) ?? []).map((cls) => (
            <ClassCard key={cls.id} cls={cls} timeZone={timeZone} />
          ))}`, `          {byDay.get(day.key)?.map((cls) => (
            <ClassCard key={cls.id} cls={cls} timeZone={timeZone} />
          )) ?? <p className="calendar-empty">No classes. Enjoy the rest day!</p>}`, {
          text: 'An empty day shows only its heading, which looks as if something failed to load. I\'ll add a message in its place.',
        }),
        edit('src/calendar/calendar.css', '.class-card[data-full="true"]', '.calendar-empty { color: var(--text-muted); font-size: 0.9rem; }\n.class-card[data-full="true"]'),
        bash('npm test -- WeekCalendar', ` RUN  v3.2.4

 ✓ src/calendar/WeekCalendar.test.tsx (6 tests) 91ms
   ✓ shows seven days starting today
   ✓ groups classes by the studio's day
   ✓ sorts classes by time

 Test Files  1 passed (1)
      Tests  6 passed (6)
   Duration  988ms`, { lineDelay: 220 }),
        say(`Days without classes now say **"No classes. Enjoy the rest day!"** in muted text.

- \`WeekCalendar.tsx\` shows the message when a day has no classes
- \`calendar.css\` styles it with the existing \`--text-muted\` color, so it works in dark mode too

The calendar's tests pass. The loading state is separate, so the message never flashes while classes are still loading.`),
      ],
    },
  ],
};
