package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestParseStatus(t *testing.T) {
	out := strings.Join([]string{
		"# branch.oid 1234567890abcdef",
		"# branch.head main",
		"# branch.upstream origin/main",
		"# branch.ab +2 -1",
		"1 .M N... 100644 100644 100644 aaa bbb app.go",
		"1 A. N... 000000 100644 100644 000 ccc new file.txt",
		"2 R. N... 100644 100644 100644 ddd ddd R100 renamed.go", "old.go",
		"u UU N... 100644 100644 100644 100644 e1 e2 e3 both.go",
		"? notes/todo.md",
		"",
	}, "\x00")
	st := parseStatus(out)
	if !st.Repo || st.Branch != "main" || st.Commit != "1234567" || !st.HasCommits || st.Upstream != "origin/main" || st.Ahead != 2 || st.Behind != 1 {
		t.Fatalf("branch: %+v", st)
	}
	want := []GitFile{
		{Path: "app.go", X: ".", Y: "M", Kind: "changed"},
		{Path: "new file.txt", X: "A", Y: ".", Kind: "changed"},
		{Path: "renamed.go", Orig: "old.go", X: "R", Y: ".", Kind: "changed"},
		{Path: "both.go", X: "U", Y: "U", Kind: "conflict"},
		{Path: "notes/todo.md", X: ".", Y: "?", Kind: "untracked"},
	}
	if !reflect.DeepEqual(st.Files, want) {
		t.Fatalf("files:\n got %+v\nwant %+v", st.Files, want)
	}

	st = parseStatus("# branch.oid (initial)\x00# branch.head (detached)\x00")
	if st.HasCommits || st.Branch != "" {
		t.Fatalf("initial: %+v", st)
	}
}

func TestCleanRel(t *testing.T) {
	for _, ok := range []string{"a.go", "dir/b c.txt", "x/../y"} {
		if _, err := cleanRel(ok); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
	for _, bad := range []string{"", ".", "..", "../x", "/etc/passwd", `C:\x`, `..\x`} {
		if _, err := cleanRel(bad); err == nil {
			t.Errorf("%q: want an error", bad)
		}
	}
}

func TestParseRefs(t *testing.T) {
	b := parseBranches("*\trefs/heads/main\torigin/main\t2 hours ago\tFix it\n \trefs/remotes/origin/HEAD\t\t2 hours ago\tFix it\n \trefs/remotes/origin/feat\t\t3 days ago\tFeat\n")
	if len(b) != 2 || !b[0].Current || b[0].Name != "main" || b[0].Upstream != "origin/main" || !b[1].Remote || b[1].Name != "origin/feat" {
		t.Fatalf("branches: %+v", b)
	}
	tags := parseTags("v1.1.0\t1 day ago\ttag\truben-term 1.1.0\taaaaaaa\tbbbbbbb\nv1.0.0\t2 days ago\tcommit\tSome commit\tccccccc\t\n")
	if len(tags) != 2 || !tags[0].Annotated || tags[0].Commit != "bbbbbbb" || tags[0].Message != "ruben-term 1.1.0" ||
		tags[1].Annotated || tags[1].Commit != "ccccccc" || tags[1].Message != "" {
		t.Fatalf("tags: %+v", tags)
	}
	log := parseLog("abc1234\x1fFix: a\tb\x1fRuben\x1f2 hours ago\x1fHEAD -> main, tag: v1\x1e\ndef5678\x1fFirst\x1fRuben\x1f3 days ago\x1f\x1e\n")
	if len(log) != 2 || log[0].Subject != "Fix: a\tb" || log[0].Refs != "HEAD -> main, tag: v1" || log[1].Hash != "def5678" {
		t.Fatalf("log: %+v", log)
	}
}

func TestReleaseArgs(t *testing.T) {
	got, err := releaseArgs(GhReleaseInput{Tag: "v1.2.0", Title: "1.2.0", Generate: true, Draft: true, Target: "main"})
	want := []string{"release", "create", "v1.2.0", "--title", "1.2.0", "--generate-notes", "--draft", "--target", "main"}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q %v", got, err)
	}
	got, _ = releaseArgs(GhReleaseInput{Tag: "v1"})
	if !reflect.DeepEqual(got, []string{"release", "create", "v1", "--notes", ""}) {
		t.Fatalf("no notes: %q", got)
	}
	if _, err := releaseArgs(GhReleaseInput{Tag: "--draft"}); err == nil {
		t.Fatal("a tag that looks like a flag must be refused")
	}
}

// A real repo, with the computer's git: status, diff, save, stage, commit, tags. Once
// as on macOS and Windows, once through sh scripts as in WSL.
func TestGitRepo(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	t.Run("native", func(t *testing.T) { testGitRepo(t, false) })
	t.Run("sh", func(t *testing.T) { testGitRepo(t, true) })
}

