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
	"fmt"
	"math"
)

// The fixtures write their own small numbers into the bytes they build:
// lengths, counts, a color component. gosec reads any number into a fixed
// width as an overflow, so each one says so; saying it here, where the
// conversion is, keeps it off the forty lines that only want the width.

// sz32 is n as a uint32: a fixture's own length, and nothing here is
// built near four gigabytes.
func sz32(n int) uint32 { return uint32(n) } // #nosec G115 -- a fixture's own length, nowhere near the limit

// sz16 is n as a uint16, the two bytes a JPEG marker's length holds. A
// fixture's payload that outgrew it would make a corrupt file, so it
// fails here, at the number, not where the parser gives up.
func sz16(n int) uint16 {
	if n > math.MaxUint16 {
		panic(fmt.Sprintf("fixture length %d doesn't fit two bytes", n))
	}
	return uint16(n) // #nosec G115 -- n's range is what the line above checked
}

// sz8 is n as a byte. Two jobs reach for it: a byte of a wider number,
// where sz8(v>>8) is the byte above it and only the bits count, and a
// value a byte holds, a count or a color component. clamp8 beside it is
// the color kind, kept inside the byte rather than read for its bits.
func sz8(n int) byte { return byte(n) } // #nosec G115 -- a fixture's own number, read for its bits
