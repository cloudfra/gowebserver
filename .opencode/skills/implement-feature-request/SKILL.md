---
name: Implement Feature Request
description: Use when implementing a feature request or GitHub issue — clarifying on the issue, working to the make gates, UI rules (screenshots for every UI change, playful icon hover animations, transitions on interactive objects), and asking/answering questions in issue and PR comments with gh.
---

# Implement a Feature Request

Applies to any project carrying this repo's template: `make`-based build
system, GitHub Actions CI, `AGENTS.md` at the root. The repo's own
`AGENTS.md` and `CONTRIBUTING.md` always win over this skill — read them
first; every project carries them.

## 1. Read the request properly

```bash
gh issue view <n> --comments      # body, labels, reactions, history
gh pr list --search "<n>"         # work already linked to it
```

- Read the whole thread, not just the body.
- Read `AGENTS.md` and `CONTRIBUTING.md` in the repo root.
- Skim the code the request touches and its neighbors — existing style wins.

## 2. Ask questions on the issue — before coding

Post questions as a comment on the issue itself, not only to the user:

```bash
gh issue comment <n> --body-file questions.md
```

Ask rather than assume whenever the request is ambiguous about:

- **Acceptance criteria** — what exactly makes this done?
- **Edge cases** and error behavior.
- **UI scope** — which pages/views change, and what should it look like?
- **Compatibility** — only a concern once the project ships v1.0: old
  clients, proto/API changes, migrations. Before v1.0, change what needs
  changing.
- **Platforms** — the template cross-compiles many OS/arch; which matter here?

State any assumptions you are still making in the same comment, so work is not
blocked if the reporter is slow to reply. Ask again on the issue whenever the
scope changes mid-implementation — the issue is the durable record.

## 3. Implement small, per the repo's rules

- Branch off `main`, named consistently with existing branches (`git branch -a`).
- Smallest change that satisfies the request; one concern per change; stack
  pull requests for genuinely big work (`AGENTS.md`: "Small changes").
- New files copy the Apache header from a file in the same directory.
- Iterate with narrow gates (`make lint-go`, `make test-go`, `make test-js`…),
  run `make presubmit` before pushing, not after. Codecov wants ≥80% coverage
  on the patch.
- Report only checks actually run, with their output. A check not run is
  reported as not run.

## 4. UI rules — non-negotiable

Read `references/ux-rules.md` before touching anything user-visible. The
summary, expanded with CSS snippets and capture recipes there:

- **Every UI change needs screenshots.** The same view from `main` and from
  the branch, labeled before/after, in phone, tablet, and desktop modes, in
  the pull request description. Anything that moves (animation or transition)
  also gets a short clip or GIF; a still cannot show timing. When unsure
  whether something counts as animation, attach the GIF anyway.
- **Icons get playful hover animations.** A little personality on hover —
  a wiggle, tilt, springy scale, a small bounce — chosen to match the icon's
  meaning (trash swells, refresh spins, gear turns). Keep them short
  (~150–300 ms) and disable them under `prefers-reduced-motion`.
- **Interactive objects transition.** Hover/focus/active states, enter/exit,
  expand/collapse, selection — animate the state change so the UI explains
  itself. ~120–300 ms, animate `transform`/`opacity`, ease-out entering and
  ease-in leaving.

Capture with the repo's Playwright toolchain when it ships one (a project's
`javascript.mk` downloads it into the toolchain cache); `scripts/screenshot.mjs`
beside this skill is a starter helper. Save screenshots and video to a
dedicated media branch separate from the code-change branch (e.g.
`screenshots/pr-<n>`), push it, and serve the images to the PR description
from there — the code branch and its diff stay clean.

## 5. Open the pull request

The description must contain:

- `Closes #<n>` (or the issue link).
- What changed, in one short paragraph.
- Before/after screenshots in phone, tablet, and desktop modes, and
  GIFs/clips for anything that moves, served from the media branch.
- A test plan: which checks ran, with results; which did not.
- The assumptions carried over from the issue comment.

## 6. Ask questions on PR comments — keep the loop open

The job does not end at `gh pr create`:

- Post open decisions as PR comments for the reviewer and reporter:
  `gh pr comment <n> --body-file note.md` (e.g. "Should the icon nudge be 4°
  or 8°?" / "OK to land the proto change before the UI half?").
- When a review comment is unclear, or asks for something that conflicts with
  the original request, reply with a clarifying question instead of guessing.
- Reply to every review comment — either the fix commit or the answer.
- Keep the issue in sync (`gh issue comment <n>`) when the PR changes scope,
  and link the PR back there.
- If a tester needs a build before merge, comment `/create-temp-release` on
  the PR (only comments from org `OWNER`/`MEMBER` trigger the workflow).

## Definition of done

- [ ] Questions asked on the issue; assumptions stated there.
- [ ] `make presubmit` green — output reported, not just "ran it".
- [ ] Before/after screenshots — phone, tablet, desktop — in the PR
      description, served from the media branch; GIF for any motion.
- [ ] Icons animate playfully on hover; state changes transition;
      `prefers-reduced-motion` respected.
- [ ] Questions asked and answered in PR comments; issue thread updated.
- [ ] Patch coverage ≥80%; no images committed to the code branch.
