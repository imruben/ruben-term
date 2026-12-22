package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// The Git panel: what changed in the repo of the pane you are in, and the commands
// around it. git (and gh, for GitHub) run where the pane's files are: inside the WSL
// distro of a WSL tab, on the computer itself otherwise.

// toolEnv keeps git and gh from waiting for an answer nobody can type.
var toolEnv = []string{"GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0", "GH_PROMPT_DISABLED=1", "NO_COLOR=1", "GH_NO_UPDATE_NOTIFIER=1"}

const maxDiffFile = 4 << 20 // bigger files are not shown

// tool runs git or gh in dir (a folder of the environment, ~ allowed) and returns
// what it prints. The error is what it said on stderr.
func (e *environment) tool(ctx context.Context, dir, name string, args ...string) (string, error) {
	if err := e.prepare(); err != nil {
		return "", err
	}
	if e.scripted() {
		var sb strings.Builder
		sb.WriteString("export " + strings.Join(toolEnv, " ") + "\n")
		sb.WriteString("cd " + shQuote(dir) + " || exit 1\n")
		sb.WriteString("command -v " + name + " >/dev/null 2>&1 || { echo '" + name + ": not installed' >&2; exit 127; }\n")
		sb.WriteString("exec " + name)
		for _, a := range args {
			sb.WriteString(" " + shArg(a))
		}
		sb.WriteString("\n")
		return e.run(ctx, sb.String())
	}
	bin := findTool(name)
	if bin == "" {
		return "", errors.New(name + ": not installed")
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Dir = e.hostDir(dir)
	cmd.Env = append(os.Environ(), toolEnv...)
	hideWindow(cmd)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return stdout.String(), errors.New(msg)
	}
	return stdout.String(), nil
}

// scripted: git runs from a sh script, the only way into a WSL distro (tests use it
// on this computer's sh too).
func (e *environment) scripted() bool { return e.isWSL() || e.viaSh }

