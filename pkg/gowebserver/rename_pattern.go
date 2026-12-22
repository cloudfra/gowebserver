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

package gowebserver

import (
	"fmt"
	"io/fs"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// A rename rule's pattern is literal text, the date tokens YYYY, MM
// and DD, and $ names, each with a value from the file's metadata:
// "YYYY-MM-DD $original". A \ makes the next character literal.

// renameToken is one piece of a pattern: literal text (kind 'l'), a
// date token ('y', 'm', 'd') or a $ name ('v', its name in name).
type renameToken struct {
	kind byte
	name string
}

// renameValueNames are the $ names a pattern may hold.
var renameValueNames = map[string]bool{
	"original": true, "res": true, "camera": true, "duration": true,
	"artist": true, "album": true, "title": true, "track": true,
}

// parseRenamePattern splits a rule's pattern, refusing one the server
// can't use: an unknown $ name, a name a file can't hold, nothing at
// all. Config.validate runs it on every rule at startup.
func parseRenamePattern(pattern string) ([]renameToken, error) {
	var tokens []renameToken
	var lit strings.Builder
	flush := func() {
		if lit.Len() > 0 {
			tokens = append(tokens, renameToken{kind: 'l', name: lit.String()})
			lit.Reset()
		}
	}
	runes := []rune(pattern)
	for i := 0; i < len(runes); {
		switch c := runes[i]; {
		case c == '\\':
			if i+1 >= len(runes) {
				return nil, fmt.Errorf("pattern %q ends with a \\", pattern)
			}
			lit.WriteRune(runes[i+1])
			i += 2
		case c == '$':
			j := i + 1
			for j < len(runes) && runes[j] >= 'a' && runes[j] <= 'z' {
				j++
			}
			name := string(runes[i+1 : j])
			if !renameValueNames[name] {
				return nil, fmt.Errorf("pattern %q has an unknown $%s", pattern, name)
			}
			flush()
			tokens = append(tokens, renameToken{kind: 'v', name: name})
			i = j
		case strings.HasPrefix(string(runes[i:]), "YYYY"):
			flush()
			tokens = append(tokens, renameToken{kind: 'y'})
			i += 4
		case strings.HasPrefix(string(runes[i:]), "MM"):
			flush()
			tokens = append(tokens, renameToken{kind: 'm'})
			i += 2
		case strings.HasPrefix(string(runes[i:]), "DD"):
			flush()
			tokens = append(tokens, renameToken{kind: 'd'})
			i += 2
		case c == '/' || unicode.IsControl(c):
			return nil, fmt.Errorf("pattern %q can't be a file name", pattern)
		default:
			lit.WriteRune(c)
			i++
		}
	}
	flush()
	if len(tokens) == 0 {
		return nil, fmt.Errorf("pattern %q is empty", pattern)
	}
	return tokens, nil
}

// renameValues are a pattern's token values; "" is no value.
type renameValues struct {
	year, month, day string // YYYY, MM, DD
	original         string // $original
	res, camera      string // $res, $camera
	duration         string // $duration
	artist, album    string // $artist, $album
	title, track     string // $title, $track
}

// value is the value of a $ name.
func (v renameValues) value(name string) string {
	switch name {
	case "original":
		return v.original
	case "res":
		return v.res
	case "camera":
		return v.camera
	case "duration":
		return v.duration
	case "artist":
		return v.artist
	case "album":
		return v.album
	case "title":
		return v.title
	case "track":
		return v.track
	}
	return ""
}

// date is the value of a date token.
func (v renameValues) date(kind byte) string {
	switch kind {
	case 'y':
		return v.year
	case 'm':
		return v.month
	case 'd':
		return v.day
	}
	return ""
}

// renderRename fills a pattern's tokens with v. A token with no value
// is dropped with the literal before it, its separator; when nothing
// is left the pattern "YYYY-MM-DD" fills in, a date a file always has.
// It returns where in the name a date ends, the place a distinguishing
// time goes.
func renderRename(tokens []renameToken, v renameValues) (string, int) {
	name, timeAt := renderTokens(tokens, v)
	if name == "" {
		name, timeAt = renderTokens(renameDateTokens, v)
	}
	return name, timeAt
}

// renameDateTokens is the "YYYY-MM-DD" a pattern that asks for nothing
// the file has falls back to.
var renameDateTokens = []renameToken{{kind: 'y'}, {kind: 'l', name: "-"}, {kind: 'm'}, {kind: 'l', name: "-"}, {kind: 'd'}}

// renderTokens is renderRename without its fallback.
func renderTokens(tokens []renameToken, v renameValues) (string, int) {
	var out, sep strings.Builder
	timeAt := -1
	for _, t := range tokens {
		if t.kind == 'l' {
			sep.WriteString(t.name)
			continue
		}
		s := v.date(t.kind)
		if t.kind == 'v' {
			// Sanitized as it goes in: a value the file said is the one
			// thing in a name that can hold a character a name can't, and
			// a two byte rune made one byte moves where the date ends.
			s = renameSanitizeValue(v.value(t.name))
		}
		if s == "" {
			sep.Reset()
			continue
		}
		if out.Len() > 0 {
			out.WriteString(sep.String())
		}
		sep.Reset()
		out.WriteString(s)
		if t.kind != 'v' {
			timeAt = out.Len()
		}
	}
	if out.Len() == 0 {
		return "", -1
	}
	out.WriteString(sep.String())
	return out.String(), timeAt
}

// renameOriginal is the $original of the pattern for a stem: when the
// stem is already in the pattern's shape (its date tokens read as
// digits, its $ names as any text, a distinguishing time or counter
// after the date allowed) the part that answered a $ name, else the
// stem whole. So "2024-05-01 IMG_0001" under "YYYY-MM-DD $original"
// renames to itself, not to a doubled date.
func renameOriginal(tokens []renameToken, stem string) string {
	var parts strings.Builder
	captured := false
	timeAt := -1
	for _, t := range tokens {
		switch t.kind {
		case 'l':
			parts.WriteString(regexp.QuoteMeta(t.name))
		case 'y':
			parts.WriteString(`\d{4}`)
			timeAt = parts.Len()
		case 'm', 'd':
			parts.WriteString(`\d{2}`)
			timeAt = parts.Len()
		case 'v':
			if t.name == "original" {
				parts.WriteString(`(.*)`)
				captured = true
			} else {
				parts.WriteString(`.*?`)
			}
		}
	}
	pattern := parts.String()
	if timeAt >= 0 {
		pattern = pattern[:timeAt] + `(?:_\d{2}-\d{2}-\d{2})?(?:_\d+)?` + pattern[timeAt:]
	}
	re, err := regexp.Compile("^" + pattern + `(?:_\d+)?$`)
	if err != nil || !captured {
		return stem
	}
	m := re.FindStringSubmatch(stem)
	if m == nil {
		return stem
	}
	return m[1]
}

// renameTaken is when the file was taken, as the parts of a name: a
// time that comes with its UTC offset, or a camera's wall clock, keeps
// that wall time; one stored as UTC only (videos usually) is read in
// loc, write.rename.zone's zone; a date as far as it's known (a song
// with only a year) has no parts beyond it; and a file that says
// nothing falls back to its modification time. clock is "" when the
// time of day isn't known.
func renameTaken(taken string, info fs.FileInfo, loc *time.Location) (year, month, day, clock string) {
	part := func(t time.Time) (string, string, string, string) {
		return t.Format("2006"), t.Format("01"), t.Format("02"), t.Format("15-04-05")
	}
	blank := func(y, m string) (string, string, string, string) { return y, m, "", "" }
	if taken == "" {
		return part(info.ModTime().In(loc))
	}
	if t, err := time.Parse(time.RFC3339, taken); err == nil {
		if strings.HasSuffix(taken, "Z") {
			t = t.In(loc) // stored in UTC: the name's zone decides
		}
		return part(t) // else its own offset: the wall clock as taken
	}
	if t, err := time.Parse("2006-01-02T15:04:05", taken); err == nil {
		return part(t)
	}
	if t, err := time.Parse("2006-01-02", taken); err == nil {
		y, m, d, _ := part(t)
		return y, m, d, ""
	}
	if t, err := time.Parse("2006-01", taken); err == nil {
		y, m, _, _ := part(t)
		return blank(y, m)
	}
	if t, err := time.Parse("2006", taken); err == nil {
		y, _, _, _ := part(t)
		return blank(y, "")
	}
	return part(info.ModTime().In(loc))
}

// renameDurationName is a length in seconds as a name holds it:
// "1h02m03s", "3m12s", "45s"; "" when there is none.
func renameDurationName(seconds float64) string {
	if seconds <= 0 {
		return ""
	}
	d := time.Duration(seconds*float64(time.Second) + float64(time.Second)/2)
	h, m, s := int(d.Hours()), int(d.Minutes())%60, int(d.Seconds())%60
	switch {
	case h > 0:
		return fmt.Sprintf("%dh%02dm%02ds", h, m, s)
	case m > 0:
		return fmt.Sprintf("%dm%02ds", m, s)
	}
	return fmt.Sprintf("%ds", s)
}

// renameFrames are the frame names the details line gives a picture by
// its shorter side, and renameFrameSlack how far from one still counts,
// both as details.js has them.
var renameFrames = []struct {
	side int
	name string
}{
	{480, "480p"}, {720, "720p"}, {1080, "1080p"}, {1440, "1440p"}, {2160, "4K"}, {4320, "8K"},
}

// renameFrame is the frame name of a w x h picture: "1080p", "4K"...,
// or WxH when it's no standard frame; "" with no size.
func renameFrame(w, h int) string {
	side := min(w, h)
	if side == 0 {
		return ""
	}
	for _, f := range renameFrames {
		if side*100 >= f.side*(100-2) && side*100 <= f.side*(100+2) {
			return f.name
		}
	}
	return fmt.Sprintf("%dx%d", w, h)
}

// renameField is a mediaInfo's group field, "" when the file doesn't
// have it.
func renameField(mi *mediaInfo, group, field string) string {
	if mi == nil {
		return ""
	}
	for _, g := range mi.Groups {
		if g.Title != group {
			continue
		}
		for _, f := range g.Fields {
			if f.Label == field {
				return f.Value
			}
		}
	}
	return ""
}

// renameTrack is a track number as a name holds it: two digits when it
// starts with one ("3 of 12" is "03"), as it came else, "" when there
// is none.
func renameTrack(value string) string {
	value = strings.TrimSpace(value)
	end := 0
	for end < len(value) && value[end] >= '0' && value[end] <= '9' {
		end++
	}
	if end == 0 {
		return value
	}
	n, err := strconv.Atoi(value[:end])
	if err != nil || n <= 0 {
		return value
	}
	return fmt.Sprintf("%02d", n)
}

// renameSanitizeValue is a value the file said (its name, what its
// metadata holds) with what a file name can't hold replaced by "-".
// Rendering sanitizes each value as it goes in, so where renderRename
// says a date ends stays a place in the name that is stored.
func renameSanitizeValue(s string) string {
	return strings.Map(renameSanitizeRune, s)
}

// renameSanitizeRune is renameSanitized's character by character half.
func renameSanitizeRune(r rune) rune {
	switch {
	case r == '/' || r == '\\':
		return '-'
	case unicode.IsControl(r) || strings.ContainsRune(`<>:"|?*`, r):
		return '-'
	}
	return r
}

// renameSanitized is a name value with what a file name can't hold
// replaced by "-": path separators, control characters, the rare
// characters Windows refuses, and trailing dots and spaces.
func renameSanitized(s string) string {
	return strings.TrimRight(renameSanitizeValue(s), ". ")
}

// renameKinds are the rule kinds beside mediaKind's name of one.
var renameKinds = map[string]string{"image": "images", "video": "videos", "audio": "audio"}

// renameRuleFor is the first rule covering the file name, by its kind
// or its extension; nil when none does.
func renameRuleFor(rules []RenameRule, name string) *RenameRule {
	ext := strings.ToLower(path.Ext(name))
	for i, r := range rules {
		for _, f := range r.File {
			if strings.HasPrefix(f, ".") {
				if strings.EqualFold(f, ext) {
					return &rules[i]
				}
			} else if f == renameKinds[mediaKind(name)] {
				return &rules[i]
			}
		}
	}
	return nil
}

// builtInRenameRules is what files are named when the configuration
// sets no rules.
func builtInRenameRules() []RenameRule {
	return []RenameRule{
		{File: RenameFiles{"images"}, Pattern: "YYYY-MM-DD"},
		{File: RenameFiles{"videos"}, Pattern: "YYYY-MM-DD $res"},
		{File: RenameFiles{"audio"}, Pattern: "$artist - $title"},
	}
}

// RenameRules is the configuration's name rules, the built-in ones
// when it names none.
func (w Write) RenameRules() []RenameRule {
	if len(w.Rename.Rules) == 0 {
		return builtInRenameRules()
	}
	return w.Rename.Rules
}

// RenameTokens is what renaming covers, the rules' kinds and
// extensions, as the page's ops.rename lists them so its menu offers
// Rename only for files a rule covers.
func (w Write) RenameTokens() []string {
	if !w.RenameOn() {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, r := range w.RenameRules() {
		for _, f := range r.File {
			if !seen[f] {
				seen[f] = true
				out = append(out, f)
			}
		}
	}
	return out
}

// validateRename refuses a rename setting that can't be used: a zone
// that isn't a time zone, a rule that covers no kind of file, a
// pattern that parseRenamePattern refuses.
func validateRename(r WriteRename) error {
	if r.Zone != "" {
		if _, err := time.LoadLocation(r.Zone); err != nil {
			return fmt.Errorf("write.rename.zone: %w", err)
		}
	}
	for _, rule := range r.Rules {
		for _, f := range rule.File {
			if !slices.Contains([]string{"images", "videos", "audio"}, f) && !strings.HasPrefix(f, ".") {
				return fmt.Errorf("write.rename.rules: %q is no kind of file and no extension", f)
			}
		}
		if _, err := parseRenamePattern(rule.Pattern); err != nil {
			return fmt.Errorf("write.rename.rules: %w", err)
		}
	}
	return nil
}
