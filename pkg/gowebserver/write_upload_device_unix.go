// Copyright 2026 Cloudfra
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//	http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//go:build unix

package gowebserver

import (
	"os"
	"syscall"
)

// sameDevice reports whether both paths sit on the same mounted
// filesystem, which says where an upload's staging may go so that its
// commit is a rename. An unstattable path isn't on the same device as
// any other.
func sameDevice(a, b string) bool {
	sa, aok := deviceOf(a)
	sb, bok := deviceOf(b)
	return aok && bok && sa == sb
}

func deviceOf(p string) (uint64, bool) {
	st, err := os.Stat(p)
	if err != nil {
		return 0, false
	}
	if tst, ok := st.Sys().(*syscall.Stat_t); ok {
		return uint64(tst.Dev), true //nolint:unconvert // st_dev is uint32 on the MIPS platforms
	}
	return 0, false
}