func testGitRepo(t *testing.T, viaSh bool) {
	dir := t.TempDir()
	e := &environment{Profile: Profile{ID: "t", Kind: "posix"}, viaSh: viaSh}
	e.once.Do(func() {})
	e.home = dir
	ctx := context.Background()
	git := func(args ...string) {
		t.Helper()
		if _, err := e.git(ctx, dir, args...); err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
	}
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	st, err := e.gitStatus(ctx, dir)
	if err != nil || st.Repo {
		t.Fatalf("not a repo yet: %+v %v", st, err)
	}
	git("init", "-q", "-b", "main")
	git("config", "user.email", "t@example.com")
	git("config", "user.name", "T")
	git("config", "commit.gpgsign", "false")
	write("a.txt", "one\r\ntwo\r\n")
	write("b.txt", "b\n")

	where := "~" // the home of a native environment is e.home; sh has its own
	if viaSh {
		where = dir
	}
	st, err = e.gitStatus(ctx, where)
	if err != nil || !st.Repo || st.HasCommits || len(st.Files) != 2 || st.Files[0].Kind != "untracked" {
		t.Fatalf("new repo: %+v %v", st, err)
	}
	if err := e.gitStage(ctx, st.Root, []string{"a.txt"}); err != nil {
		t.Fatal(err)
	}
	if err := e.gitUnstage(ctx, st.Root, []string{"a.txt"}); err != nil { // no commit yet
		t.Fatal(err)
	}
	if _, err := e.gitCommit(ctx, st.Root, "first", true, false); err != nil {
		t.Fatal(err)
	}

	// an edit in the diff keeps the file's Windows line ends
	d, err := e.gitDiff(ctx, st.Root, GitFile{Path: "a.txt", X: ".", Y: "M", Kind: "changed"}, false)
	if err != nil || !d.Editable || !d.CRLF || d.Original != d.Modified {
		t.Fatalf("diff: %+v %v", d, err)
	}
	if err := e.saveWork(ctx, st.Root, "a.txt", "one\nTWO\n", d.CRLF); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "a.txt")); string(data) != "one\r\nTWO\r\n" {
		t.Fatalf("saved %q", data)
	}
	if err := e.saveWork(ctx, st.Root, "../out.txt", "x", false); err == nil {
		t.Fatal("a file outside the repo must be refused")
	}

	st, _ = e.gitStatus(ctx, dir)
	if len(st.Files) != 1 || st.Files[0].Y != "M" || st.Branch != "main" || !st.HasCommits {
		t.Fatalf("after edit: %+v", st)
	}
	if err := e.gitStage(ctx, st.Root, nil); err != nil {
		t.Fatal(err)
	}
	d, _ = e.gitDiff(ctx, st.Root, GitFile{Path: "a.txt", X: "M", Y: ".", Kind: "changed"}, true)
	if d.Editable || !strings.Contains(d.Original, "two") || !strings.Contains(d.Modified, "TWO") {
		t.Fatalf("staged diff: %+v", d)
	}
	if err := e.gitUnstage(ctx, st.Root, []string{"a.txt"}); err != nil {
		t.Fatal(err)
	}
	write("c.txt", "new\n")
	if err := e.gitDiscard(ctx, st.Root, []string{"a.txt"}, []string{"c.txt"}); err != nil {
		t.Fatal(err)
	}
	if st, _ = e.gitStatus(ctx, dir); len(st.Files) != 0 {
		t.Fatalf("after discard: %+v", st.Files)
	}

	if err := e.gitTag(ctx, st.Root, GitTagInput{Name: "v1.0.0", Message: "one"}); err != nil {
		t.Fatal(err)
	}
	if err := e.gitTag(ctx, st.Root, GitTagInput{Name: "light"}); err != nil {
		t.Fatal(err)
	}
	tags, err := e.gitTags(ctx, st.Root)
	if err != nil || len(tags) != 2 {
		t.Fatalf("tags: %+v %v", tags, err)
	}
	if err := e.gitDeleteTag(ctx, st.Root, "light", false); err != nil {
		t.Fatal(err)
	}
	if err := e.gitSwitch(ctx, st.Root, "feature", true); err != nil {
		t.Fatal(err)
	}
	br, _ := e.gitBranches(ctx, st.Root)
	if len(br) != 2 {
		t.Fatalf("branches: %+v", br)
	}
	log, _ := e.gitLog(ctx, st.Root, 10)
	if len(log) != 1 || log[0].Subject != "first" {
		t.Fatalf("log: %+v", log)
	}
	if err := e.gitSync(ctx, st.Root, "push"); err == nil || !strings.Contains(err.Error(), "no remote") {
		t.Fatalf("push without a remote: %v", err)
	}

	// someone else pushes: the app's own fetch sees it, and pull brings it
	remote, other := t.TempDir(), t.TempDir()
	git("init", "-q", "--bare", "-b", "main", remote)
	git("switch", "-q", "main")
	git("remote", "add", "origin", remote)
	if err := e.gitSync(ctx, st.Root, "push"); err != nil {
		t.Fatal(err)
	}
	git("clone", "-q", remote, other)
	git("-C", other, "-c", "user.name=O", "-c", "user.email=o@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "theirs")
	git("-C", other, "push", "-q")
	if st, _ = e.gitStatus(ctx, dir); st.Behind != 0 {
		t.Fatalf("behind before a fetch: %+v", st)
	}
	if err := e.gitSync(ctx, st.Root, "autoFetch"); err != nil {
		t.Fatal(err)
	}
	if st, _ = e.gitStatus(ctx, dir); st.Behind != 1 {
		t.Fatalf("behind after a fetch: %+v", st)
	}
	if err := e.gitSync(ctx, st.Root, "pull"); err != nil {
		t.Fatal(err)
	}
	if st, _ = e.gitStatus(ctx, dir); st.Behind != 0 {
		t.Fatalf("behind after a pull: %+v", st)
	}
}

func TestParseFiles(t *testing.T) {
	got := parseFiles("b.go\x00a/x.txt\x00b.go\x00")
	want := []string{"a/x.txt", "b.go"}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("parseFiles = %q, want %q", got, want)
	}
}

func TestParseGrep(t *testing.T) {
	got := parseGrep("a.go\x0012\x00\tfunc main() {\nbad line\nb/c.txt\x003\x00hello\n")
	if len(got) != 2 || got[0] != (GitMatch{"a.go", 12, "func main() {"}) || got[1] != (GitMatch{"b/c.txt", 3, "hello"}) {
		t.Fatalf("parseGrep = %+v", got)
	}
}
