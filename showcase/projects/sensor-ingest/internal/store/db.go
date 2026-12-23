package store

import (
	"context"
	"time"
)

type Reading struct {
	Device string
	At     time.Time
	Value  float64
}

// Insert ignores readings that are already stored, because the broker can
// deliver one twice.
func (db *DB) Insert(ctx context.Context, batch []Reading) error {
	if len(batch) == 0 {
		return nil
	}
	return db.copyInto(ctx, "readings", batch, "ON CONFLICT (device, at) DO NOTHING")
}
