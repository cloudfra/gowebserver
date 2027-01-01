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
	"bytes"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeClock is a writeClock whose time moves only with Advance, which
// fires the timers that come due, in order, on the caller's goroutine.
type fakeClock struct {
	mu     sync.Mutex
	now    time.Time
	timers []*fakeTimer
}

type fakeTimer struct {
	clock   *fakeClock
	due     time.Time
	f       func()
	stopped bool
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) AfterFunc(d time.Duration, f func()) writeTimer {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := &fakeTimer{clock: c, due: c.now.Add(d), f: f}
	c.timers = append(c.timers, t)
	return t
}

func (t *fakeTimer) Stop() bool {
	t.clock.mu.Lock()
	defer t.clock.mu.Unlock()
	if t.stopped {
		return false
	}
	t.stopped = true
	return true
}

// Advance moves the clock by d, firing each timer due by then.
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	end := c.now.Add(d)
	c.mu.Unlock()
	for {
		c.mu.Lock()
		sort.SliceStable(c.timers, func(i, j int) bool {
			return c.timers[i].due.Before(c.timers[j].due)
		})
		var next *fakeTimer
		for i, t := range c.timers {
			if t.stopped {
				continue
			}
			if t.due.After(end) {
				break
			}
			next = t
			c.timers = append(c.timers[:i:i], c.timers[i+1:]...)
			break
		}
		if next == nil {
			c.now = end
			c.timers = live(c.timers)
			c.mu.Unlock()
			return
		}
		next.stopped = true
		if next.due.After(c.now) {
			c.now = next.due
		}
		c.mu.Unlock()
		next.f()
	}
}

func live(ts []*fakeTimer) []*fakeTimer {
	out := ts[:0]
	for _, t := range ts {
		if !t.stopped {
			out = append(out, t)
		}
	}
	return out
}

// counted is a commit that counts its calls and returns result.
func counted(result writeResult) (func() writeResult, *atomic.Int32) {
	var n atomic.Int32
	return func() writeResult {
		n.Add(1)
		return result
	}, &n
}

func TestQueueCommitsAfter(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, n := counted(writeResult{Path: "a/x", OK: true})

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	require.NotEmpty(t, st.ID)
	assert.Len(t, st.ID, 32)
	assert.Equal(t, "pending", st.State)
	assert.Equal(t, int64(15000), st.Remaining)
	assert.Equal(t, "x", st.Name)

	clock.Advance(14 * time.Second)
	st = q.Status(st.ID)
	assert.Equal(t, "pending", st.State)
	assert.Equal(t, int64(1000), st.Remaining)
	assert.Equal(t, int32(0), n.Load())

	clock.Advance(time.Second)
	assert.Equal(t, int32(1), n.Load())
	st = q.Status(st.ID)
	assert.Equal(t, "committed", st.State)
	assert.Zero(t, st.Remaining)
}

func TestQueueUndo(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, n := counted(writeResult{OK: true})

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	clock.Advance(5 * time.Second)
	st = q.Undo(st.ID)
	assert.Equal(t, "canceled", st.State)
	assert.Zero(t, st.Remaining)

	clock.Advance(20 * time.Second)
	assert.Equal(t, int32(0), n.Load())
	assert.Equal(t, "canceled", q.Status(st.ID).State)
	// A second undo answers the same.
	assert.Equal(t, "canceled", q.Undo(st.ID).State)
}

func TestQueueUndoTooLate(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, n := counted(writeResult{OK: true})

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	clock.Advance(15 * time.Second)
	assert.Equal(t, "committed", q.Undo(st.ID).State)
	assert.Equal(t, int32(1), n.Load())
}

func TestQueueFailed(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, _ := counted(writeResult{
		Path: "a/x", OK: false, Error: "not-found", Message: "x is gone",
	})

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	clock.Advance(15 * time.Second)
	st = q.Status(st.ID)
	assert.Equal(t, "failed", st.State)
	assert.Equal(t, "not-found", st.Error)
	assert.Equal(t, "x is gone", st.Message)
}

func TestQueueSameItem(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, n := counted(writeResult{OK: true})

	scope1, scope2 := new(int), new(int)
	a := q.Enqueue(scope1, "a", "x", 15*time.Second, commit)
	clock.Advance(5 * time.Second)
	b := q.Enqueue(scope1, "a", "x", 15*time.Second, commit)
	assert.Equal(t, a.ID, b.ID)
	// The first window still holds.
	assert.Equal(t, int64(10000), b.Remaining)

	c := q.Enqueue(scope2, "a", "x", 15*time.Second, commit)
	assert.NotEqual(t, a.ID, c.ID)

	clock.Advance(time.Minute)
	assert.Equal(t, int32(2), n.Load())

	// Once committed, the same name queues anew.
	d := q.Enqueue(scope1, "a", "x", 15*time.Second, commit)
	assert.NotEqual(t, a.ID, d.ID)
	assert.Equal(t, "pending", d.State)
}

