import { bash, edit, filesOf, say } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('homelab');

export const homelab: Project = {
  name: 'homelab',
  saved: [
    {
      name: 'Restore test: photos from 2019',
      model: 'anthropic/claude-sonnet-5-6', thinking: 'medium', daysAgo: 2, time: '20:31', context: 33_000,
      parts: [{
        user: 'I want to know that my backups actually work. Restore the 2019 photos to the spare disk and compare them.',
        steps: [
          bash('restic restore latest --include /tank/photos/2019 --target /mnt/spare', 'restoring snapshot 8c1d02fa of [/tank/photos /tank/documents]\nSummary: Restored 4,218 files (31.442 GiB) in 6:12'),
          bash('diff -rq /tank/photos/2019 /mnt/spare/tank/photos/2019 && echo identical', 'identical'),
          say('Your backup works. All **4,218 files** (31.4 GB) came back in about six minutes, and every file is identical to the original.'),
        ],
      }, { user: 'love it. remind me how often I should do this?', steps: [say('Twice a year is plenty, with a different folder each time. The nightly job already checks 2% of the data, so it catches a failing disk much sooner.')] }],
    },
    {
      model: 'openrouter/z-ai/glm-5.4', thinking: 'high', daysAgo: 9, time: '21:14', context: 27_000,
      parts: [{
        user: 'photos.home.arpa works on wifi but not over the vpn',
        steps: [
          read('Caddyfile'),
          bash('dig +short photos.home.arpa @10.8.0.1', ''),
          say('The VPN hands out its own DNS server, and that one does not know `home.arpa`. Your phone reaches the server but cannot find its name. Point the VPN at the router\'s DNS instead:\n\n```ini\n[Interface]\nDNS = 192.168.1.1, home.arpa\n```'),
        ],
      }, { user: 'that was it, thanks', steps: [say('Good to hear. `papers.home.arpa` works over the VPN now too.')] }],
    },
    {
      model: 'anthropic/claude-haiku-5-5', thinking: 'low', daysAgo: 16, time: '19:02', context: 15_000,
      parts: [{
        user: 'keep monthly backups for a year instead of 3 months',
        steps: [
          edit('backup/backup.sh', '--keep-monthly 3', '--keep-monthly 12'),
          say('Monthly backups now stay for **12 months**. Based on how much changes each month, that needs about 40 GB more.'),
        ],
      }, { user: 'fine', steps: [say('It takes effect with tonight\'s backup.')] }],
    },
  ],
  live: [
    {
      user: 'Did last night\'s backup finish?',
      steps: [
        bash('journalctl -u restic-backup --since yesterday --no-pager -o cat', `Starting nightly backup...
using parent snapshot 5b7e90c1
Files:         132 new,    18 changed, 214,906 unmodified
Added to the repository: 1.284 GiB (1.197 GiB stored)
processed 215,056 files, 1.812 TiB in 4:37
snapshot e2a4417d saved
keep 7 daily, 5 weekly, 12 monthly snapshots
[0:41] 100.00%  1 / 1 packs repacked
read 2.0% of data packs
no errors were found
Finished nightly backup.`, { text: 'I\'ll check the log of the backup job.', lineDelay: 160 }),
        say(`Yes, it finished without errors at **03:06**.

| | |
| --- | --- |
| Snapshot | \`e2a4417d\` |
| New files | 132 |
| Added | 1.2 GB |
| Total | 1.8 TB in 215,056 files |

The check of a random 2% of the data also found no errors.`),
      ],
    },
  ],
};
