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

	// The timers no longer commit a second time.
	clock.Advance(2 * time.Hour)
	assert.Equal(t, int32(2), n.Load())

	c := q.Enqueue("", "a", "z", 15*time.Second, commit)
	assert.Equal(t, "committed", c.State)
	assert.Equal(t, int32(3), n.Load())

	fail, _ := counted(writeResult{OK: false, Error: "io", Message: "m"})
	d := q.Enqueue("", "a", "w", 15*time.Second, fail)
	assert.Equal(t, "failed", d.State)
	assert.Equal(t, "io", d.Error)

	q.Close() // twice is fine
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
