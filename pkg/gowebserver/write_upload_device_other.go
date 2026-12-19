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

//go:build !unix

package gowebserver

// sameDevice says nothing about Windows and friends' mounts, so it says
// yes: the staging stays under the mount root, and a commit that turns
// out to cross a volume comes to a copy instead of a link. Saying no
// would leave a staging area in every folder, where the scan for what
// a restart left behind wouldn't find it.
func sameDevice(_, _ string) bool { return true }
