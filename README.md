# ruben-term

A terminal app for Windows and macOS, built for people who write code all day.

It does what a normal terminal does (tabs, copy/paste, themes), and adds the things
you usually keep in other windows: what's running on which port, your SSH servers,
your projects, and one-click buttons to start tools like Claude or opencode in the
folder you're working in.

It's a single small program (about 13 MB), not an Electron app.

## Features

**Tabs and split panes.** Open as many tabs as you like, and split any of them into
side-by-side or stacked panes. New tabs and panes open in the folder you're already
in.

Each tab says what it is: its name, and the folder below it. A tab with Claude Code takes
the subject of the conversation as its name and shows how it goes: a turning circle while
Claude works, and a dot when it finished while you were somewhere else. In a split tab,
every pane has its own name on top. Double-click a tab or a pane's name to call it what you
like (or `Ctrl+Shift+R`); leave it empty to go back to the automatic name. Your names are
still there when you reopen the app, and the command palette finds tabs by them.

**AI tools.** Settings → AI is where you pick the AI command-line tools you use:
Claude, opencode, Gemini, Codex, Copilot, Aider and others with one click, or any
command you type. Each one opens in a new tab, in the current folder, from the buttons
at the top right, the palette or the Projects panel. The first one is the default. One
switch turns every AI feature off (buttons, palette entries and the usage badges).

**One-click launchers.** Your own programs, such as `pnpm dev` or `ssh myserver`, can
also be buttons at the top right (Settings → Launchers).

**Command palette.** Press `Ctrl+Shift+P` (`⌘K` on Mac) and type to find any tab,
project, server, port, launcher or action. On a project, `Enter` opens it in the
current pane, `Shift+Enter` opens it with your default AI tool, `Alt+1`…`Alt+9`
(`⌥1`… on Mac) or the buttons on the row with another one.

**Project bar.** The bar at the bottom shows the git project of the pane you are in, and
the way your work goes: *changes → push → Actions* (and *deploy*, if you use Dokploy). It updates by itself while you, or an
AI tool, work.
- Each step has its icon: a file for your changes, the GitHub logo, the boxes of Actions, a rocket
  for the deploy. Green is fine, yellow waits for you or is running, red failed.
- The **branch** stands out when you are not on the main one. Click it to switch or to
  create another.
- **Changes** says how many files changed and how many lines. Rest the mouse on it to see
  which ones; click it to open them in a window.
- **Push** says how many commits wait to be pushed or pulled, or that you are up to date. The
  app looks for new commits every 3 minutes (it only fetches; your files do not change).
  Change how often, or turn it off, in Settings → Git.
- When your branch is behind, a **Pull** button shows at the right, even while you have
  changes to commit.
- **Actions** follows the GitHub Actions of your last push, wherever you pushed from. Click
  it to see each job and its steps live, cancel it or run it again. A message tells you when
  they end, even if you moved to another project.
- **The button at the right is the next step**: *Commit with Claude*, *Push*, *Pull*, or
  *Fix it with Claude* when the Actions fail (it opens Claude in a new tab, asked to read
  the log and fix it).
- The **Git** button has everything else: commit, push, pull, switch branch, tags, open the
  project on GitHub, a pull request or a release.

Actions need the GitHub CLI (`gh`, logged in with `gh auth login`). Settings → Git turns
the bar off.

**Run button.** When the project has a `Makefile`, the project bar gets a ▶ button that starts
it (the first of `dev`, `start`, `serve`, `up` or `run`) in the background, without opening a
pane.
- While it runs, the button shows its name and a ■ that stops it (like `Ctrl+C`). Click the
  name to see the output over the terminals; `Esc` hides it and the program keeps running.
  **Open in a tab** turns it into a normal tab.
- The arrow lists every target of the `Makefile`, with its description (`target: ## text`),
  and those of a `Makefile.custom` if there is one. They are in the command palette too.
