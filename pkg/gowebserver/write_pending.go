// Copyright 2026 Cloudfra
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package gowebserver

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"sort"
	"sync"
	"time"
)

// writeQueueKeep is how long a finished item's state is kept for
// Status, after which it answers unknown.
const writeQueueKeep = 10 * time.Minute

// How long the queue waits on a commit that is running, which can hang
// (a stuck network mount). Variables, so that a test can shorten them.
var (
	// writeQueueCloseWait is the most Close waits for the commits to
	// finish; the server then stops without them.
	writeQueueCloseWait = 30 * time.Second
	// writeQueueUndoWait is the most Undo waits for a running commit;
	// it then answers pending, with no time left to undo it.
	writeQueueUndoWait = 5 * time.Second
)

// The states of a queued item, as the page is told them.
const (
	pendingStatePending   = "pending"
	pendingStateCommitted = "committed"
	pendingStateCanceled  = "canceled"
	pendingStateFailed    = "failed"
	pendingStateUnknown   = "unknown"
	// pendingStateStopping is Enqueue's answer once the queue is closed:
	// nothing was queued or done. It's never an item's state.
	pendingStateStopping = "stopping"
)

// writeClock is the queue's time, a fake one in tests.
type writeClock interface {
	Now() time.Time
	AfterFunc(d time.Duration, f func()) writeTimer
}

type writeTimer interface{ Stop() bool }

// realClock is the wall clock.
type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }

func (realClock) AfterFunc(d time.Duration, f func()) writeTimer {
	return time.AfterFunc(d, f)
}

// pendingStatus is one queued item's state, as the page is told it.
type pendingStatus struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	// State: pending, committed, canceled, failed, unknown.
	State     string `json:"state"`
	Remaining int64  `json:"remaining,omitempty"` // ms, pending only
	Error     string `json:"error,omitempty"`     // failed only
	Message   string `json:"message,omitempty"`
	// Entry is a committed upload's file as the page's lists take an
	// item (DirEntry.ListJS), so it patches them instead of loading
	// the folder again. Uploads only.
	Entry json.RawMessage `json:"entry,omitempty"`
	// Media is a committed upload's file as the page's media array
	// takes it (DirEntry.MediaJS) instead: a photo or a video joins
	// the grid, not the list, and one committed upload sends the page
	// one of the two.
	Media json.RawMessage `json:"media,omitempty"`
}

// pendingKey is what makes two queued items the same one.
type pendingKey struct {
	scope     any
	dir, name string
}

// pendingItem is one queued commit. Its fields after key are guarded by
// the queue's mutex.
type pendingItem struct {
	id     string
	key    pendingKey
	due    time.Time
	commit func() writeResult
	timer  writeTimer

	// running is set when the commit has been claimed to run; until it
	// finishes, the item is still pending to the page.
	running bool
	// state is pending until the item finishes.
	state  string
	result writeResult
	// done is closed when the item finishes (committed, failed or
	// canceled).
	done chan struct{}
}

// writeQueue holds each delete for its undo window, then commits it.
// It's process wide; nothing about it is written to disk.
type writeQueue struct {
	clock writeClock

	mu      sync.Mutex
	items   map[string]*pendingItem     // by id, pending and finished
	pending map[pendingKey]*pendingItem // pending only
	closed  bool
}

func newWriteQueue(clock writeClock) *writeQueue {
	return &writeQueue{
		clock:   clock,
		items:   map[string]*pendingItem{},
		pending: map[pendingKey]*pendingItem{},
	}
}

func newPendingID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err) // crypto/rand doesn't fail on supported platforms
	}
	return hex.EncodeToString(b[:])
}

// Enqueue queues commit to run after d. scope is the writeSetup the
// item belongs to (one per handler); a pending item with the same scope,
// dir and name is returned instead of queuing a second. scope is a map
// key and compared with ==, so it must be comparable (a pointer, a
// string): any other type panics.
func (q *writeQueue) Enqueue(scope any, dir, name string,
	d time.Duration, commit func() writeResult,
) pendingStatus {
	key := pendingKey{scope: scope, dir: dir, name: name}
	q.mu.Lock()
	if q.closed {
		// Stopping: nothing is committed now that Close has run, nor
		// queued to be lost.
		q.mu.Unlock()
		return pendingStatus{State: pendingStateStopping}
	}
	if it, ok := q.pending[key]; ok {
		st := q.statusLocked(it)
		q.mu.Unlock()
		return st
	}
	it := &pendingItem{
		id:     newPendingID(),
		key:    key,
		due:    q.clock.Now().Add(d),
		commit: commit,
		state:  pendingStatePending,
		done:   make(chan struct{}),
	}
	q.items[it.id] = it
	q.pending[key] = it
	it.timer = q.clock.AfterFunc(d, func() { q.fire(it) })
	st := q.statusLocked(it)
	q.mu.Unlock()
	return st
}

// fire is an item's timer: it commits the item unless it was undone or
// claimed by Close.
func (q *writeQueue) fire(it *pendingItem) {
	q.mu.Lock()
	if it.running || it.state != pendingStatePending {
		q.mu.Unlock()
		return
	}
	it.running = true
	q.mu.Unlock()
	q.run(it)
}

