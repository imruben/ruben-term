package main

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestParseContainers(t *testing.T) {
	row := func(f ...string) string { return strings.Join(f, "\t") }
	list := parseContainers(strings.Join([]string{
		row("ad0afe12f2d0", "dev-postgres", "postgres:16", "running", "Up 2 hours (healthy)", "0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp, 9000/tcp, 0.0.0.0:53->53/udp",
			"2026-10-28 13:23:47 +0100 CET", "projects", "postgres", "/home/me/projects", "/home/me/projects/docker-compose.yml,/home/me/projects/docker-compose.override.yml", ""),
		row("c88b3d8b0df1", "web,app/web", "nginx", "exited", "Exited (2) 5 days ago", "", "2026-10-28 13:23:47 +0100 CET", "", "", "", "", ""),
		row("c88b3d8b0df2", "api", "api", "running", "Up 3 seconds (health: starting)", "", "", "", "", "", "", ""),
		"",
	}, "\r\n"))
	if len(list) != 3 {
		t.Fatalf("got %d containers", len(list))
	}
	db := list[0]
	if db.Health != "healthy" || !reflect.DeepEqual(db.Ports, []int{5432}) || db.Project != "projects" || db.Service != "postgres" || len(db.Files) != 2 || len(db.EnvFile) != 0 {
		t.Errorf("%+v", db)
	}
	if web := list[1]; web.Name != "web" || web.Exit != 2 || web.Health != "" || len(web.Ports) != 0 {
		t.Errorf("%+v", web)
	}
	if list[2].Health != "starting" {
		t.Errorf("%+v", list[2])
	}
}

func TestParseUse(t *testing.T) {
	use := parseUse("ad0afe12f2d0\t0.34%\t46MiB / 15.62GiB\nc88b3d8b0df1\t--\t-- / --\n")
	if want := map[string]ContainerUse{"ad0afe12f2d0": {CPU: 0.34, Mem: 46 << 20}}; !reflect.DeepEqual(use, want) {
		t.Errorf("got %v", use)
	}
}

func TestDockerProblem(t *testing.T) {
	for msg, want := range map[string]string{
		"docker: not installed": "missing",
		"failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running": "off",
		"error during connect: this error may indicate that the docker daemon is not running":                                           "off",
		"The command 'docker' could not be found in this WSL 2 distro.":                                                                 "off",
		"permission denied while trying to connect to the docker API at unix:///var/run/docker.sock":                                    "",
		"unknown flag": "",
	} {
		if got := dockerProblem(errors.New(msg)); got != want {
			t.Errorf("%s: got %q, want %q", msg, got, want)
		}
	}
}

func TestComposeCommand(t *testing.T) {
	sh := &environment{Profile: Profile{ID: "shell", Kind: "posix"}}
	ps := &environment{Profile: Profile{ID: "powershell", Kind: "windows"}}
	cmd := &environment{Profile: Profile{ID: "cmd", Kind: "windows"}}
	for _, c := range []struct {
		e    *environment
		in   ComposeInput
		want string
	}{
		{sh, ComposeInput{Op: "up", Dir: "/p"}, "docker compose up -d"},
		{sh, ComposeInput{Op: "stop", Dir: "/p", Project: "web", Files: []string{"/p/docker-compose.yml", "/p/docker-compose.override.yml"}}, "docker compose -p web stop"},
		{sh, ComposeInput{Op: "build", Dir: "/p", Project: "web", Files: []string{"/p/docker/it's dev.yml"}, EnvFile: []string{"/p/.env.dev"}},
			`docker compose -p web -f 'docker/it'\''s dev.yml' --env-file .env.dev up -d --build`},
		{sh, ComposeInput{Op: "up", Dir: "/p", Files: []string{"/p2/compose.yaml"}}, "docker compose -f /p2/compose.yaml up -d"},
		{ps, ComposeInput{Op: "down", Dir: `C:\p`, Project: "web", Files: []string{`C:\p\my file.yml`}}, "docker compose -p web -f 'my file.yml' down"},
		{cmd, ComposeInput{Op: "up", Dir: `C:\p`, Files: []string{`C:\p\my file.yml`}}, `docker compose -f "my file.yml" up -d`},
	} {
		if got, err := c.e.composeCommand(c.in); err != nil || got != c.want {
			t.Errorf("got %q, %v\nwant %q", got, err, c.want)
		}
	}
	for _, in := range []ComposeInput{{Op: "rm"}, {Op: "up", Project: "a; ls"}, {Op: "up", Files: []string{"a\nb"}}} {
		if got, err := sh.composeCommand(in); err == nil {
			t.Errorf("%+v: got %q, want an error", in, got)
		}
	}
	if got, err := cmd.composeCommand(ComposeInput{Op: "up", Files: []string{"a&b.yml"}}); err == nil {
		t.Errorf("cmd: got %q, want an error", got)
	}
}

func TestComposeFile(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	dir := t.TempDir()
	for _, viaSh := range []bool{false, true} {
		e := &environment{Profile: Profile{ID: "shell", Kind: "posix"}, viaSh: viaSh}
		os.Remove(filepath.Join(dir, "compose.yml"))
		if got, err := e.composeFile(t.Context(), dir); err != nil || got != "" {
			t.Errorf("empty folder: %q, %v", got, err)
		}
		os.WriteFile(filepath.Join(dir, "compose.yml"), nil, 0o644)
		if got, err := e.composeFile(t.Context(), dir); err != nil || got != "compose.yml" {
			t.Errorf("got %q, %v", got, err)
		}
	}
}

func TestContainerIDs(t *testing.T) {
	e := &environment{Profile: Profile{ID: "shell", Kind: "posix"}, viaSh: true}
	if err := e.containerAction(t.Context(), "--all; ls", "stop"); err == nil {
		t.Error("a bad id was used")
	}
	if err := e.containerAction(t.Context(), "ad0afe12f2d0", "kill"); err == nil {
		t.Error("an unknown action was run")
	}
	if _, err := e.containerLog(t.Context(), "$(ls)", 10); err == nil {
		t.Error("a bad id was used")
	}
}
