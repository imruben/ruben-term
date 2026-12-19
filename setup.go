package main

import (
	"context"
	"os/exec"
	"path"
	"runtime"
	"sort"
	"strings"
	"time"
)

// The welcome guide of a new install (Config.SetupDone is false until it ends): what it
// can find on the computer, so there is less to type.

// SetupInfo is what the guide suggests for a shell.
type SetupInfo struct {
	Tools   []string      `json:"tools"`   // the AI commands that are installed
	Folders []SetupFolder `json:"folders"` // folders with git repos in them
}

// SetupFolder is a folder that could go in Config.ProjectRoots.
type SetupFolder struct {
	Path  string `json:"path"` // with ~ for home
	Repos int    `json:"repos"`
}

// setupFolders is where people usually keep their code, under the home folder.
func setupFolders() []string {
	names := []string{"dev", "dev/projects", "projects", "Projects", "code", "Code", "src", "repos", "git", "github",
		"workspace", "work", "Developer", "source/repos"}
	if runtime.GOOS != "darwin" { // there, looking into Documents asks the user for permission
		names = append(names, "Documents/GitHub")
	}
	out := make([]string, len(names))
	for i, n := range names {
		out[i] = "~/" + n
	}
	return out
}

// foldersWithRepos counts the git repos of each folder, keeping the order.
func foldersWithRepos(projects []Project, home string, fold bool) []SetupFolder {
	out := []SetupFolder{}
	at := map[string]int{}
	seen := map[string]bool{}
	for _, p := range projects {
		// projects and Projects are the same folder on macOS and Windows
		key := strings.ToLower(p.Path)
		if !p.Git || seen[key] {
			continue
		}
		seen[key] = true
		full := p.Path
		if fold {
			full = strings.ReplaceAll(full, `\`, "/")
		}
		dir := shortenHome(home, path.Dir(full), fold)
		i, ok := at[dir]
		if !ok {
			i = len(out)
			at[dir] = i
			out = append(out, SetupFolder{Path: dir})
		}
		out[i].Repos++
	}
	return out
}

// installedAI lists the AI commands found. A POSIX script does not read ~/.zshrc, so it
// also looks where their installers usually put them.
func (e *environment) installedAI(ctx context.Context) ([]string, error) {
	names := make([]string, 0, len(aiCommands))
	for n := range aiCommands {
		names = append(names, n)
	}
	sort.Strings(names)
	found := []string{}
	if e.Kind != "posix" {
		for _, n := range names {
			if _, err := exec.LookPath(n); err == nil {
				found = append(found, n)
			}
		}
		return found, nil
	}
	out, err := e.run(ctx, `for d in "$HOME/.local/bin" "$HOME/bin" "$HOME/.claude/local" "$HOME/.opencode/bin" "$HOME/.bun/bin" \
  "$HOME/.cargo/bin" "$HOME/go/bin" "$HOME/.npm-global/bin" "$HOME/.volta/bin" "$HOME/.local/share/pnpm" "$HOME/Library/pnpm" \
  /opt/homebrew/bin /usr/local/bin "$HOME"/.nvm/versions/node/*/bin; do
  [ -d "$d" ] && PATH="$PATH:$d"
done
for n in `+strings.Join(names, " ")+`; do
  p=$(command -v "$n" 2>/dev/null) || continue
  case $p in /mnt/[a-z]/*) continue ;; esac   # WSL: the Windows one
  echo "$n"
done
exit 0
`)
	if err != nil {
		return found, err
	}
	return append(found, strings.Fields(out)...), nil
}

// SetupInfo looks for AI tools and project folders on the profile's machine.
func (a *App) SetupInfo(profileID string) (SetupInfo, error) {
	info := SetupInfo{Tools: []string{}, Folders: []SetupFolder{}}
	e, err := a.env(profileID)
	if err != nil {
		return info, err
	}
	if err := e.prepare(); err != nil {
		return info, err
	}
	ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
	defer cancel()
	if info.Tools, err = e.installedAI(ctx); err != nil {
		return info, err
	}
	projects, err := e.projects(ctx, setupFolders())
	if err != nil {
		return info, err
	}
	info.Folders = foldersWithRepos(projects, e.home, e.Kind == "windows")
	return info, nil
}
