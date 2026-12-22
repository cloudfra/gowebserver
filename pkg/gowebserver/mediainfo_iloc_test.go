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
	"encoding/binary"
	"math"
	"testing"
)

// ilocExtent8 is one item of an iloc v0 whose offsets, lengths and base
// offsets are the widest the box can ask for: a reference index, a base
// offset, and one extent of its own.
func ilocExtent8(id uint16, base, off, n uint64) []byte {
	b := binary.BigEndian.AppendUint16(nil, id)
	b = binary.BigEndian.AppendUint16(b, 0)
	b = binary.BigEndian.AppendUint64(b, base)
	b = binary.BigEndian.AppendUint16(b, 1)
	b = binary.BigEndian.AppendUint64(b, off)
	return binary.BigEndian.AppendUint64(b, n)
}

// TestParseIlocHugeExtent checks the extents of an iloc whose offsets are
// the file's to choose. Read back as an int64, one further than that is a
// negative a reader would use as an offset, so parseIloc drops the extent
// and keeps the item.
func TestParseIlocHugeExtent(t *testing.T) {
	d := []byte{0, 0, 0, 0, 0x88, 0x80}
	d = binary.BigEndian.AppendUint16(d, 3)
	d = append(d, ilocExtent8(1, 1<<63, 0, 100)...)           // a base offset with the sign bit set
	d = append(d, ilocExtent8(2, math.MaxInt64, 100, 100)...) // one that only overflows once added to
	d = append(d, ilocExtent8(3, 4096, 0, 100)...)            // a place in any file

	seen := map[uint32]*heifItem{}
	parseIloc(d, func(id uint32) *heifItem {
		it := &heifItem{}
		seen[id] = it
		return it
	})

	for _, id := range []uint32{1, 2} {
		it := seen[id]
		if it == nil {
			t.Fatalf("item %d: not parsed at all", id)
		}
		if len(it.extents) != 0 {
			t.Errorf("item %d extents: %v, want none", id, it.extents)
		}
	}
	it := seen[3]
	if it == nil {
		t.Fatal("item 3: not parsed at all")
	}
	if len(it.extents) != 1 || it.extents[0] != (heifExtent{off: 4096, n: 100}) {
		t.Errorf("item 3 extents: %v, want one at 4096 of 100", it.extents)
	}
}