func TestQueuePending(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, _ := counted(writeResult{OK: true})

	scope := new(int)
	late := q.Enqueue(scope, "a", "late", 15*time.Second, commit)
	soon := q.Enqueue(scope, "a", "soon", 5*time.Second, commit)
	q.Enqueue(scope, "b", "other", 15*time.Second, commit)
	q.Enqueue(new(int), "a", "elsewhere", 15*time.Second, commit)

	got := q.Pending(scope, "a")
	require.Len(t, got, 2)
	assert.Equal(t, soon.ID, got[0].ID)
	assert.Equal(t, "soon", got[0].Name)
	assert.Equal(t, int64(5000), got[0].Remaining)
	assert.Equal(t, late.ID, got[1].ID)
	assert.Equal(t, "late", got[1].Name)
	assert.Equal(t, "pending", got[1].State)

	clock.Advance(5 * time.Second)
	got = q.Pending(scope, "a")
	require.Len(t, got, 1)
	assert.Equal(t, late.ID, got[0].ID)

	empty := q.Pending(scope, "nothing")
	assert.NotNil(t, empty)
	assert.Empty(t, empty)
}

func TestQueueForgets(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, _ := counted(writeResult{OK: true})

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	undone := q.Enqueue("", "a", "y", 15*time.Second, commit)
	q.Undo(undone.ID)
	clock.Advance(15 * time.Second)
	assert.Equal(t, "committed", q.Status(st.ID).State)

	clock.Advance(writeQueueKeep - time.Second)
	assert.Equal(t, "committed", q.Status(st.ID).State)

	clock.Advance(2 * time.Second)
	assert.Equal(t, "unknown", q.Status(st.ID).State)
	assert.Equal(t, st.ID, q.Status(st.ID).ID)
	assert.Equal(t, "unknown", q.Status(undone.ID).State)
	assert.Equal(t, "unknown", q.Undo(st.ID).State)
	assert.Equal(t, "unknown", q.Status("0123456789abcdef").State)
}

func TestQueueClose(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, n := counted(writeResult{OK: true})

	a := q.Enqueue("", "a", "x", 15*time.Second, commit)
	b := q.Enqueue("", "a", "y", time.Hour, commit)
	q.Close()
	assert.Equal(t, int32(2), n.Load())
	assert.Equal(t, "committed", q.Status(a.ID).State)
	assert.Equal(t, "committed", q.Status(b.ID).State)

	// The timers no longer commit a second time. Advance also fires the
	// forget timers (writeQueueKeep) of a and b: their states are gone.
	clock.Advance(2 * time.Hour)
	assert.Equal(t, int32(2), n.Load())

	// A delete asked for after Close is refused: nothing is committed
	// without its window, nor queued to be lost.
	assert.True(t, q.Stopping())
	c := q.Enqueue("", "a", "z", 15*time.Second, commit)
	assert.Equal(t, pendingStatus{State: "stopping"}, c)
	assert.Equal(t, int32(2), n.Load())
	assert.Empty(t, q.Pending("", "a"))

	q.Close() // twice is fine
}

// A commit that panics has failed: Undo and Close don't wait on it.
func TestQueueCommitPanics(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit := func() writeResult { panic("/home/someone/secret.txt") }

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	clock.Advance(15 * time.Second)
	got := q.Status(st.ID)
	assert.Equal(t, "failed", got.State)
	assert.Equal(t, "io", got.Error)

	undone := make(chan pendingStatus)
	go func() { undone <- q.Undo(st.ID) }()
	select {
	case u := <-undone:
		assert.Equal(t, "failed", u.State)
	case <-time.After(5 * time.Second):
		t.Fatal("Undo blocked on a commit that panicked")
	}

	// One Close commits (and panics) on its own goroutines.
	other := q.Enqueue("", "a", "y", time.Hour, commit)
	closed := make(chan struct{})
	go func() {
		q.Close()
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("Close blocked on a commit that panicked")
	}
	assert.Equal(t, "failed", q.Status(other.ID).State)
	assert.Equal(t, "io", q.Status(other.ID).Error)
}

