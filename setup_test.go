package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"
)

// Only a new install gets the welcome guide.
func TestSetupDone(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses $HOME")
	}
	t.Setenv("HOME", t.TempDir())
	if cfg, err := loadConfig(); err != nil || cfg.SetupDone {
		t.Errorf("new install: done %v, %v", cfg.SetupDone, err)
	}
	if cfg, err := loadConfig(); err != nil || cfg.SetupDone {
		t.Errorf("closed before the end: done %v, %v", cfg.SetupDone, err)
	}
	for _, c := range []struct {
		name, data string
		fails      bool
	}{
		{"older version", `{"theme": "light"}`, false},
		{"finished", `{"setupDone": true}`, false},
		{"broken file", `{"theme": `, true},
	} {
		if err := os.WriteFile(configPath(), []byte(c.data), 0o644); err != nil {
			t.Fatal(err)
		}
		if cfg, err := loadConfig(); !cfg.SetupDone || (err != nil) != c.fails {
			t.Errorf("%s: done %v, %v", c.name, cfg.SetupDone, err)
		}
	}
}

func TestFoldersWithRepos(t *testing.T) {
	got := foldersWithRepos([]Project{
		{Path: "/home/me/dev/a", Git: true}, {Path: "/home/me/dev/b", Git: true}, {Path: "/home/me/dev/notes"},
		{Path: "/home/me/src/c", Git: true}, {Path: "/home/me/Dev/a", Git: true}, {Path: "/home/me/empty/x"},
	}, "/home/me", false)
	if want := []SetupFolder{{"~/dev", 2}, {"~/src", 1}}; !slices.Equal(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
	got = foldersWithRepos([]Project{{Path: `C:\Users\me\source\repos\app`, Git: true}}, `C:\Users\me`, true)
	if want := []SetupFolder{{"~/source/repos", 1}}; !slices.Equal(got, want) {
		t.Errorf("windows: got %+v, want %+v", got, want)
	}
}

func TestInstalledAI(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("posix only")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", "/usr/bin:/bin")
	bin := filepath.Join(home, ".nvm", "versions", "node", "v22.0.0", "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "gemini"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	e := &environment{Profile: Profile{ID: "shell", Kind: "posix"}}
	got, err := e.installedAI(ctx)
	if err != nil || !slices.Contains(got, "gemini") {
		t.Errorf("got %q, %v", got, err)
	}
}
