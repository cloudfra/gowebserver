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
	"path/filepath"
	"slices"
	"strings"

	chromahtml "github.com/alecthomas/chroma/v2/formatters/html"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark-highlighting/v2"
	"github.com/yuin/goldmark/extension"
)

// markdownExts are the extensions whose files the text viewer renders as
// prose, and not only as source.
var markdownExts = []string{".md", ".markdown", ".mdown", ".mkd"}

// isMarkdown tells whether a file's name asks for the prose view.
func isMarkdown(name string) bool {
	return slices.Contains(markdownExts, strings.ToLower(filepath.Ext(name)))
}

// markdown turns Markdown into the HTML of the prose view: GitHub Flavored
// Markdown with smart punctuation, and fenced code blocks colored with the
// same chroma classes the page's stylesheet already carries. It escapes raw
// HTML, as it must: the file is someone's, not a page to trust.
var markdown = goldmark.New(
	goldmark.WithExtensions(
		extension.GFM,
		extension.Typographer,
		highlighting.NewHighlighting(
			highlighting.WithGuessLanguage(true),
			highlighting.WithFormatOptions(chromahtml.WithClasses(true)),
		),
	),
)
