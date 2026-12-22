package main

import (
	"context"
	"encoding/base64"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseMakefile(t *testing.T) {
	got := parseMakefile(strings.Join([]string{
		"PORT ?= 3000", "URL := http://localhost:$(PORT)", "X ::= a:b", "export A = b:c",
		".PHONY: help dev build \\", "  test",
		"help:", "\t@echo \"make build    build it all\"", "\t@echo \"make tag V=1.2.3   tag it\"",
		"dev: node_modules ## Start the server (PORT=3000)", "\tnpm run dev -- --host a:b",
		"dev: PORT = 4000",
		"build: node_modules # not help", "\tnpm run build",
		"node_modules: package.json", "\tnpm i",
		"dist/app.js: src", "%.o: %.c", "$(OUT): x",
		"test lint:: build", "tag:", "forgotten:",
		"define TEXT", "not: a rule", "endef",
		"ifeq ($(OS),a:b)", "endif", "",
	}, "\r\n"))
	want := []MakeTarget{
		{Name: "help"}, {Name: "dev", Help: "Start the server (PORT=3000)"}, {Name: "build", Help: "build it all"},
		{Name: "test"}, {Name: "lint"}, {Name: "tag", Help: "tag it"}, {Name: "forgotten"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("\n got %+v\nwant %+v", got, want)
	}
}

func TestMakeTargets(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	write := func(dir, name, text string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, viaSh := range []bool{false, true} {
		e := &environment{Profile: Profile{ID: "t", Kind: "posix"}, viaSh: viaSh}
		check := func(dir string, want ...MakeTarget) {
			t.Helper()
			got, err := e.makeTargets(context.Background(), dir)
			if err != nil || len(got) != len(want) || (len(want) > 0 && !reflect.DeepEqual(got, want)) {
				t.Errorf("sh %v:\n got %+v %v\nwant %+v", viaSh, got, err, want)
			}
		}
		dir := t.TempDir()
		check(dir)
		write(dir, customMakefile, "mine:\n\ttrue\n")
		check(dir, MakeTarget{Name: "mine", File: customMakefile})
		write(dir, "Makefile", "dev:\n\ttrue") // no newline at the end
		check(dir, MakeTarget{Name: "dev"}, MakeTarget{Name: "mine", File: customMakefile})
		write(dir, "Makefile", "-include Makefile.custom\ndev:\n\ttrue\n")
		check(dir, MakeTarget{Name: "dev"}, MakeTarget{Name: "mine"})
	}
}

func TestMakeCommand(t *testing.T) {
	if got, err := makeCommand(MakeTarget{Name: "db-migrate", File: customMakefile}); err != nil || got != "make -f Makefile.custom db-migrate" {
		t.Errorf("%q %v", got, err)
	}
	for _, bad := range []MakeTarget{{Name: "a; rm x"}, {Name: "-f"}, {Name: ""}, {Name: "a", File: "/etc/x"}} {
		if _, err := makeCommand(bad); err == nil {
			t.Errorf("%+v: want an error", bad)
		}
	}
}

// A target runs in a real shell and terminal: its exit code comes back, and Ctrl+C
// ends it.
func TestMakeOnce(t *testing.T) {
	if _, err := exec.LookPath("make"); err != nil {
		t.Skip("no make")
	}
	for _, sh := range []string{"zsh", "bash"} {
		shell, err := exec.LookPath(sh)
		if err != nil {
			continue
		}
		t.Run(sh, func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			t.Setenv("SHELL", shell)
			t.Setenv("RUBEN_TERM_SHELL", shell)
			if sh == "zsh" { // a completion folder anyone can write to: zsh must not stop to ask
				unsafe := t.TempDir()
				if err := os.Chmod(unsafe, 0o777); err != nil {
					t.Fatal(err)
				}
				fpath, err := exec.Command(shell, "-fc", "print -r -- $FPATH").Output()
				if err != nil {
					t.Fatal(err)
				}
				t.Setenv("FPATH", unsafe+":"+strings.TrimSpace(string(fpath)))
			}
			dir := t.TempDir()
			mk := "ok:\n\t@echo fine\nbad:\n\t@exit 3\nserve:\n\t@echo ready; sleep 60\n"
			if err := os.WriteFile(filepath.Join(dir, "Makefile"), []byte(mk), 0o644); err != nil {
				t.Fatal(err)
			}
			var mu sync.Mutex
			var out strings.Builder
			ended := make(chan int, 1)
			m := newSessions(func(event string, args ...any) {
				if event == "pty:exit" {
					ended <- args[1].(int)
					return
				}
				b, _ := base64.StdEncoding.DecodeString(args[1].(string))
				mu.Lock()
				out.Write(b)
				mu.Unlock()
			})
			defer m.closeAll()
			shown := func() string { mu.Lock(); defer mu.Unlock(); return out.String() }
			e := &environment{Profile: Profile{ID: "t", Kind: "posix"}}
			start := func(target string) string {
				spec, err := e.spawn(dir, "make "+target, "", true, false)
				if err != nil {
					t.Fatal(err)
				}
				id, err := m.start(spec, 80, 24)
				if err != nil {
					t.Fatal(err)
				}
				return id
			}
			wait := func(what string) int {
				select {
				case code := <-ended:
					return code
				case <-time.After(15 * time.Second):
					t.Fatalf("%s did not end: %q", what, shown())
					return 0
				}
			}
			start("ok")
			if code := wait("ok"); code != 0 || !strings.Contains(shown(), "fine") {
				t.Errorf("ok: code %d, %q", code, shown())
			}
			start("bad")
			if code := wait("bad"); code != 2 { // make's own code for a failed recipe
				t.Errorf("bad: code %d", code)
			}
			id := start("serve")
			for i := 0; i < 100 && !strings.Contains(shown(), "ready"); i++ {
				time.Sleep(100 * time.Millisecond)
			}
			if err := m.write(id, []byte{3}); err != nil {
				t.Fatal(err)
			}
			if code := wait("serve after Ctrl+C"); code == 0 {
				t.Error("serve: want an error code")
			}
		})
	}
}
