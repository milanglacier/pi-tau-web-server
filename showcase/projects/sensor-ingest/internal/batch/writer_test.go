package batch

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