// run commits a claimed item, outside the lock, and records its outcome.
// A commit that panics has failed (io): the item still finishes, so
// that Undo and Close never wait on it for ever.
func (q *writeQueue) run(it *pendingItem) {
	res := writeResult{Error: "io", Message: writeMessages["io"]}
	defer func() {
		v := recover()
		if v != nil {
			slog.Error("A queued commit panicked", "panic", panicCategory(v))
		}
		state := pendingStateCommitted
		if !res.OK {
			state = pendingStateFailed
		}
		q.mu.Lock()
		q.finishLocked(it, state, res)
		q.mu.Unlock()
	}()
	res = it.commit()
}

// Stopping reports whether Close has been called: Enqueue refuses from
// then on.
func (q *writeQueue) Stopping() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.closed
}

// finishLocked records an item's outcome and forgets it writeQueueKeep
// later.
func (q *writeQueue) finishLocked(it *pendingItem, state string,
	res writeResult,
) {
	it.state = state
	it.result = res
	it.commit = nil
	if q.pending[it.key] == it {
		delete(q.pending, it.key)
	}
	close(it.done)
	q.clock.AfterFunc(writeQueueKeep, func() {
		q.mu.Lock()
		delete(q.items, it.id)
		q.mu.Unlock()
	})
}

// Undo cancels a pending item. An item whose commit is running answers
// the commit's outcome once it's done, or pending (with no time left)
// when it isn't within writeQueueUndoWait; a finished one, its outcome.
func (q *writeQueue) Undo(id string) pendingStatus {
	return q.UndoBy(id, time.Now().Add(writeQueueUndoWait))
}

// UndoBy is Undo waiting for a running commit until deadline at most, so
// that the undos of one request share one wait.
func (q *writeQueue) UndoBy(id string, deadline time.Time) pendingStatus {
	q.mu.Lock()
	it, ok := q.items[id]
	if !ok {
		q.mu.Unlock()
		return pendingStatus{ID: id, State: pendingStateUnknown}
	}
	if it.state == pendingStatePending && !it.running {
		it.timer.Stop()
		q.finishLocked(it, pendingStateCanceled, writeResult{})
	}
	if it.state != pendingStatePending {
		st := q.statusLocked(it)
		q.mu.Unlock()
		return st
	}
	st := q.statusLocked(it)
	q.mu.Unlock()
	select {
	case <-it.done:
		return q.Status(id)
	default:
	}
	wait := time.NewTimer(time.Until(deadline))
	defer wait.Stop()
	select {
	case <-it.done:
		return q.Status(id)
	case <-wait.C:
		// The commit hangs: the page keeps asking.
		return st
	}
}

// InScope reports whether id is an item (pending or finished) queued
// with scope.
func (q *writeQueue) InScope(scope any, id string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	it, ok := q.items[id]
	return ok && it.key.scope == scope
}

// Status is an item's state; unknown when it was never queued or
// finished more than writeQueueKeep ago.
func (q *writeQueue) Status(id string) pendingStatus {
	q.mu.Lock()
	defer q.mu.Unlock()
	it, ok := q.items[id]
	if !ok {
		return pendingStatus{ID: id, State: pendingStateUnknown}
	}
	return q.statusLocked(it)
}

func (q *writeQueue) statusLocked(it *pendingItem) pendingStatus {
	st := pendingStatus{ID: it.id, Name: it.key.name, State: it.state}
	switch it.state {
	case pendingStatePending:
		// A running commit (Close runs them before their time) can no
		// longer be undone.
		if left := it.due.Sub(q.clock.Now()); left > 0 && !it.running {
			st.Remaining = left.Milliseconds()
		}
	case pendingStateFailed:
		st.Error = it.result.Error
		st.Message = it.result.Message
	case pendingStateCommitted:
		st.Message = it.result.Message
	}
	return st
}

// Pending is by commit time; never nil.
func (q *writeQueue) Pending(scope any, dir string) []pendingStatus {
	q.mu.Lock()
	defer q.mu.Unlock()
	var items []*pendingItem
	for key, it := range q.pending {
		if key.scope == scope && key.dir == dir {
			items = append(items, it)
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if !items[i].due.Equal(items[j].due) {
			return items[i].due.Before(items[j].due)
		}
		return items[i].key.name < items[j].key.name
	})
	out := make([]pendingStatus, 0, len(items))
	for _, it := range items {
		out = append(out, q.statusLocked(it))
	}
	return out
}

// Close commits all pending now and waits for them, at most
// writeQueueCloseWait; a later Enqueue is refused (pendingStateStopping).
func (q *writeQueue) Close() {
	q.mu.Lock()
	q.closed = true
	claimed := make([]*pendingItem, 0, len(q.pending))
	all := make([]*pendingItem, 0, len(q.pending))
	for _, it := range q.pending {
		all = append(all, it)
		if !it.running {
			it.running = true
			it.timer.Stop()
			claimed = append(claimed, it)
		}
	}
	q.mu.Unlock()

	for _, it := range claimed {
		go q.run(it)
	}
	// Wait for them, and for the commits that were already running.
	wait := time.NewTimer(writeQueueCloseWait)
	defer wait.Stop()
	for _, it := range all {
		select {
		case <-it.done:
		case <-wait.C:
			left := 0
			for _, p := range all {
				select {
				case <-p.done:
				default:
					left++
				}
			}
			slog.Warn("Stopped without waiting for the deletes still running", "count", left, "waited", writeQueueCloseWait)
			return
		}
	}
}