// With the real clock, an Undo racing its item's timer either cancels it
// (the commit never runs) or answers it committed (it ran once).
func TestQueueRealClockRace(t *testing.T) {
	q := newWriteQueue(realClock{})
	const items = 200
	runs := make([]atomic.Int32, items)
	ids := make([]string, items)
	for i := range items {
		st := q.Enqueue("", "a", fmt.Sprint(i), time.Millisecond, func() writeResult {
			runs[i].Add(1)
			return writeResult{OK: true}
		})
		require.Equal(t, "pending", st.State)
		ids[i] = st.ID
	}
	states := make([]string, items)
	var wg sync.WaitGroup
	for i := range items {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%3 == 0 {
				time.Sleep(time.Duration(i%5) * 300 * time.Microsecond)
			}
			states[i] = q.Undo(ids[i]).State
		}()
	}
	wg.Wait()
	q.Close()
	count := map[string]int{}
	for _, s := range states {
		count[s]++
	}
	t.Logf("Undo answered %v", count)
	for i := range items {
		switch states[i] {
		case "canceled":
			assert.Equal(t, int32(0), runs[i].Load(), "item %d canceled", i)
		case "committed":
			assert.Equal(t, int32(1), runs[i].Load(), "item %d committed", i)
		default:
			t.Errorf("item %d: Undo answered %q", i, states[i])
		}
		// What Undo answered is what the item stays.
		assert.Equal(t, states[i], q.Status(ids[i]).State, "item %d", i)
	}
}

func TestQueueUndoDuringCommit(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	started := make(chan struct{})
	release := make(chan struct{})
	commit := func() writeResult {
		close(started)
		<-release
		return writeResult{OK: true}
	}

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	go clock.Advance(15 * time.Second)
	<-started

	undone := make(chan pendingStatus)
	go func() { undone <- q.Undo(st.ID) }()
	select {
	case got := <-undone:
		t.Fatalf("Undo returned %+v during the commit", got)
	case <-time.After(50 * time.Millisecond):
	}
	// Status doesn't wait.
	assert.Equal(t, "pending", q.Status(st.ID).State)

	close(release)
	got := <-undone
	assert.Equal(t, "committed", got.State)
}

func TestQueueCloseDuringCommit(t *testing.T) {
	clock := newFakeClock()
	q := newWriteQueue(clock)
	started := make(chan struct{})
	release := make(chan struct{})
	var n atomic.Int32
	commit := func() writeResult {
		n.Add(1)
		close(started)
		<-release
		return writeResult{OK: true}
	}

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	go clock.Advance(15 * time.Second)
	<-started

	closed := make(chan struct{})
	go func() {
		q.Close()
		close(closed)
	}()
	select {
	case <-closed:
		t.Fatal("Close returned during the commit")
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	<-closed
	assert.Equal(t, "committed", q.Status(st.ID).State)
	assert.Equal(t, int32(1), n.Load())
}

func TestQueueRealClock(t *testing.T) {
	q := newWriteQueue(realClock{})
	done := make(chan struct{})
	st := q.Enqueue("", "a", "x", time.Millisecond, func() writeResult {
		close(done)
		return writeResult{OK: true}
	})
	<-done
	q.Close()
	assert.Equal(t, "committed", q.Status(st.ID).State)
}

// shortWait sets *v, one of the queue's waits, to d for the test.
func shortWait(t *testing.T, v *time.Duration, d time.Duration) {
	t.Helper()
	old := *v
	*v = d
	t.Cleanup(func() { *v = old })
}

// blocking is a commit that says when it starts and returns once
// released (at the end of the test at the latest).
func blocking(t *testing.T) (commit func() writeResult, started chan struct{}, release func()) {
	t.Helper()
	started, released := make(chan struct{}), make(chan struct{})
	var once sync.Once
	release = func() { once.Do(func() { close(released) }) }
	t.Cleanup(release)
	return func() writeResult {
		close(started)
		<-released
		return writeResult{OK: true}
	}, started, release
}

// An Undo of a commit that hangs answers pending, with no time left,
// once writeQueueUndoWait is over.
func TestQueueUndoWaitsAtMost(t *testing.T) {
	shortWait(t, &writeQueueUndoWait, 20*time.Millisecond)
	clock := newFakeClock()
	q := newWriteQueue(clock)
	commit, started, release := blocking(t)

	st := q.Enqueue("", "a", "x", 15*time.Second, commit)
	go clock.Advance(15 * time.Second)
	<-started

	undone := make(chan pendingStatus)
	go func() { undone <- q.Undo(st.ID) }()
	select {
	case got := <-undone:
		assert.Equal(t, pendingStatus{ID: st.ID, Name: "x", State: "pending"}, got)
	case <-time.After(5 * time.Second):
		t.Fatal("Undo blocked on a commit that hangs")
	}
	assert.Equal(t, pendingStatus{ID: st.ID, Name: "x", State: "pending"}, q.Status(st.ID))

	release()
	assert.Eventually(t, func() bool { return q.Status(st.ID).State == "committed" }, 5*time.Second, time.Millisecond)
}

// Close commits what's pending before its time: while that runs, it has
// no time left to undo.
func TestQueueCloseRunningHasNoTimeLeft(t *testing.T) {
	shortWait(t, &writeQueueCloseWait, 20*time.Millisecond)
	q := newWriteQueue(newFakeClock())
	commit, started, release := blocking(t)

	st := q.Enqueue("", "a", "x", time.Hour, commit)
	closed := make(chan struct{})
	go func() {
		q.Close()
		close(closed)
	}()
	<-started
	assert.Equal(t, pendingStatus{ID: st.ID, Name: "x", State: "pending"}, q.Status(st.ID))
	release()
	<-closed
}

// Close waits for a commit that hangs at most writeQueueCloseWait, then
// says so in the log, naming nothing.
func TestQueueCloseWaitsAtMost(t *testing.T) {
	shortWait(t, &writeQueueCloseWait, 20*time.Millisecond)
	var logged bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })

	clock := newFakeClock()
	q := newWriteQueue(clock)
	hung, started, release := blocking(t)
	running := q.Enqueue("", "a", "secret-running", 15*time.Second, hung)
	go clock.Advance(15 * time.Second)
	<-started

	// The hung commit is the only one outstanding: the count is exact.
	closed := make(chan struct{})
	go func() {
		q.Close()
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("Close blocked on a commit that hangs")
	}
	assert.Equal(t, "pending", q.Status(running.ID).State)
	text := logged.String()
	assert.Contains(t, text, "count=1")
	assert.NotContains(t, text, "secret")

	release()
	assert.Eventually(t, func() bool { return q.Status(running.ID).State == "committed" }, 5*time.Second, time.Millisecond)
}

