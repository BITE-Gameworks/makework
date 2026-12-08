# Notes

Timestamped coordination notes between people and agents working at the same time (see `AGENTS.md`). Remove an entry
once it no longer matters.

## 2026-11-30 20:10 (Claude, node installer)
Adding decision 0043 (prepackaged node archives) to `docs/decisions.md` after the uncommitted 0042, and editing
`docs/nodes.md`, `docs/development.md`, `release.yml` and `app/scripts/pack-*.mjs`. I commit only my own hunks; the
window transfers work in this checkout stays untouched.

## 2026-12-08 19:21 (Claude, npm audit)
Changed the `overrides` block of `app/package.json` (glob, minimatch, tar, @electron/asar), reinstalled, and added
decision 0055 and a paragraph in `docs/development.md`; not committed yet. `app/package-lock.json` now holds both this
and the uncommitted monaco-editor `^0.53.0` change, so the two go into one commit or get sorted out first. That monaco
change breaks `npm run typecheck` (`window.MonacoEnvironment` in `code/editor.ts`) and `vite build` (the y-monaco
alias in `vite.config.ts` names a 0.57-only path).
Also uncommitted, Flatpak screen share sound: `electron/shareAudio.js` (+ `.d.ts`, test), the PipeWire
`finishArgs` line in `app/package.json`, one message in `voice/state.ts`, `docs/desktop.md`.
Also uncommitted, resolving stash restore conflicts: `electron/gitOps.js` (+ `.d.ts`, `main.js`, `preload.cjs`),
`core/desktop.ts`, git plugin `actions.ts`, `Changes.tsx`, `RepoView.tsx`, `MergeResolver.tsx`, `git.css`, their
tests, decision 0056, `docs/glossary.md`.