// shArg quotes one argument for sh.
func shArg(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// hostDir turns a folder of a native environment into one exec can use: ~ is home.
func (e *environment) hostDir(dir string) string {
	if dir == "" || dir == "~" {
		return e.home
	}
	if strings.HasPrefix(dir, "~/") || strings.HasPrefix(dir, `~\`) {
		return filepath.Join(e.home, filepath.FromSlash(dir[2:]))
	}
	return dir
}

// findTool looks for a program in PATH and, on macOS, where Homebrew puts it: an app
// started from the Finder has a short PATH.
func findTool(name string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	if runtime.GOOS == "darwin" {
		for _, d := range []string{"/opt/homebrew/bin", "/usr/local/bin"} {
			p := filepath.Join(d, name)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

func (e *environment) git(ctx context.Context, dir string, args ...string) (string, error) {
	return e.tool(ctx, dir, "git", append([]string{"-c", "core.quotepath=off", "-c", "color.ui=false"}, args...)...)
}

// GitFile is a changed file. X is its state in the index (staged), Y in the working
// folder: a git status letter (M, A, D, R, C, U, T) or "." for none.
type GitFile struct {
	Path string `json:"path"`
	Orig string `json:"orig,omitempty"` // the name before a rename
	X    string `json:"x"`
	Y    string `json:"y"`
	// Kind is "changed", "untracked" or "conflict".
	Kind string `json:"kind"`
	// Add and Del are the lines added and deleted since the last commit (0 for
	// untracked and binary files).
	Add int `json:"add"`
	Del int `json:"del"`
}

// GitStatus is the repo of a folder. Repo is false when the folder is not in one.
type GitStatus struct {
	Repo       bool      `json:"repo"`
	Root       string    `json:"root"`
	Branch     string    `json:"branch"` // empty when detached
	Commit     string    `json:"commit"`
	HasCommits bool      `json:"hasCommits"`
	Upstream   string    `json:"upstream"`
	Ahead      int       `json:"ahead"`
	Behind     int       `json:"behind"`
	HasRemote  bool      `json:"hasRemote"`
	Files      []GitFile `json:"files"`
}

// parseStatus reads `git status --porcelain=v2 --branch -z`.
func parseStatus(out string) GitStatus {
	st := GitStatus{Repo: true, Files: []GitFile{}}
	recs := strings.Split(out, "\x00")
	for i := 0; i < len(recs); i++ {
		r := recs[i]
		if len(r) < 2 {
			continue
		}
		switch r[0] {
		case '#':
			key, val, _ := strings.Cut(r[2:], " ")
			switch key {
			case "branch.oid":
				st.HasCommits = val != "(initial)"
				if st.HasCommits && len(val) >= 7 {
					st.Commit = val[:7]
				}
			case "branch.head":
				if val != "(detached)" {
					st.Branch = val
				}
			case "branch.upstream":
				st.Upstream = val
			case "branch.ab":
				for _, f := range strings.Fields(val) {
					n, _ := strconv.Atoi(f[1:])
					if f[0] == '+' {
						st.Ahead = n
					} else {
						st.Behind = n
					}
				}
			}
		case '1', '2', 'u':
			fields := map[byte]int{'1': 9, '2': 10, 'u': 11}[r[0]]
			f := strings.SplitN(r, " ", fields)
			if len(f) < fields || len(f[1]) != 2 {
				continue
			}
			file := GitFile{Path: f[fields-1], X: f[1][:1], Y: f[1][1:], Kind: "changed"}
			if r[0] == 'u' {
				file.Kind = "conflict"
			}
			if r[0] == '2' && i+1 < len(recs) {
				i++
				file.Orig = recs[i]
			}
			st.Files = append(st.Files, file)
		case '?':
			st.Files = append(st.Files, GitFile{Path: r[2:], X: ".", Y: "?", Kind: "untracked"})
		}
	}
	return st
}

func (e *environment) gitStatus(ctx context.Context, dir string) (GitStatus, error) {
	root, err := e.git(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		if strings.Contains(err.Error(), "not a git repository") || strings.Contains(err.Error(), "cannot change to") ||
			strings.Contains(err.Error(), "No such file") {
			return GitStatus{Files: []GitFile{}}, nil
		}
		return GitStatus{Files: []GitFile{}}, err
	}
	root = strings.TrimSpace(root)
	out, err := e.git(ctx, root, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all")
	if err != nil {
		return GitStatus{Files: []GitFile{}}, err
	}
	st := parseStatus(out)
	st.Root = root
	st.HasRemote = st.Upstream != ""
	if !st.HasRemote {
		r, _ := e.git(ctx, root, "remote")
		st.HasRemote = strings.TrimSpace(r) != ""
	}
	if st.HasCommits && len(st.Files) > 0 { // only for show: an error leaves zeros
		if out, err := e.git(ctx, root, "diff", "HEAD", "--numstat", "--no-ext-diff", "-z"); err == nil {
			countLines(st.Files, out)
		}
	}
	return st, nil
}

// countLines fills in the lines of each file from `git diff --numstat -z`.
func countLines(files []GitFile, out string) {
	at := map[string]int{}
	for i, f := range files {
		at[f.Path] = i
	}
	recs := strings.Split(out, "\x00")
	for i := 0; i < len(recs); i++ {
		f := strings.SplitN(recs[i], "\t", 3)
		if len(f) < 3 {
			continue
		}
		name := f[2]
		if name == "" && i+2 < len(recs) { // a rename: the old and the new name follow
			name = recs[i+2]
			i += 2
		}
		if j, ok := at[name]; ok {
			files[j].Add, _ = strconv.Atoi(f[0])
			files[j].Del, _ = strconv.Atoi(f[1])
		}
	}
}

// cleanRel checks that p is a path inside the repo, as git prints it.
func cleanRel(p string) (string, error) {
	c := path.Clean(strings.ReplaceAll(p, `\`, "/"))
	if p == "" || c == "." || path.IsAbs(c) || c == ".." || strings.HasPrefix(c, "../") || (len(c) > 1 && c[1] == ':') {
		return "", errors.New("not a file of the repo: " + p)
	}
	return c, nil
}

// GitDiff is the two sides of a changed file. Modified is editable when it is the file
// in the working folder.
type GitDiff struct {
	Original string `json:"original"`
	Modified string `json:"modified"`
	Editable bool   `json:"editable"`
	Binary   bool   `json:"binary"`
	TooBig   bool   `json:"tooBig"`
	CRLF     bool   `json:"crlf"` // the file uses Windows line ends (kept when saved)
}

func textual(s string) bool {
	head := s
	if len(head) > 8000 {
		head = head[:8000]
	}
	return !strings.Contains(head, "\x00") && utf8.ValidString(s)
}

// readWork reads a file of the working folder ("" and false when it is not there).
func (e *environment) readWork(ctx context.Context, root, rel string) (string, bool) {
	if e.scripted() {
		out, err := e.run(ctx, "cd "+shQuote(root)+" || exit 1\n[ -f "+shArg(rel)+" ] || exit 3\nexec cat -- "+shArg(rel)+"\n")
		return out, err == nil
	}
	data, err := os.ReadFile(filepath.Join(e.hostDir(root), filepath.FromSlash(rel)))
	return string(data), err == nil
}

// gitDiff: staged compares the last commit with the index; otherwise the index (or
// the last commit) with the working folder, like VS Code's Source Control.
func (e *environment) gitDiff(ctx context.Context, root string, f GitFile, staged bool) (GitDiff, error) {
	rel, err := cleanRel(f.Path)
	if err != nil {
		return GitDiff{}, err
	}
	orig := rel
	if f.Orig != "" {
		if orig, err = cleanRel(f.Orig); err != nil {
			return GitDiff{}, err
		}
	}
	show := func(spec string) string {
		out, err := e.git(ctx, root, "show", spec)
		if err != nil {
			return ""
		}
		return out
	}
	var d GitDiff
	switch {
	case staged:
		d.Original = show("HEAD:" + orig)
		d.Modified = show(":" + rel)
	case f.Kind == "untracked":
		d.Modified, d.Editable = e.readWork(ctx, root, rel)
	case f.Kind == "conflict":
		d.Original = show("HEAD:" + rel)
		d.Modified, d.Editable = e.readWork(ctx, root, rel)
	default: // against the index: with staged changes, what is left to stage
		d.Original = show(":" + rel)
		d.Modified, d.Editable = e.readWork(ctx, root, rel)
	}
	if len(d.Original) > maxDiffFile || len(d.Modified) > maxDiffFile {
		return GitDiff{TooBig: true}, nil
	}
	if !textual(d.Original) || !textual(d.Modified) {
		return GitDiff{Binary: true}, nil
	}
	d.CRLF = strings.Contains(d.Modified, "\r\n")
	d.Original = strings.ReplaceAll(d.Original, "\r\n", "\n")
	d.Modified = strings.ReplaceAll(d.Modified, "\r\n", "\n")
	return d, nil
}

// saveWork writes a file of the working folder (what you edited in the diff).
func (e *environment) saveWork(ctx context.Context, root, file, content string, crlf bool) error {
	rel, err := cleanRel(file)
	if err != nil {
		return err
	}
	content = strings.ReplaceAll(content, "\r\n", "\n")
	if crlf {
		content = strings.ReplaceAll(content, "\n", "\r\n")
	}
	if e.scripted() {
		enc := base64.StdEncoding.EncodeToString([]byte(content))
		var sb strings.Builder
		sb.WriteString("set -e\ncd " + shQuote(root) + "\nbase64 -d > " + shArg(rel) + " <<'RUBEN_TERM_EOF'\n")
		for len(enc) > 76 {
			sb.WriteString(enc[:76] + "\n")
			enc = enc[76:]
		}
		sb.WriteString(enc + "\nRUBEN_TERM_EOF\n")
		_, err := e.run(ctx, sb.String())
		return err
	}
	full := filepath.Join(e.hostDir(root), filepath.FromSlash(rel))
	mode := os.FileMode(0o644)
	if st, err := os.Stat(full); err == nil {
		mode = st.Mode().Perm()
	}
	return os.WriteFile(full, []byte(content), mode)
}

func pathArgs(paths []string) ([]string, error) {
	out := []string{"--"}
	for _, p := range paths {
		rel, err := cleanRel(p)
		if err != nil {
			return nil, err
		}
		out = append(out, rel)
	}
	if len(paths) == 0 {
		out = append(out, ".")
	}
	return out, nil
}

// gitStage stages files (all of them when paths is empty).
func (e *environment) gitStage(ctx context.Context, root string, paths []string) error {
	args, err := pathArgs(paths)
	if err != nil {
		return err
	}
	_, err = e.git(ctx, root, append([]string{"add", "-A"}, args...)...)
	return err
}

func (e *environment) gitUnstage(ctx context.Context, root string, paths []string) error {
	args, err := pathArgs(paths)
	if err != nil {
		return err
	}
	if _, err := e.git(ctx, root, "rev-parse", "-q", "--verify", "HEAD"); err != nil {
		// no commit yet: nothing to go back to, so take them out of the index
		_, err = e.git(ctx, root, append([]string{"rm", "--cached", "-r", "-q"}, args...)...)
		return err
	}
	_, err = e.git(ctx, root, append([]string{"restore", "--staged"}, args...)...)
	return err
}

// gitDiscard throws away what changed in the working folder: tracked files go back to
// the index, untracked ones are deleted.
func (e *environment) gitDiscard(ctx context.Context, root string, tracked, untracked []string) error {
	if len(tracked) > 0 {
		args, err := pathArgs(tracked)
		if err != nil {
			return err
		}
		if _, err := e.git(ctx, root, append([]string{"restore", "--worktree"}, args...)...); err != nil {
			return err
		}
	}
	if len(untracked) > 0 {
		args, err := pathArgs(untracked)
		if err != nil {
			return err
		}
		if _, err := e.git(ctx, root, append([]string{"clean", "-f", "-q"}, args...)...); err != nil {
			return err
		}
	}
	return nil
}

func (e *environment) gitCommit(ctx context.Context, root, message string, all, amend bool) (string, error) {
	if strings.TrimSpace(message) == "" && !amend {
		return "", errors.New("write a commit message first")
	}
	if all {
		if err := e.gitStage(ctx, root, nil); err != nil {
			return "", err
		}
	}
	args := []string{"commit"}
	if amend {
		args = append(args, "--amend")
		if strings.TrimSpace(message) == "" {
			args = append(args, "--no-edit")
		}
	}
	if strings.TrimSpace(message) != "" {
		args = append(args, "-m", message)
	}
	out, err := e.git(ctx, root, args...)
	return firstLine(out), err
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

// remote is where push and tags go: the remote of the branch's upstream, else origin,
// else the first one.
func (e *environment) remote(ctx context.Context, root string) (string, error) {
	if up, err := e.git(ctx, root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"); err == nil {
		if r, _, ok := strings.Cut(strings.TrimSpace(up), "/"); ok && r != "" {
			return r, nil
		}
	}
	out, err := e.git(ctx, root, "remote")
	if err != nil {
		return "", err
	}
	names := strings.Fields(out)
	for _, n := range names {
		if n == "origin" {
			return n, nil
		}
	}
	if len(names) == 0 {
		return "", errors.New("this repo has no remote")
	}
	return names[0], nil
}

// quietFetch are the options of the fetch the app does by itself: it fails instead of
// opening a window to log in or waiting for an ssh password.
func (e *environment) quietFetch(ctx context.Context, root string) []string {
	args := []string{"-c", "credential.interactive=false"}
	own, _ := e.git(ctx, root, "config", "core.sshCommand")
	if strings.TrimSpace(own) == "" && (e.scripted() || os.Getenv("GIT_SSH") == "") {
		args = append(args, "-c", "core.sshCommand=ssh -o BatchMode=yes")
	}
	return append(args, "fetch", "--quiet")
}

// gitSync is push, pull, fetch, autoFetch (by the app, not asked for), sync (pull then
// push), pushTags or fetchTags.
func (e *environment) gitSync(ctx context.Context, root, op string) error {
	switch op {
	case "pull":
		_, err := e.git(ctx, root, "pull")
		return err
	case "fetch":
		_, err := e.git(ctx, root, "fetch", "--prune")
		return err
	case "autoFetch":
		_, err := e.git(ctx, root, e.quietFetch(ctx, root)...)
		return err
	case "fetchTags":
		_, err := e.git(ctx, root, "fetch", "--tags", "--force")
		return err
	case "push":
		if _, err := e.git(ctx, root, "rev-parse", "--abbrev-ref", "@{u}"); err == nil {
			_, err = e.git(ctx, root, "push")
			return err
		}
		r, err := e.remote(ctx, root)
		if err != nil {
			return err
		}
		_, err = e.git(ctx, root, "push", "-u", r, "HEAD")
		return err
	case "sync":
		if err := e.gitSync(ctx, root, "pull"); err != nil {
			return err
		}
		return e.gitSync(ctx, root, "push")
	case "pushTags":
		r, err := e.remote(ctx, root)
		if err != nil {
			return err
		}
		_, err = e.git(ctx, root, "push", r, "--tags")
		return err
	}
	return errors.New("unknown git command: " + op)
}

// GitBranch is a local branch, or one of a remote (Remote: origin/feature).
type GitBranch struct {
	Name     string `json:"name"`
	Remote   bool   `json:"remote"`
	Current  bool   `json:"current"`
	Upstream string `json:"upstream"`
	When     string `json:"when"`
	Subject  string `json:"subject"`
}

func parseBranches(out string) []GitBranch {
	res := []GitBranch{}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(f) < 5 {
			continue
		}
		b := GitBranch{Current: f[0] == "*", Upstream: f[2], When: f[3], Subject: f[4]}
		switch {
		case strings.HasPrefix(f[1], "refs/heads/"):
			b.Name = strings.TrimPrefix(f[1], "refs/heads/")
		case strings.HasPrefix(f[1], "refs/remotes/"):
			b.Name, b.Remote = strings.TrimPrefix(f[1], "refs/remotes/"), true
			if strings.HasSuffix(b.Name, "/HEAD") {
				continue
			}
		default:
			continue
		}
		res = append(res, b)
	}
	return res
}

func (e *environment) gitBranches(ctx context.Context, root string) ([]GitBranch, error) {
	out, err := e.git(ctx, root, "for-each-ref", "--sort=-committerdate",
		"--format=%(HEAD)%09%(refname)%09%(upstream:short)%09%(committerdate:relative)%09%(contents:subject)", "refs/heads", "refs/remotes")
	if err != nil {
		return nil, err
	}
	return parseBranches(out), nil
}

// gitSwitch goes to a branch; one of a remote becomes a local branch that tracks it.
// create: a new branch from here.
func (e *environment) gitSwitch(ctx context.Context, root, name string, create bool) error {
	if strings.HasPrefix(name, "-") || strings.TrimSpace(name) == "" {
		return errors.New("not a branch name: " + name)
	}
	args := []string{"switch"}
	if create {
		args = append(args, "-c")
	}
	_, err := e.git(ctx, root, append(args, name)...)
	return err
}

// GitTag is a tag; Message is empty for a lightweight one.
type GitTag struct {
	Name      string `json:"name"`
	When      string `json:"when"`
	Annotated bool   `json:"annotated"`
	Message   string `json:"message"`
	Commit    string `json:"commit"`
}

func parseTags(out string) []GitTag {
	res := []GitTag{}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(f) < 6 || f[0] == "" {
			continue
		}
		t := GitTag{Name: f[0], When: f[1], Annotated: f[2] == "tag", Commit: f[4]}
		if t.Annotated {
			t.Message, t.Commit = f[3], f[5]
		}
		res = append(res, t)
	}
	return res
}

func (e *environment) gitTags(ctx context.Context, root string) ([]GitTag, error) {
	out, err := e.git(ctx, root, "for-each-ref", "--sort=-creatordate", "--count=100",
		"--format=%(refname:short)%09%(creatordate:relative)%09%(objecttype)%09%(contents:subject)%09%(objectname:short)%09%(*objectname:short)", "refs/tags")
	if err != nil {
		return nil, err
	}
	return parseTags(out), nil
}

// GitTagInput makes (or moves, with Force) a tag. A message makes it annotated.
type GitTagInput struct {
	Name    string `json:"name"`
	Message string `json:"message"`
	Ref     string `json:"ref"` // empty: HEAD
	Force   bool   `json:"force"`
	Push    bool   `json:"push"`
}

func validRefName(name string) error {
	if name == "" || strings.HasPrefix(name, "-") || strings.ContainsAny(name, " ~^:?*[\\") || strings.Contains(name, "..") {
		return errors.New("not a valid name: " + name)
	}
	return nil
}

func (e *environment) gitTag(ctx context.Context, root string, in GitTagInput) error {
	if err := validRefName(in.Name); err != nil {
		return err
	}
	args := []string{"tag"}
	if in.Force {
		args = append(args, "-f")
	}
	if strings.TrimSpace(in.Message) != "" {
		args = append(args, "-a", "-m", in.Message)
	}
	args = append(args, in.Name)
	if in.Ref != "" {
		if strings.HasPrefix(in.Ref, "-") {
			return errors.New("not a commit: " + in.Ref)
		}
		args = append(args, in.Ref)
	}
	if _, err := e.git(ctx, root, args...); err != nil {
		return err
	}
	if in.Push {
		return e.gitPushTag(ctx, root, in.Name, in.Force)
	}
	return nil
}

func (e *environment) gitPushTag(ctx context.Context, root, name string, force bool) error {
	if err := validRefName(name); err != nil {
		return err
	}
	r, err := e.remote(ctx, root)
	if err != nil {
		return err
	}
	args := []string{"push"}
	if force {
		args = append(args, "--force")
	}
	_, err = e.git(ctx, root, append(args, r, "refs/tags/"+name)...)
	return err
}

// gitDeleteTag deletes a tag here and, with remote, on the remote too.
func (e *environment) gitDeleteTag(ctx context.Context, root, name string, remote bool) error {
	if err := validRefName(name); err != nil {
		return err
	}
	if _, err := e.git(ctx, root, "tag", "-d", name); err != nil {
		return err
	}
	if !remote {
		return nil
	}
	r, err := e.remote(ctx, root)
	if err != nil {
		return err
	}
	_, err = e.git(ctx, root, "push", r, "--delete", "refs/tags/"+name)
	return err
}

// GitCommitInfo is a commit of the history list.
type GitCommitInfo struct {
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
	Author  string `json:"author"`
	When    string `json:"when"`
	Refs    string `json:"refs"`
}

func parseLog(out string) []GitCommitInfo {
	res := []GitCommitInfo{}
	for _, rec := range strings.Split(out, "\x1e") {
		f := strings.Split(strings.Trim(rec, "\r\n"), "\x1f")
		if len(f) < 5 || f[0] == "" {
			continue
		}
		res = append(res, GitCommitInfo{Hash: f[0], Subject: f[1], Author: f[2], When: f[3], Refs: f[4]})
	}
	return res
}

func (e *environment) gitLog(ctx context.Context, root string, n int) ([]GitCommitInfo, error) {
	if _, err := e.git(ctx, root, "rev-parse", "-q", "--verify", "HEAD"); err != nil {
		return []GitCommitInfo{}, nil
	}
	out, err := e.git(ctx, root, "log", "-n", strconv.Itoa(n), "--format=%h%x1f%s%x1f%an%x1f%cr%x1f%D%x1e")
	if err != nil {
		return nil, err
	}
	return parseLog(out), nil
}

// gitFiles lists the files of the repo: the tracked ones and the new ones git does
// not ignore, sorted.
func (e *environment) gitFiles(ctx context.Context, root string) ([]string, error) {
	out, err := e.git(ctx, root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	if err != nil {
		return nil, err
	}
	return parseFiles(out), nil
}

func parseFiles(out string) []string {
	seen := map[string]bool{}
	files := []string{}
	for _, f := range strings.Split(out, "\x00") {
		if f == "" || seen[f] {
			continue
		}
		seen[f] = true
		files = append(files, f)
	}
	sort.Strings(files)
	return files
}

// GitMatch is a line found by gitGrep.
type GitMatch struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

const maxMatches = 300

// gitGrep looks for text (any case, not a pattern) in the files of the repo,
// tracked or new, and gives at most maxMatches lines.
func (e *environment) gitGrep(ctx context.Context, root, query string) ([]GitMatch, error) {
	if strings.TrimSpace(query) == "" {
		return []GitMatch{}, nil
	}
	out, err := e.git(ctx, root, "grep", "-n", "-z", "-I", "-i", "-F", "--untracked", "--max-count=20", "-e", query)
	if err != nil && strings.TrimSpace(out) == "" {
		msg := strings.ToLower(err.Error())
		if strings.Contains(msg, "fatal") || strings.Contains(msg, "error") || strings.Contains(msg, "not installed") {
			return nil, err
		}
		return []GitMatch{}, nil // exit status 1: nothing found
	}
	return parseGrep(out), nil
}

// parseGrep reads `git grep -n -z`: path NUL line NUL text, one match a line.
func parseGrep(out string) []GitMatch {
	ms := []GitMatch{}
	for _, l := range strings.Split(out, "\n") {
		parts := strings.SplitN(l, "\x00", 3)
		if len(parts) < 3 {
			continue
		}
		n, err := strconv.Atoi(parts[1])
		if err != nil {
			continue
		}
		text := strings.TrimSpace(strings.TrimSuffix(parts[2], "\r"))
		if len(text) > 300 {
			text = text[:300]
		}
		ms = append(ms, GitMatch{Path: parts[0], Line: n, Text: text})
		if len(ms) >= maxMatches {
			break
		}
	}
	return ms
}