- A message tells you when a target ends or fails. Names like `release`, `deploy`, `clean` or
  `db-…` ask before they run.
- Programs keep running when you go to another project, and stop when you close the app.

**Docker.** The *Docker* button at the top right (or `Ctrl+Shift+6`) shows your containers,
grouped by their `docker compose` project, with the CPU and memory each one uses. Start, stop
or restart one, or the whole project, and click a port to open it in the browser. Click a
container to see its log live, open a shell in it, or remove it once it is stopped.
- When the project you are in has a compose file, the project bar gets a Docker button too: how
  many containers run, or which one crashed, with a ▶ that starts them (`docker compose up`) and
  a ■ that stops them. Its arrow has the rest: build, restart, remove, and the open ports.
- `docker compose` runs in the background, like the Run button: a message tells you when it ends,
  and you can see its output.
- Containers of a folder above your project, which several projects may share, show in the
  window but not in the bar.

It uses the `docker` command of the shell you are in (your WSL distro, for example). If Docker
Desktop is not running, you can start it from there. Settings → Git turns it off.

**Deploys (Dokploy).** If your projects run on your own server with
[Dokploy](https://dokploy.com), the project bar can show one more step: whether your last
commit is live, how the deploy of your last push goes, and if it failed. It is off until you
tick *Dokploy runs here* in one of your servers in Settings → Servers, and write the address of
your Dokploy and an API key.
- The app finds the service of a project by its git repo. If it is wrong, choose another in
  Settings.
- Click the step (or `Ctrl+Shift+J`) to see the last deploys with their build logs, and what
  the app prints. From there you can also deploy, cancel, stop, start, or go back to an older
  version (when rollbacks are on in Dokploy). It asks first, and Settings can turn these off.
- A message tells you when a deploy ends, and *Fix the deploy with Claude* opens Claude with
  the build log.

**Server window.** With Dokploy on, the *Server* button at the top right (or `Ctrl+Shift+X`)
shows the whole server: every project, app and database, which ones are failing, and the CPU
and memory each one uses. Click one to see:
- its **deploys**, its **log**, and its details: address, repo, containers, backups.
- its **variables**, if you turn them on in Settings. The values are hidden until you ask.
  Change them as a list or as text, see what changed before you save, and save them alone or
  with a new deploy. It also says which names of your `.env` and `.env.example` the server
  does not have.

It also has the CPU, memory and disk of the machine, when Dokploy is set up in one of your ssh
servers.

The API key can do what your Dokploy user can. It is kept in its own file next to
`config.json`, readable only by you, and it is only sent to the address you wrote.

**Commit with Claude.** One click (or `Ctrl+Shift+M`) and Claude reads the changes, writes
the message in the style of your repo and commits: what is staged, or everything when
nothing is. A message shows what it wrote, with an **Undo**. It uses Claude Code with the
login you already have, so it needs no API key and counts towards the limits of your plan.
The changes are sent to Claude, but not the text of files that usually hold passwords (such
as `.env`), and it asks before it commits a new one of those. Choose the model in
Settings → Git.

**Git window.** It opens over the terminals, on the first change, with the side-by-side (or
one-column) diff of each file. `Esc` closes it.
- The current side of a diff can be edited: `Ctrl+S` saves it, and the arrow between the two
  sides reverts a change. By default only the changed parts show; click a fold, or the
  button in the diff, to see the whole file.
- Stage, unstage and discard files, and commit with your own message (`Ctrl+Enter`) or let
  Claude write it for you to read first (**Write with Claude**).
- Push, pull and fetch, see the history, and create, edit, move, push or delete tags and
  GitHub releases. They use your usual git login on the machine the pane runs on; when git
  needs a password, the app offers to run the command in a terminal.
- **Files** has every file of the project as a tree, with a filter: read them, edit them,
  or open them on GitHub. Jump to any file by name with `Ctrl+Shift+O` (`⌘O`), and search
  the text inside all the files with `Ctrl+Shift+H` (`⌘⇧F`).

If you prefer Git in the side panel, choose it in Settings → Git.

**Side panels:**
- **Ports** lists every program listening on a port, which project it belongs to, and
  the Docker container behind it. Click a port to open it in the browser, or stop the
  program. Hide the ones you don't care about (like VS Code's helpers): by port, by
  program or by folder. The panel says when some are hidden, and Settings → Ports
  shows them again.
