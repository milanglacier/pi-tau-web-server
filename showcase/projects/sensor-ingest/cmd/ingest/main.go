package main

import (
	"context"
	"log/slog"
	"os/signal"
	"syscall"

	"example.com/sensor-ingest/internal/batch"
	"example.com/sensor-ingest/internal/mqtt"
	"example.com/sensor-ingest/internal/store"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	db := store.MustOpen(ctx)
	writer := batch.NewWriter(db, batch.Options{Size: 500, Queue: 4096})
	if err := mqtt.Consume(ctx, writer.Add); err != nil {
		slog.Error("consumer stopped", "err", err)
	}
	writer.Close()
}