// The undos of one request share one wait: two commits that hang answer
// pending after about one writeQueueUndoWait, not two.
func TestWriteUndoWaitsOnce(t *testing.T) {
	const wait = 300 * time.Millisecond
	shortWait(t, &writeQueueUndoWait, wait)
	dir, _ := writeTestDir(t)
	ts, ws, _ := queuedTestServer(t, dir, 15*time.Second, nil)
	ws.queue = newWriteQueue(realClock{})
	ids := make([]string, 0, 2)
	for _, name := range []string{"x", "y"} {
		hung, started, _ := blocking(t)
		ids = append(ids, ws.queue.Enqueue(ws, "", name, time.Millisecond, hung).ID)
		<-started
	}

	start := time.Now()
	got := undoWrite(t, ts, "/", ids...)
	took := time.Since(start)
	assert.Equal(t, []pendingStatus{{ID: ids[0], Name: "x", State: "pending"}, {ID: ids[1], Name: "y", State: "pending"}}, got)
	assert.GreaterOrEqual(t, took, wait)
	assert.Less(t, took, 2*wait, "each id waited on its own")
}

// TestWriteQueueDeleting checks what a mount's handlers see of a queued
// delete: that entry only, until it commits or is undone.
func TestWriteQueueDeleting(t *testing.T) {
	q := newWriteQueue(realClock{})
	ws := &writeSetup{queue: q}
	assert.False(t, ws.deleting("a/clip.mp4"), "nothing is queued yet")
	st := q.Enqueue(ws, "a", "clip.mp4", time.Hour, func() writeResult { return writeResult{OK: true} })
	assert.Equal(t, pendingStatePending, st.State)
	assert.True(t, ws.deleting("a/clip.mp4"))
	assert.False(t, ws.deleting("clip.mp4"), "a file of the same name at the root")
	assert.False(t, ws.deleting("a/other.mp4"), "another entry of the same folder")
	assert.False(t, (&writeSetup{queue: q}).deleting("a/clip.mp4"), "another mount's queue is none of its business")
	q.Undo(st.ID)
	assert.False(t, ws.deleting("a/clip.mp4"), "an undone delete")
	q.Enqueue(ws, "a", "box", time.Hour, func() writeResult { return writeResult{OK: true} })
	assert.True(t, ws.deleting("a/box/clip.mp4"), "a file in a queued folder")
	assert.True(t, ws.deleting("a/box/deep/clip.mp4"), "as deep as it likes")
	assert.False(t, ws.deleting("a/boxx/clip.mp4"), "a folder named alike isn't the same folder")
}
