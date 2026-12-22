// Copyright 2022 Cloudfra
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
	_ "embed"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
)

func TestCheckError(_ *testing.T) {
	checkError(nil)
}

func TestDirPath(t *testing.T) {
	testCases := []struct {
		input string
		want  string
	}{
		{input: "/", want: "/"},
		{input: "/abc", want: "/abc/"},
		{input: "/abc/", want: "/abc/"},
		{input: "/abc//////////", want: "/abc/"},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.input, func(t *testing.T) {
			t.Parallel()
			got := dirPath(tc.input)
			if tc.want != got {
				t.Errorf("expected: %v, got: %v", tc.want, got)
			}
		})
	}
}

func TestCreateTempDirectory(t *testing.T) {
	dir, cleanup, err := createTempDirectory()
	if err != nil {
		t.Error(err)
	}
	if !exists(dir) {
		t.Errorf("'%s' does not exist when it should", dir)
	}

	if !strings.Contains(dir, "gowebserver") {
		t.Errorf("'%s' does not contain 'gowebserver'", dir)
	}
	cleanup()
	if exists(dir) {
		t.Errorf("'%s' exists when it should not", dir)
	}
}

func TestSanitizeFileName(t *testing.T) {
	testCases := []struct {
		input string
		want  string
	}{
		{input: "///////////////\\\\\\\\\\", want: "."},
		{input: "../ok", want: "ok"},
		{input: "/ok/", want: "ok"},
		{input: "../whatever.json", want: "whatever.json"},
		{input: "../what ever!@#$%^&*()+_=-.json", want: "what ever#$_-.json"},
		{input: "../abc/def..tar.gz", want: "abc/def.tar.gz"},
		{input: "./././././../.../..../abc.tar.gz/.....", want: "abc.tar.gz"},
		{input: ".file", want: ".file"},
		{input: "../ok/.file", want: "ok/.file"},
		{input: ".", want: "."},
		{input: "/", want: "."},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.input, func(t *testing.T) {
			t.Parallel()
			got := sanitizeFileName(tc.input)
			if tc.want != got {
				t.Errorf("want: %v, got: %v", tc.want, got)
			}
		})
	}
}

func mustTempDir(tb testing.TB) string {
	dir, cleanup, err := createTempDirectory()
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(cleanup)
	return dir
}

func mustFile(tb testing.TB, path string) []byte {
	return readAt(tb, path)
}

// The tests write files in the temp folders they make and read them back by
// a path they built. gosec reads a path in a variable as a file-inclusion
// risk and wants the open scoped to a folder, so these helpers do the
// scoping once: the file is reached through an os.Root of the folder it
// lives in, so it can only be in that folder. The path is still built with
// filepath, which is what says which folder and which name. They cover the
// shapes gosec reports, not every file a test touches: a path made in the
// call itself is already in the open call beside it. pkg/ffmpeg's
// testfiles_test.go is the same three helpers, as a test file can't be
// imported from another package; change both copies together.

// readInRoot reads name from dir.
func readInRoot(tb testing.TB, dir, name string) []byte {
	tb.Helper()
	root, err := os.OpenRoot(dir)
	if err != nil {
		tb.Fatalf("cannot open folder '%s', %s", dir, err)
	}
	defer closeInRoot(tb, root, dir)
	data, err := root.ReadFile(name)
	if err != nil {
		tb.Fatalf("cannot read file '%s' in '%s', %s", name, dir, err)
	}
	return data
}

// readAt reads a file by its full path, scoped to the folder it is in.
func readAt(tb testing.TB, path string) []byte {
	tb.Helper()
	data, err := readErrAt(path)
	if err != nil {
		tb.Fatalf("cannot read file '%s', %s", path, err)
	}
	return data
}

// readErrAt reads a file by its full path and hands the error back: for the
// test asking, a file that isn't there is one of the answers.
func readErrAt(path string) (data []byte, err error) {
	root, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	defer func() {
		err = errors.Join(err, root.Close())
	}()
	return root.ReadFile(filepath.Base(path))
}

// writeInRoot writes data to name in dir.
func writeInRoot(tb testing.TB, dir, name string, data []byte, perm os.FileMode) {
	tb.Helper()
	root, err := os.OpenRoot(dir)
	if err != nil {
		tb.Fatalf("cannot open folder '%s', %s", dir, err)
	}
	defer closeInRoot(tb, root, dir)
	if err := root.WriteFile(name, data, perm); err != nil {
		tb.Fatalf("cannot write file '%s' in '%s', %s", name, dir, err)
	}
}

// writeAt writes data to a file by its full path, scoped to the folder it is in.
func writeAt(tb testing.TB, path string, data []byte, perm os.FileMode) {
	tb.Helper()
	writeInRoot(tb, filepath.Dir(path), filepath.Base(path), data, perm)
}

