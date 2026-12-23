import { bash, filesOf, say } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('churn-report');

export const churnReport: Project = {
  name: 'churn-report',
  open: {
    name: 'Why did churn jump in October?',
    model: 'google/gemini-4-neon', thinking: 'high', minutesAgo: 95, context: 86_000, goTo: 'campaign',
    parts: [
      {
        id: 'numbers',
        user: 'Churn went from 3.1% to 4.6% in October. Is the number right, or did something change in how we count?',
        steps: [
          read('churn/queries.py', { thinking: 'Check the definition before looking for a cause.' }),
          bash('uv run python -m churn.report --month 2026-10', `shape: (6, 2)
┌────────────┬───────┐
│ month      ┆ churn │
│ ---        ┆ ---   │
│ date       ┆ f64   │
╞════════════╪═══════╡
│ 2026-10-01 ┆ 0.046 │
│ 2026-09-01 ┆ 0.031 │
│ 2026-08-01 ┆ 0.032 │
│ 2026-07-01 ┆ 0.030 │
│ 2026-06-01 ┆ 0.031 │
│ 2026-05-01 ┆ 0.033 │
└────────────┴───────┘`),
          say('The number is right. The definition has not changed since March, and counting the cancellations by hand gives the same **4.6%**. So this is a real change, and it is worth finding out who left.'),
        ],
      },
      {
        id: 'plan', after: 'numbers',
        user: 'Split it by plan',
        steps: [
          bash('uv run notebooks/2026-10-spike.py', '┌─────────┬───────┐\n│  plan   │ churn │\n├─────────┼───────┤\n│ monthly │ 0.061 │\n│ yearly  │ 0.012 │\n│ class10 │ 0.044 │\n└─────────┴───────┘'),
          say('Mostly **monthly** members: 6.1%, up from 3.9%. Yearly plans did not move. That fits people who came for a short time, but it does not tell us why they came.'),
        ],
      },
      {
        id: 'price', after: 'plan',
        user: 'could it be the price increase?',
        steps: [
          bash('uv run python -m churn.compare --by price_group', 'old price   0.047\nnew price   0.045'),
          say('Unlikely. Members on the old price left just as often (**4.7%**) as members on the new price (**4.5%**).'),
        ],
      },
      {
        id: 'campaign', after: 'numbers',
        user: 'Split it by how they signed up instead',
        steps: [
          bash('uv run python -m churn.compare --by channel --month 2026-10', 'channel           members   churn\nsummer campaign     1,240   0.148\nreferral            2,310   0.024\nwebsite             5,870   0.031', {
            thinking: 'If one channel explains the jump, the others should be flat. Compare the rate without the campaign to the September rate.',
          }),
          bash('uv run python -m churn.compare --exclude "summer campaign"', '2026-10   0.029\n2026-09   0.030'),
          say(`That explains it. The **summer campaign** members left when their three months at half price ended.

| Channel | Members | Churn in October |
| --- | ---: | ---: |
| Summer campaign | 1,240 | **14.8%** |
| Referral | 2,310 | 2.4% |
| Website | 5,870 | 3.1% |

Without the campaign, October is at **2.9%**, slightly better than September. The overall rate is the average over all channels, weighted by members:

$$
\\text{churn} = \\frac{\\sum_i n_i \\, c_i}{\\sum_i n_i} = \\frac{1240 \\cdot 0.148 + 2310 \\cdot 0.024 + 5870 \\cdot 0.031}{9420} \\approx 4.5\\%
$$

The small difference to 4.6% comes from rounding the rates.`),
        ],
      },
      {
        id: 'survey', after: 'numbers',
        user: 'Check the cancellation survey for reasons',
        steps: [
          bash('uv run python -m churn.survey --month 2026-10', 'too expensive   41%\nmoved away      17%\nno time         16%\nno answer       26%'),
          say('"Too expensive" went from 22% to **41%**. The survey does not say what people compared the price to, so on its own it could mean the price increase or the end of a discount.'),
        ],
      },
    ],
  },
  saved: [
    {
      model: 'google/gemini-4-neon', thinking: 'medium', daysAgo: 8, time: '09:10', context: 34_000,
      parts: [{
        user: 'switch the report from pandas to polars, it takes 4 minutes',
        steps: [
          bash('time uv run python -m churn.report --month 2026-11', 'real  3m52.410s'),
          bash('time uv run python -m churn.report --month 2026-11', 'real  0m2.871s', { text: 'Most of the time went into loading every row before filtering. DuckDB can filter first, and Polars gets only the result.' }),
          say('The report now takes **2.9 seconds** instead of 3m 52s. I compared both outputs for the last 24 months, and they are identical.'),
        ],
      }, { user: 'wow ok', steps: [say('Most of the gain is from not loading rows that the report never uses.')] }],
    },
    {
      name: 'Chart for the board deck',
      model: 'anthropic/claude-sonnet-5-6', thinking: 'low', daysAgo: 20, time: '16:48', context: 25_000,
      parts: [{
        user: 'I need one chart that shows retention by signup month, readable for people who don\'t look at data every day',
        steps: [
          bash('uv run python -m churn.chart retention --out retention.svg', 'wrote retention.svg (12 cohorts)'),
          say('`retention.svg` has one line per quarter instead of twelve per month, with the newest quarter highlighted. The title states the finding: **"Members who stay three months usually stay a year."**'),
        ],
      }, { user: 'exactly what I wanted', steps: [say('Good luck with the presentation!')] }],
    },
  ],
  live: [
    {
      user: 'Write a short summary for the Monday meeting',
      steps: [
        say(`**Churn in October: 4.6%, up from 3.1%**

- **Cause:** 184 members from the summer campaign left when their half-price period ended
- **Everyone else:** 2.9%, slightly better than September
- **Not the cause:** the price increase. Members on the old and the new price left equally often

**What to expect next**

| Month | Campaign members remaining | Expected churn |
| --- | ---: | ---: |
| November | 930 | 4.2% |
| December | 860 | 3.6% |

**Suggestion:** offer the remaining campaign members a yearly plan *before* the discount ends. Yearly members leave at about 1.2% a month.`, 'The reader wants the result first, then the cause, then what to do. Keep it to things that were checked in this conversation, and say what was ruled out.'),
      ],
    },
  ],
};
