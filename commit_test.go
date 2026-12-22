package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestLooksSecret(t *testing.T) {
	for _, f := range []string{".env", "app/.env.local", "certs/server.pem", "id_rsa", "x/credentials.json"} {
		if !looksSecret(f) {
			t.Errorf("%s should look secret", f)
		}
	}
	for _, f := range []string{".env.example", "env.go", "id_rsa.pub", "keys.md", "package.json"} {
		if looksSecret(f) {
			t.Errorf("%s should not look secret", f)
		}
	}
}

func TestCleanMessage(t *testing.T) {
	for in, want := range map[string]string{
		" Fix it\n":                     "Fix it",
		"```\nFix it\n\nBody\n```":      "Fix it\n\nBody",
		"\"Fix it\"":                    "Fix it",
		"`run` works again":             "`run` works again",
		"```text\r\nFix `a`\r\n```\r\n": "Fix `a`",
	} {
		if got := cleanMessage(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}

func TestCountLines(t *testing.T) {
	files := []GitFile{{Path: "a.go"}, {Path: "new.go", Orig: "old.go"}, {Path: "pic.png"}}
	countLines(files, "3\t1\ta.go\x002\t0\t\x00old.go\x00new.go\x00-\t-\tpic.png\x00")
	want := []GitFile{{Path: "a.go", Add: 3, Del: 1}, {Path: "new.go", Orig: "old.go", Add: 2}, {Path: "pic.png"}}
	if !reflect.DeepEqual(files, want) {
		t.Fatalf("got %+v", files)
	}
}

func TestClaudeCommit(t *testing.T) {
	for _, viaSh := range []bool{false, true} {
		dir := t.TempDir()
		e := &environment{Profile: Profile{ID: "t", Kind: "posix"}, viaSh: viaSh}
		e.once.Do(func() {})
		e.home = dir
		ctx := context.Background()
		write := func(name, text string) {
			t.Helper()
			if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		status := func() GitStatus {
			t.Helper()
			st, err := e.gitStatus(ctx, dir)
			if err != nil {
				t.Fatal(err)
			}
			return st
		}
		for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"config", "user.email", "t@example.com"},
			{"config", "user.name", "T"}, {"config", "commit.gpgsign", "false"}} {
			if _, err := e.git(ctx, dir, args...); err != nil {
				t.Fatal(err)
			}
		}
		prompt := ""
		say := func(_ context.Context, p string) (string, error) { prompt = p; return "\"Add a\"", nil }

		// the first commit, and back
		write("a.txt", "hello\n")
		res, err := e.claudeCommit(ctx, dir, true, false, say)
		if err != nil || res.Message != "Add a" || !res.All || len(res.Commit) != 40 || !strings.Contains(prompt, "+hello") {
			t.Fatalf("commit: %+v %v\n%s", res, err, prompt)
		}
		if err := e.undoCommit(ctx, dir, res.Commit, !res.All); err != nil {
			t.Fatal(err)
		}
		if st := status(); st.HasCommits || len(st.Files) != 1 || st.Files[0].Kind != "untracked" {
			t.Fatalf("undone: %+v", st)
		}
		if _, err = e.claudeCommit(ctx, dir, true, false, say); err != nil {
			t.Fatal(err)
		}

		// a file with secrets stops it, and its text is never in the prompt
		write("a.txt", "bye\n")
		write(".env", "TOKEN=abc123\n")
		prompt = ""
		res, err = e.claudeCommit(ctx, dir, true, false, say)
		if err != nil || !reflect.DeepEqual(res.Secrets, []string{".env"}) || prompt != "" {
			t.Fatalf("secrets: %+v %v", res, err)
		}
		for _, f := range status().Files {
			if f.X != "." && f.X != "?" {
				t.Fatalf("still staged: %+v", f)
			}
		}
		res, err = e.claudeCommit(ctx, dir, false, true, say)
		if err != nil || res.Commit != "" || strings.Contains(prompt, "abc123") || !strings.Contains(prompt, "+bye") {
			t.Fatalf("message only: %+v %v\n%s", res, err, prompt)
		}

		// only what is staged goes in; an error leaves things as they were
		if err := e.gitUnstage(ctx, dir, []string{".env"}); err != nil {
			t.Fatal(err)
		}
		res, err = e.claudeCommit(ctx, dir, true, false, say)
		if err != nil || res.All {
			t.Fatalf("staged: %+v %v", res, err)
		}
		if st := status(); len(st.Files) != 1 || st.Files[0].Path != ".env" {
			t.Fatalf("after staged: %+v", st.Files)
		}
		if err := e.undoCommit(ctx, dir, strings.Repeat("0", 40), false); err == nil {
			t.Fatal("another commit must not be undone")
		}
		os.Remove(filepath.Join(dir, ".env"))
		write("b.txt", "b\n")
		if _, err = e.claudeCommit(ctx, dir, true, false, func(context.Context, string) (string, error) { return "", errors.New("no") }); err == nil {
			t.Fatal("want the error")
		}
		if st := status(); len(st.Files) != 1 || st.Files[0].Kind != "untracked" {
			t.Fatalf("after an error: %+v", st.Files)
		}
	}
}