// openInRoot opens name from dir. The file stays open when the folder is closed.
func openInRoot(tb testing.TB, dir, name string) *os.File {
	tb.Helper()
	root, err := os.OpenRoot(dir)
	if err != nil {
		tb.Fatalf("cannot open folder '%s', %s", dir, err)
	}
	defer closeInRoot(tb, root, dir)
	f, err := root.Open(name)
	if err != nil {
		tb.Fatalf("cannot open file '%s' in '%s', %s", name, dir, err)
	}
	return f
}

// openAt opens a file by its full path, scoped to the folder it is in.
func openAt(tb testing.TB, path string) *os.File {
	tb.Helper()
	return openInRoot(tb, filepath.Dir(path), filepath.Base(path))
}

// closeInRoot closes one of those folders and reports a failure the way a test wants it.
func closeInRoot(tb testing.TB, root *os.Root, dir string) {
	tb.Helper()
	if err := root.Close(); err != nil {
		tb.Errorf("cannot close folder '%s', %s", dir, err)
	}
}

var (
	//go:embed testdata/hi-template.html
	hiTemplateHTML []byte
	//go:embed testdata/hi-template-want.html
	hiTemplateWantHTML []byte
	//go:embed testdata/broken-template.html
	brokenTemplateHTML []byte
)

func TestExecuteTemplate(t *testing.T) {
	testCases := []struct {
		name    string
		input   []byte
		want    []byte
		wantErr bool
	}{
		{
			name:  "testdata/hi-template.html",
			input: hiTemplateHTML,
			want:  hiTemplateWantHTML,
		},
		{
			name:    "testdata/broken-template.html",
			input:   brokenTemplateHTML,
			wantErr: true,
		},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			w := &bytes.Buffer{}
			params := struct {
				TestString string
			}{"test-string"}
			if err := executeTemplate(tc.input, params, w); err != nil {
				if !tc.wantErr {
					t.Error(err)
				}
			} else {
				if tc.wantErr {
					t.Error("expected an error")
				}
				if diff := cmp.Diff(string(tc.want), w.String()); diff != "" {
					t.Errorf("executeTemplate() mismatch (-want +got):\n%s", diff)
				}
			}
		})
	}
}

type angryReader struct{}

func (a *angryReader) Read(_ []byte) (int, error) {
	return 0, fmt.Errorf("failure")
}

func TestCopyFileErrors(t *testing.T) {
	notExistMsg := "no such file or directory"
	if runtime.GOOS == "windows" {
		notExistMsg = "The system cannot find the path specified."
	}
	testCases := []struct {
		filePath string
		r        io.Reader
		wantErr  string
	}{
		{
			filePath: "dir-does-not-exist/target-file.txt",
			r:        &angryReader{},
			wantErr:  "cannot create target file dir-does-not-exist/target-file.txt, open dir-does-not-exist/target-file.txt: " + notExistMsg,
		},
		{
			filePath: "target-file.txt",
			r:        &angryReader{},
			wantErr:  "cannot copy to target file target-file.txt, failure",
		},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.filePath, func(t *testing.T) {
			t.Parallel()
			if err := copyFile(tc.r, time.Now(), time.Now(), tc.filePath); err != nil {
				if diff := cmp.Diff(tc.wantErr, err.Error()); diff != "" {
					t.Errorf("copyFile() mismatch (-want +got):\n%s", diff)
				}
			} else {
				t.Error("expected an error")
			}
		})
	}
}

