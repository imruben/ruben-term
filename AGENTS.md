# AGENTS.md

Instructions for AI coding agents (Claude Code, opencode, Codex, Cursor, etc.) working in this repo.

## Releases: never without an explicit request

**You may commit, but you must never create a release unless the user explicitly asks for one in the current conversation.**

In this repo, pushing a `v*` tag **is** a release: `.github/workflows/build.yml` builds the installers, publishes a GitHub release, and every installed copy of the app then offers the update to its user. So without an explicit request, do **not**:

- run `make release` (with any `V=`)
- create or push git tags (`git tag`, `git push --tags`, `git push origin v1.2.3`, `git push --follow-tags`)
- run `gh release create/edit/upload` or anything else that publishes a release
- change `info.productVersion` in `wails.json` or `main.version` to bump the version

"Commit this", "push it" or "ship the fix" do **not** count as asking for a release. If you're unsure, ask first.

## Commits

- Committing is allowed when it fits the task. Keep commits focused, and only commit after `make test` passes.
- Follow the existing message style: one short, plain-English summary line saying what changed for the user, e.g. `Move between panes with Ctrl+Alt+arrows; handle sessions that exit early`. No `feat:` style prefixes. The release notes are built from these lines.
- Don't commit build output (`build/bin/`, the `ruben-term` binary) or anything secret.
- Never force-push, rewrite published history, or amend commits that are already pushed.

## Project overview

ruben-term is a desktop terminal app for Windows and macOS, built with **Go + Wails v2** (`wails.json`, Wails v2.17.1).

- Go backend in the repo root (package `main`):
  - `main.go`, `app.go`: app startup and the methods the frontend calls
  - `session.go`: terminal sessions / PTY
  - `ports.go`, `devinfo.go`, `profile.go`: the ports, SSH and projects panels
  - `git.go`, `github.go`, `commit.go`: git, GitHub Actions and "Commit with Claude"
  - `config.go`, `fonts.go`: settings and fonts
  - `update.go`: checks GitHub releases for updates
  - `proc_windows.go` / `proc_other.go`: platform-specific process code (build tags)
- `frontend/`: plain HTML/CSS/JS (`index.html`, `app.js`, `flow.js` for the project bar and Actions window, `style.css`) with no bundler or npm. Third-party JS lives in `frontend/vendor/`.
- `shell/`: shell integration (zsh etc.) that the app ships.
- `scripts/`: Windows install script and the NSIS installer (`installer.nsi`).
- `third_party/`: vendored code. Don't edit it unless the user asks.

## Build & test

```sh
make test      # go vet (host + GOOS=windows) and go test. Run this before every commit
make windows   # build build/bin/ruben-term.exe (works from WSL/Linux)
make mac       # build the .app (macOS only)
make run       # WSL: build and start the app
make tools     # install the wails CLI
```

- Code must compile for **both** Windows and non-Windows. `make test` vets both, and CI builds both.
- Some tests use zsh (CI installs it).
- Use `gofmt`. Keep dependencies minimal and don't add frontend build tooling.

## Style

- Match the existing code: small, direct Go and vanilla JS, with comments only where the behavior isn't obvious.
- Write user-facing text (README, UI strings, commit messages) in plain, simple English.
- Update `README.md` when you change user-visible features or shortcuts.
