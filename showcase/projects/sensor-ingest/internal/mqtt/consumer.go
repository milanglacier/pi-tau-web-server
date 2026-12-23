package mqtt

import (
	"context"

	"example.com/sensor-ingest/internal/store"
)

// Consume passes every reading to handle and acknowledges it afterwards, so
// the broker sends a reading again when the service stops before storing it.
func Consume(ctx context.Context, handle func(context.Context, store.Reading) error) error {
	client, err := connect(ctx)
	if err != nil {
		return err
	}
	defer client.Close()
	for msg := range client.Messages(ctx) {
		reading, err := decode(msg.Payload)
		if err != nil {
			msg.Reject(err)
			continue
		}
		if err := handle(ctx, reading); err != nil {
			return err
		}
		msg.Ack()
	}
	return ctx.Err()
}