- **SSH** lists your servers. Click one to connect in a new tab.
- **Projects** lists the folders you work in, with git repos first. Click one to open a
  tab there, or start it straight away with a launcher.

**Copilot usage.** A small badge in the top bar shows how much of your GitHub Copilot
premium requests you've used this month, with a ring that fills up and changes color
as you get near the limit (the same numbers as github.com/settings/copilot/features).
Click it for the exact count, how many are left, when it resets and how many you can
use per day until then. It updates every 10 minutes and needs the GitHub
CLI (`gh`, logged in with `gh auth login`). Turn it off in Settings → AI.

**Claude usage.** If you use Claude Code with a Claude Pro or Max plan, a badge with
the Claude logo shows how much of your limits you've used (whichever of the 5-hour
and weekly limits is fuller). Click it to see each limit with a bar and when it
resets. It uses Claude Code's own login, so you just need to have run `claude` and
logged in once. It updates every 10 minutes. Turn it off in Settings → AI.

**Picks up where you left off.** Close the app and reopen it to get the same tabs,
panes and folders back. Programs from your launchers (Claude, opencode…) and ssh start
again; any other command waits at the prompt until you press Enter.
On Windows, scroll up to see the saved output. If a restored WSL shell stays blank,
the app retries once unless you sent input or a program was launched. You can also
use **Restart shell** in an unresponsive pane to open a shell in the same folder.

**Works with WSL.** On Windows you can open any WSL distro, PowerShell or cmd. `code .`
and `open` work from inside WSL.

**Git shortcuts built in.** Short commands like `gst`, `gco`, `gp` and `gpr`. Type
`ghelp` to see the full list.

**Settings screen.** Choose your font (from the fonts installed on your computer),
theme, default shell, launchers, servers and project folders without editing any file.
You can open it with `Ctrl+,` or the gear icon.

**The usual terminal features** are there too: find in scrollback, clickable links,
zoom, light and dark themes, and a dot on any tab that wants your attention.

**Welcome guide.** The first time you open ruben-term, a short guide explains the window
and helps you choose the theme, font, shell, project folders and AI tools. It finds the
AI tools you have installed and the folders with git repos, so there is little to type.
You can skip it, and open it again from the palette (*Welcome guide*) or from Settings.

## Main shortcuts

| | Windows | macOS |
|---|---|---|
| Open Claude / opencode / VS Code (in the focused pane) | `Ctrl+Shift+L` / `Ctrl+Shift+K` / `Ctrl+Shift+S` | `⌘⇧L` / `⌘⇧K` / `⌘⇧S` |
| New tab | `Ctrl+Shift+T` | `⌘T` |
| Rename the tab | `Ctrl+Shift+R` | `⌘⇧R` |
| Split right / down | `Ctrl+Shift+D` / `Ctrl+Shift+E` | `⌘D` / `⌘⇧D` |
| Move between panes | `Ctrl+Alt+arrows` | `⌘⌥arrows` |
| Next / previous tab | `Ctrl+Shift+→` / `←` | `⌘⇧→` / `←` |
| Close pane | `Ctrl+Shift+W` | `⌘W` |
| Command palette | `Ctrl+Shift+P` | `⌘K` |
| Commit with Claude | `Ctrl+Shift+M` | `⌘⇧M` |
| GitHub Actions | `Ctrl+Shift+A` | `⌘⇧A` |
| Deploys (Dokploy) | `Ctrl+Shift+J` | `⌘⇧J` |
| Server (Dokploy) | `Ctrl+Shift+X` | `⌘⇧X` |
| Start or stop the project (`make dev`) / see its output | `Ctrl+Shift+U` / `Ctrl+Shift+Y` | `⌘⇧U` / `⌘⇧Y` |
| Ports / SSH / Projects / Git / Files | `Ctrl+Shift+1` … `5` (Git also `Ctrl+Shift+G`) | `⌃1` … `⌃5` (Git also `⌘⇧G`) |
| Docker | `Ctrl+Shift+6` | `⌃6` |
| Open a file by name / search inside the files | `Ctrl+Shift+O` / `Ctrl+Shift+H` | `⌘O` / `⌘⇧F` |
| Git diff: next change / next file | `F7` / `F8` (with `Shift`: previous) | same |
| Find | `Ctrl+Shift+F` | `⌘F` |
| Settings | `Ctrl+,` | `⌘,` |
| All the shortcuts | `Ctrl+Shift+/` | `⌘/` |

