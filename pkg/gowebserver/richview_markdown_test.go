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
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIsMarkdown(t *testing.T) {
	for _, tc := range []struct {
		name string
		want bool
	}{
		{"README.md", true},
		{"readme.MD", true},
		{"notes.markdown", true},
		{"NOTES.mdown", true},
		{"index.mkd", true},
		{"main.go", false},
		{"page.html", false},
		{"notes.txt", false},
		{"md", false},
	} {
		if got := isMarkdown(tc.name); got != tc.want {
			t.Errorf("isMarkdown(%q) = %v, want %v", tc.name, got, tc.want)
		}
	}
}

// markdownDoc carries one of everything the prose view promises: a heading,
// emphasis, a GFM table, a task list, a fenced Go block, and raw HTML that
// must stay escaped.
const markdownDoc = "# Heading\n\n" +
	"Some **bold** text and a [link](other.md).\n\n" +
	"| Name | Value |\n| ---- | ----- |\n| a    | 1     |\n\n" +
	"- [x] done\n- [ ] todo\n\n" +
	"```go\npackage main\n```\n\n" +
	"<b>raw</b> & loose\n"

func TestRichViewHandler_MarkdownProse(t *testing.T) {
	h := makeRichViewHandler(t, map[string][]byte{
		"doc.md":     []byte(markdownDoc),
		"notes.txt":  []byte(markdownDoc),
		"other.html": []byte("<p>x</p>\n"),
	})

	t.Run("a Markdown file gets prose, source and the toggle", func(t *testing.T) {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/doc.md?view=rich", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		body := rec.Body.String()
		for _, want := range []string{
			`<div class="prose" id="prose">`,
			"<h1>Heading</h1>",
			"<strong>bold</strong>",
			`href="other.md"`,
			"<table>",
			`type="checkbox"`,
			`<pre class="chroma">`,
			`<div class="code" id="code" hidden>`,
			`id="md-src"`,
			"<!-- raw HTML omitted -->",
			"&amp; loose",
		} {
			if !strings.Contains(body, want) {
				t.Errorf("response is missing %s", want)
			}
		}
		if strings.Contains(body, "<b>raw</b>") {
			t.Error("raw HTML from the file was not escaped")
		}
	})

	t.Run("a Markdown document by another extension", func(t *testing.T) {
		h2 := makeRichViewHandler(t, map[string][]byte{"NOTES.MDOWN": []byte("# hi\n")})
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/NOTES.MDOWN?view=rich", nil)
		rec := httptest.NewRecorder()
		h2.ServeHTTP(rec, req)
		if !strings.Contains(rec.Body.String(), "<h1>hi</h1>") {
			t.Error("NOTES.MDOWN was not rendered as prose")
		}
	})

	t.Run("a plain text file keeps only the source view", func(t *testing.T) {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/notes.txt?view=rich", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		body := rec.Body.String()
		for _, absent := range []string{`id="prose"`, `id="md-src"`} {
			if strings.Contains(body, absent) {
				t.Errorf("response holds %s, which belongs to a Markdown file", absent)
			}
		}
		if !strings.Contains(body, `<div class="code" id="code">`) {
			t.Error("the source view is gone")
		}
	})
}