func TestHumanizeDate(t *testing.T) {
	testCases := []struct {
		date          time.Time
		wantDate      string
		wantTimestamp string
	}{
		{
			date:          time.Date(2022, time.January, 1, 3, 4, 5, 0, time.UTC),
			wantDate:      "2022-01-01",
			wantTimestamp: "2022-01-01 03:04:05AM",
		},
		{
			date:          time.Date(2040, time.December, 31, 6, 7, 8, 0, time.UTC),
			wantDate:      "2040-12-31",
			wantTimestamp: "2040-12-31 06:07:08AM",
		},
		{
			date:          time.Date(2000, time.May, 25, 0, 0, 0, 0, time.UTC),
			wantDate:      "2000-05-25",
			wantTimestamp: "2000-05-25 12:00:00AM",
		},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.date.String(), func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(tc.wantDate, humanizeDate(tc.date)); diff != "" {
				t.Errorf("humanizeDate() mismatch (-want +got):\n%s", diff)
			}
			if diff := cmp.Diff(tc.wantTimestamp, humanizeTimestamp(tc.date)); diff != "" {
				t.Errorf("humanizeTimestamp() mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

func TestIsEven(t *testing.T) {
	if isEven(1) {
		t.Error("1 is even")
	}
	if !isEven(2) {
		t.Error("2 is odd")
	}
}

func TestIsOdd(t *testing.T) {
	if !isOdd(1) {
		t.Error("1 is even")
	}
	if isOdd(2) {
		t.Error("2 is odd")
	}
}

func TestIsImage(t *testing.T) {
	testCases := []struct {
		name    string
		isImage bool
		isAudio bool
		isVideo bool
		isMedia bool
	}{
		{
			name:    "testdata/hi-template.html",
			isImage: false,
		},
		{
			name:    "testdata/image.jpg",
			isImage: true,
			isMedia: true,
		},
		{
			name:    "testdata/image.gif",
			isImage: true,
			isMedia: true,
		},
		{
			name:    "testdata/image.jpeg",
			isImage: true,
			isMedia: true,
		},
		{
			name:    "testdata/image.png",
			isImage: true,
			isMedia: true,
		},
		{
			name:    "testdata/image.mp4",
			isVideo: true,
			isMedia: true,
		},
		{
			name:    "testdata.png/image.mp4",
			isVideo: true,
			isMedia: true,
		},
		{
			name:    "testdata/sound.mp3",
			isAudio: true,
		},
		{
			name:    "testdata/sound.wav",
			isAudio: true,
		},
		{
			name: "testdata/doc.txt",
		},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(fmt.Sprintf("isImage(%s)", tc.name), func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(tc.isImage, isImage(tc.name)); diff != "" {
				t.Errorf("isImage() mismatch (-want +got):\n%s", diff)
			}
		})

		t.Run(fmt.Sprintf("isAudio(%s)", tc.name), func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(tc.isAudio, isAudio(tc.name)); diff != "" {
				t.Errorf("isAudio() mismatch (-want +got):\n%s", diff)
			}
		})

		t.Run(fmt.Sprintf("isVideo(%s)", tc.name), func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(tc.isVideo, isVideo(tc.name)); diff != "" {
				t.Errorf("isVideo() mismatch (-want +got):\n%s", diff)
			}
		})

		t.Run(fmt.Sprintf("isMedia(%s)", tc.name), func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(tc.isMedia, isMedia(tc.name)); diff != "" {
				t.Errorf("isMedia() mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

func TestStepBeginEnd(t *testing.T) {
	testCases := []struct {
		size  int
		begin map[int]interface{}
		end   map[int]interface{}
		step  int
	}{
		{
			size:  0,
			begin: map[int]interface{}{},
			end:   map[int]interface{}{},
			step:  0,
		},
		{
			size:  4,
			begin: map[int]interface{}{0: nil, 1: nil, 2: nil, 3: nil},
			end:   map[int]interface{}{0: nil, 1: nil, 2: nil, 3: nil},
			step:  0,
		},
		{
			size:  4,
			begin: map[int]interface{}{0: nil, 1: nil, 2: nil, 3: nil},
			end:   map[int]interface{}{0: nil, 1: nil, 2: nil, 3: nil},
			step:  1,
		},
		{
			size:  4,
			begin: map[int]interface{}{0: nil, 2: nil},
			end:   map[int]interface{}{1: nil, 3: nil},
			step:  2,
		},
		{
			size:  4,
			begin: map[int]interface{}{0: nil, 3: nil},
			end:   map[int]interface{}{2: nil, 3: nil},
			step:  3,
		},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(fmt.Sprintf("%+v", tc), func(t *testing.T) {
			t.Parallel()

			for i := 0; i < tc.size; i++ {
				_, want := tc.begin[i]
				if diff := cmp.Diff(want, stepBegin(i, tc.step, tc.size)); diff != "" {
					t.Errorf("stepBegin(%d, %d, %d) mismatch (-want +got):\n%s", i, tc.step, tc.size, diff)
				}
				_, want = tc.end[i]
				if diff := cmp.Diff(want, stepEnd(i, tc.step, tc.size)); diff != "" {
					t.Errorf("stepEnd(%d, %d, %d) mismatch (-want +got):\n%s", i, tc.step, tc.size, diff)
				}
			}
		})
	}
}

func TestUrlEncode(t *testing.T) {
	testCases := []struct {
		input string
		want  string
	}{
		{input: "", want: ""},
		{input: "'", want: "%27"},
		{input: "/a/b/c/d.txt", want: "%2Fa%2Fb%2Fc%2Fd.txt"},
		{input: "/a/b/c/d    .txt", want: "%2Fa%2Fb%2Fc%2Fd%20%20%20%20.txt"},
		{input: `weird %1.txt`, want: `weird%20%251.txt`},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run(tc.input, func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(tc.want, urlEncode(tc.input)); diff != "" {
				t.Errorf("urlEncode() mismatch (-want +got):\n%s", diff)
			}
		})
	}
}
