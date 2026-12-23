import { bash, edit, filesOf, say } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('platform-infra');

export const platformInfra: Project = {
  name: 'platform-infra',
  open: {
    name: 'Staging database is running out of disk',
    model: 'openai/gpt-6.3-astra', thinking: 'medium', minutesAgo: 21, context: 39_000,
    parts: [{
      user: 'Got an alert that bookings-staging is at 88% disk. How fast is it growing?',
      steps: [
        bash('./scripts/metric.sh FreeStorageSpace bookings-staging --days 14 --step 2d', `date         free
2026-12-08   31.2 GB
2026-12-10   28.4 GB
2026-12-12   25.1 GB
2026-12-14   21.9 GB
2026-12-16   18.6 GB
2026-12-18   15.3 GB
2026-12-20   12.0 GB`),
        read('runbooks/database-storage.md'),
        say('It loses about **1.6 GB a day**, so the remaining 12 GB last roughly **one week**, until December 28.\n\nThe growth started when the load tests began writing to staging. The runbook says to raise the storage and turn on autoscaling, and neither needs downtime.'),
      ],
    }],
    start: {
      user: 'Raise it to 200 GB and let it grow to 500 on its own. Apply it to staging.',
      steps: [
        edit('envs/staging/main.tf', '  storage_gb     = 100', '  storage_gb     = 200\n  max_storage_gb = 500', {
          thinking: 'The module already has max_storage_gb, and production uses it. Change only staging, then plan to confirm that the database is updated in place and not replaced.',
          text: 'The module already supports autoscaling, and production uses it. I\'ll change only staging.',
        }),
        bash('terraform -chdir=envs/staging plan -out=storage.tfplan', `Terraform will perform the following actions:

  # module.database.aws_db_instance.this will be updated in-place
  ~ resource "aws_db_instance" "this" {
        id                    = "bookings-staging"
      ~ allocated_storage     = 100 -> 200
      ~ max_allocated_storage = 0 -> 500
    }

Plan: 0 to add, 1 to change, 0 to destroy.

Saved the plan to: storage.tfplan`),
        bash('terraform apply storage.tfplan', `module.database.aws_db_instance.this: Modifying... [id=bookings-staging]
module.database.aws_db_instance.this: Still modifying... [10s elapsed]
module.database.aws_db_instance.this: Still modifying... [20s elapsed]
module.database.aws_db_instance.this: Modifications complete after 24s

Apply complete! Resources: 0 added, 1 changed, 0 destroyed.`, {
          text: 'The plan changes the database **in place** and destroys nothing, so I\'ll apply exactly this plan.',
          lineDelay: 900,
        }),
        say('Done. `bookings-staging` now has **200 GB** and grows on its own up to **500 GB**. It went from 88% full to 44%.\n\nThe load tests still write about 1.6 GB a day. Cleaning up after each run would keep staging small.'),
      ],
      refused: 'Understood, I did not apply it. The change is in `envs/staging/main.tf`, and the plan is saved as `storage.tfplan`, so you can review it and apply it later.\n\nAt the current growth there is about **one week** left.',
    },
  },
  saved: [
    {
      model: 'openai/gpt-6.3-astra', thinking: 'high', daysAgo: 2, time: '17:44', context: 71_000,
      parts: [{
        user: 'bookings-api pods in production restarted 14 times today, why?',
        steps: [
          bash('kubectl get pods -l app=bookings-api', 'NAME                            READY   STATUS    RESTARTS       AGE\nbookings-api-6c9f7d5b8b-2xkqp   1/1     Running   5 (22m ago)    9h\nbookings-api-6c9f7d5b8b-8wz4n   1/1     Running   4 (41m ago)    9h\nbookings-api-6c9f7d5b8b-q7r2m   1/1     Running   5 (13m ago)    9h'),
          bash('kubectl describe pod bookings-api-6c9f7d5b8b-2xkqp | rg -A4 "Last State"', '    Last State:     Terminated\n      Reason:       OOMKilled\n      Exit Code:    137\n      Started:      Sun, 20 Dec 2026 16:58:11 +0000\n      Finished:     Sun, 20 Dec 2026 17:22:40 +0000'),
          say('They run out of memory: every restart is an **OOMKilled**, about 25 minutes after the start. The limit has not changed in months, but this morning\'s release added the PDF export, which keeps whole files in memory.\n\n**Now:** raise the limit from 512 MB to 1 GB to stop the restarts.\n**Next:** stream the PDF instead of building it in memory.'),
        ],
      }, { user: 'raise the limit, I\'ll open an issue for the export', steps: [
        bash('terraform -chdir=envs/production plan', 'Plan: 0 to add, 1 to change, 0 to destroy.'),
        say('The plan is ready and changes only the memory limit. The pods restart one at a time, so there is no downtime.'),
      ] }],
    },
    {
      name: 'Rotate the staging certificates',
      model: 'anthropic/claude-sonnet-5-6', thinking: 'medium', daysAgo: 7, time: '10:15', context: 31_000,
      parts: [{
        user: 'Which certificates expire in the next 30 days?',
        steps: [
          bash('kubectl get certificates -A -o wide', 'NAMESPACE   NAME             READY   EXPIRES\nstaging     api-tls          True    2026-12-29\nstaging     web-tls          True    2026-12-29\nproduction  api-tls          True    2027-02-14'),
          say('Two, both on staging: `api-tls` and `web-tls` expire on **December 29**. They should have renewed two weeks ago. The renewal fails because its DNS token has expired.'),
        ],
      }, { user: 'new token is in place', steps: [
        bash('cmctl renew api-tls web-tls -n staging', 'Manually triggered issuance of Certificate staging/api-tls\nManually triggered issuance of Certificate staging/web-tls'),
        say('Both renewed and are valid until **March 15**. The next renewal runs on its own.'),
      ] }],
    },
    {
      model: 'openrouter/z-ai/glm-5.4', thinking: 'high', daysAgo: 13, time: '13:30', context: 44_000,
      parts: [{
        user: 'what would it cost to run the preview environments on spot instances?',
        steps: [
          bash('./scripts/cost.sh --tag env=preview --month 2026-11', 'on-demand   412.80 USD\nhours       2,580'),
          say('About **$130 a month instead of $413**, a saving of roughly 68%.\n\n| | On demand | Spot |\n| --- | ---: | ---: |\n| Price per hour | $0.160 | $0.051 |\n| November | $413 | $132 |\n\nA spot instance can disappear with two minutes\' notice. For previews that means a short restart, which seems fine.'),
        ],
      }, { user: 'agreed, lets do it next sprint', steps: [say('Sounds good. The change is one node group and a toleration on the preview pods.')] }],
    },
  ],
  live: [],
};
