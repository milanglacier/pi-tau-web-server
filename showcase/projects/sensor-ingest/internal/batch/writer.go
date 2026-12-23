package batch

import (
	"context"
	"sync"
	"time"

	"example.com/sensor-ingest/internal/store"
)

type Options struct {
	Size  int
	Queue int
}

// Writer groups readings into batches. Add blocks while the queue is full,
// so a slow database slows the consumer down instead of filling memory.
type Writer struct {
	db    *store.DB
	opts  Options
	queue chan store.Reading
	done  sync.WaitGroup
}

func NewWriter(db *store.DB, opts Options) *Writer {
	w := &Writer{db: db, opts: opts, queue: make(chan store.Reading, opts.Queue)}
	w.done.Add(1)
	go w.run()
	return w
}

func (w *Writer) Add(ctx context.Context, r store.Reading) error {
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
}

func (w *Writer) run() {
	defer w.done.Done()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	batch := make([]store.Reading, 0, w.opts.Size)
	for {
		select {
		case r, ok := <-w.queue:
			if !ok {
				w.db.Insert(context.Background(), batch)
				return
			}
			if batch = append(batch, r); len(batch) < w.opts.Size {
				continue
			}
		case <-tick.C:
		}
		w.db.Insert(context.Background(), batch)
		batch = batch[:0]
	}
}
