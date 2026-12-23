import { bash, edit, filesOf, readText, say, write } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('sensor-ingest');

const WRITER_WITH_LEAK = `func (w *Writer) Add(r store.Reading) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.batch = append(w.batch, r)
	if len(w.batch) >= w.opts.Size {
		batch := w.batch
		w.batch = nil
		go w.db.Insert(context.Background(), batch)
	}
}
`;

export const sensorIngest: Project = {
  name: 'sensor-ingest',
  open: {
    name: 'Memory grows until the service is killed',
    model: 'openai/gpt-6.2-sol', thinking: 'high', minutesAgo: 210, context: 223_000,
    parts: [
      {
        user: 'sensor-ingest gets killed for using too much memory about once a day, always in the evening. Here is a heap profile from right before: /tmp/heap.pb.gz',
        steps: [
          bash('go tool pprof -top -inuse_space /tmp/heap.pb.gz | head -8', `Type: inuse_space
Showing nodes accounting for 1.71GB, 96.4% of 1.77GB total
      flat  flat%   sum%        cum   cum%
    1.38GB 77.9% 77.9%     1.38GB 77.9%  batch.(*Writer).Add
    0.21GB 11.9% 89.8%     0.21GB 11.9%  mqtt.decode
    0.12GB  6.8% 96.6%     0.12GB  6.8%  runtime.malg`, { thinking: 'Start with what holds the memory.' }),
          readText('internal/batch/writer.go', WRITER_WITH_LEAK),
          say('Every full batch starts its own goroutine, and **nothing limits how many run at once**. In the evening the database is slower than the sensors, so batches pile up in memory until the service is killed.'),
        ],
      },
      {
        user: 'Can you reproduce it locally?',
        steps: [
          bash('go run ./cmd/loadtest --rate 8000 --db-latency 400ms --for 60s', ' 10s   heap  182 MB   goroutines   161\n 30s   heap  547 MB   goroutines   483\n 60s   heap 1.09 GB   goroutines   962'),
          say('Yes. With a database that answers in 400 ms, the heap grows by about **18 MB per second** and never comes back down.'),
        ],
      },
      {
        compaction: {
          tokensBefore: 241_300, tokensAfter: 18_400,
          summary: `## Goal

Stop \`sensor-ingest\` from running out of memory in the evening.

## Findings

- \`Writer.Add\` started one goroutine per batch without a limit
- With a slow database, the heap grows by about 18 MB per second
- The load test reproduces it: \`go run ./cmd/loadtest --rate 8000 --db-latency 400ms\`

## Decisions

- Use one writer goroutine and a queue with a fixed size
- Block the consumer while the queue is full. The broker keeps the messages, so nothing is lost

## Next steps

1. Rewrite \`internal/batch/writer.go\`
2. Write the rest of the queue when the service stops
3. Repeat the load test`,
        },
      },
      {
        user: 'Go with the fixed queue. Make sure we don\'t lose readings on shutdown.',
        steps: [
          read('internal/mqtt/consumer.go', { thinking: 'Messages are acknowledged after handle returns. With a queue, handle returns once the reading is queued, so readings in the queue are lost if the process dies hard. On a normal stop, Close has to write them. Check the consumer first.' }),
          edit('internal/batch/writer.go', WRITER_WITH_LEAK.trimEnd(), `func (w *Writer) Add(ctx context.Context, r store.Reading) error {
	select {
	case w.queue <- r:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Close writes what is left in the queue and waits for it to finish.
func (w *Writer) Close() {
	close(w.queue)
	w.done.Wait()
}`, { text: '`Add` now waits while the queue is full, and `Close` writes what is left before the service exits.' }),
          write('internal/batch/writer_test.go', `package batch

import "testing"

func TestCloseWritesTheRest(t *testing.T) {
	db := newFakeDB(t)
	w := NewWriter(db, Options{Size: 100, Queue: 10})
	for i := range 7 {
		w.Add(t.Context(), reading(i))
	}
	w.Close()
	if got := db.Count(); got != 7 {
		t.Fatalf("got %d readings, want 7", got)
	}
}
`),
          bash('go test -race ./...', 'ok  \texample.com/sensor-ingest/internal/batch\t0.412s\nok  \texample.com/sensor-ingest/internal/mqtt\t0.287s\nok  \texample.com/sensor-ingest/internal/store\t1.103s'),
          bash('go run ./cmd/loadtest --rate 8000 --db-latency 400ms --for 60s', ' 10s   heap   38 MB   goroutines    9\n 30s   heap   41 MB   goroutines    9\n 60s   heap   40 MB   goroutines    9'),
          say(`Memory now stays flat under the same load:

| After 60 s | Before | After |
| --- | ---: | ---: |
| Heap | 1.09 GB | **40 MB** |
| Goroutines | 962 | **9** |
| Readings lost on shutdown | up to 500 | **0** |

When the database is slow, the service now takes messages more slowly, and the broker keeps the rest. In last night's peak that would have been a delay of about **40 seconds**.`),
        ],
      },
      {
        user: 'What happens if the pod is killed hard, not stopped?',
        steps: [
          say('Then up to **4,096 readings** in the queue are lost, about half a second of data at the peak. The consumer confirms a message once it is in the queue, not once it is stored.\n\nTo close that gap, confirm a batch only after `Insert` succeeds. The broker would then send unconfirmed readings again, and the table already ignores duplicates:\n\n```go\nif err := w.db.Insert(ctx, batch.Readings); err == nil {\n\tbatch.AckAll()\n}\n```\n\nI would do it as a separate change, because it touches the consumer too.'),
        ],
      },
    ],
  },
  saved: [
    {
      model: 'openai/gpt-6.2-sol', thinking: 'medium', daysAgo: 4, time: '14:22', context: 52_000,
      parts: [{
        user: 'some devices send timestamps from the future, up to a year ahead. what should we do with them?',
        steps: [
          bash('psql -c "SELECT device, max(at) - now() AS ahead FROM readings GROUP BY 1 HAVING max(at) > now() + interval \'1 hour\'"', '  device  |     ahead\n ----------+---------------\n  th-0412  | 364 days\n  th-0977  | 364 days\n  th-1130  | 02:00:00'),
          say('Three devices, with two different causes:\n\n- `th-0412` and `th-0977` are exactly one **year** ahead, so their clock was set wrong at the factory\n- `th-1130` is two **hours** ahead, so it sends local time as UTC\n\nI suggest rejecting anything more than one hour ahead and counting it per device, so that broken clocks show up on the dashboard.'),
        ],
      }, { user: 'yes, do it', steps: [
        bash('go test ./internal/mqtt', 'ok  \texample.com/sensor-ingest/internal/mqtt\t0.291s'),
        say('Readings more than one hour ahead are now rejected and counted in `readings_rejected_total{device,reason}`.'),
      ] }],
    },
    {
      name: 'Upgrade to Go 1.25',
      model: 'anthropic/claude-haiku-5-5', thinking: 'low', daysAgo: 11, time: '11:55', context: 19_000,
      parts: [{
        user: 'upgrade to go 1.25 and fix whatever breaks',
        steps: [
          bash('go mod edit -go=1.25 && go mod tidy && go vet ./... && go test ./...', 'ok  \texample.com/sensor-ingest/internal/batch\t0.398s\nok  \texample.com/sensor-ingest/internal/mqtt\t0.276s\nok  \texample.com/sensor-ingest/internal/store\t1.088s'),
          say('Nothing broke. The service now reads its CPU limit from the container on its own, so I removed the `automaxprocs` dependency.'),
        ],
      }, { user: '👍', steps: [say('The Dockerfile and CI use 1.25 as well.')] }],
    },
  ],
  live: [
    {
      user: 'Add this to the changelog',
      steps: [
        read('CHANGELOG.md', { thinking: 'Users care about the restarts, not about goroutines. Match the style of the existing entries.' }),
        edit('CHANGELOG.md', '# Changelog\n', '# Changelog\n\n## Unreleased\n\n- The service no longer runs out of memory when the database is slow. It takes\n  readings more slowly instead, and the broker keeps the rest.\n- Readings that are still waiting are stored before the service stops.\n'),
        say('Added two entries under **Unreleased**. They describe what operators will notice: no more restarts in the evening, and no lost readings when the service stops.'),
      ],
    },
  ],
};