`Ctrl+Shift+/` (or the keyboard button in the bar) lists every shortcut, and you can
change any of them in **Settings → Shortcuts** (with warnings when a shortcut is
already in use). With a side
panel open, `Ctrl+Alt+→` (`⌘⌥→`) from the rightmost pane moves into it: the arrows move
around, `Enter` opens, `Esc` or `Ctrl+Alt+←` goes back to the terminal.

Any other key combination goes straight to the shell, so `Ctrl+C`, `Ctrl+R` and the
rest behave as usual.

On the command line, `Shift+←/→` (and `Shift+Home/End`, `Shift+Alt+←/→` by word) select
text like in an editor: typing replaces the selection, `Backspace` deletes it.

## Your shell setup is left alone

ruben-term runs its own zsh configuration, which lives in `~/.config/ruben-term`.
It reads your own settings from `~/.zshrc` (PATH, aliases and so on) but never
changes that file, and it doesn't affect any other terminal you use. To add something
only for ruben-term, put it in `~/.config/ruben-term/zsh/local.zsh`.

## Install

Download the latest version from the
[releases page](https://github.com/imruben/ruben-term/releases/latest).

**Windows.** Download `ruben-term-<version>-setup.exe` and open it. It installs for
your user only, so it doesn't ask for administrator rights, and it adds ruben-term to
the Start menu. You can uninstall it from Settings → Apps. The installer isn't signed,
so the first time Windows may show "Windows protected your PC". Click
**More info → Run anyway** to continue.

**macOS.** New releases don't include a macOS download. Build the app yourself on a Mac
with `make install-mac` (see [For developers](#for-developers)). It builds the app and
copies it to Applications. To update, quit the app, run `git pull` and `make install-mac`
again. The macOS version hasn't been tested much yet.

### Updates

ruben-term checks for a new version when it starts and every few hours after that.
When one is out, it shows a message at the bottom right. On Windows, **Update now**
installs the new version and reopens the app with your tabs as they were. On macOS
the button opens the download page. The new version also gets a button in the top
bar (**Update to …**) that does the same. To check by hand, click ↻ in the top bar or
choose *Check for updates* in the command palette.

## For developers

The app is written in Go with [Wails](https://wails.io). The terminal itself is
[xterm.js](https://xtermjs.org), drawn in the system's own web view (WebView2 on
Windows, WKWebView on macOS).

```bash
make tools             # once: the wails command
make test              # vet and tests
make install           # Windows, from WSL: build and install your local copy
make mac               # macOS: build build/bin/ruben-term.app
make install-mac       # macOS: build it and copy it to /Applications
make release V=1.2.3   # publish a new version
```

`make release` tags the commit and pushes the tag. GitHub Actions then builds the
Windows installer and publishes it on the
[releases page](https://github.com/imruben/ruben-term/releases). Installed apps pick
the new version up from there. Builds made by hand report their version as `dev` and
never ask to update.
