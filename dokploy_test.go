package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"testing"
)

func TestRepoSlug(t *testing.T) {
	for in, want := range map[string]string{
		"https://github.com/Me/App.git\n":     "me/app",
		"git@github.com:me/app.git":           "me/app",
		"ssh://git@gitlab.com:22/a/b/c.git":   "a/b/c",
		"https://user:tok@github.com/me/app/": "me/app",
		"/home/me/repos/app":                  "",
		"":                                    "",
	} {
		if got := repoSlug(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}

func TestDkBase(t *testing.T) {
	for in, want := range map[string]string{
		"dokploy.example.com":                       "https://dokploy.example.com",
		" https://dokploy.example.com/dashboard/x ": "https://dokploy.example.com",
		"http://10.0.0.1:3000/api":                  "http://10.0.0.1:3000",
		"file:///etc/passwd":                        "",
		"":                                          "",
	} {
		if got := dkBase(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}

const dkApp = `{"applicationId":"a1","name":"web","applicationStatus":"done","env":"SECRET=1","buildArgs":"A=1","buildSecrets":null,"createEnvFile":true,"sourceType":"github",
"owner":"Me","repository":"Web","branch":"main","autoDeploy":true,"triggerType":"push","watchPaths":null,"environmentId":"e1",
"environment":{"name":"production","project":{"projectId":"p1","name":"Site"}},
"domains":[{"host":"web.example.com","https":true,"path":"/"},{"host":"off.example.com","enabled":false}],
"deployments":[
{"deploymentId":"d1","title":"Old","description":"","status":"error","createdAt":"2026-01-01T00:00:00.000Z","errorMessage":null},
{"deploymentId":"d2","title":"New thing\n\nwhy","description":"Commit: 10692eab8e27fe30bbdb24fe23bfb7a9eb8c6e68","status":"done","createdAt":"2026-01-02T00:00:00.000Z","rollbackId":"r2"},
{"deploymentId":"d3","title":"Preview","status":"done","createdAt":"2026-01-03T00:00:00.000Z","isPreviewDeployment":true}]}`

func fakeDokploy(t *testing.T, posted *[]string) dokploy {
	mux := http.NewServeMux()
	send := func(path, body string) {
		mux.HandleFunc("/api/"+path, func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("x-api-key") != "k" {
				w.WriteHeader(401)
				return
			}
			if r.Method == "POST" {
				b, _ := io.ReadAll(r.Body)
				*posted = append(*posted, path+" "+string(b))
			}
			_, _ = io.WriteString(w, body)
		})
	}
	send("project.all", `[{"environments":[{"applications":[{"applicationId":"a1"}],"compose":[{"composeId":"c1"}],"postgres":[{"postgresId":"pg1"}],"redis":null}]}]`)
	send("application.one", dkApp)
	send("compose.one", `{"composeId":"c1","name":"game","appName":"game-c1","env":null,"composeStatus":"idle","sourceType":"raw","deployments":[]}`)
	send("postgres.one", `{"postgresId":"pg1","name":"db","appName":"site-db-x1","applicationStatus":"done","databasePassword":"SECRET","dockerImage":"postgres:18","externalPort":null,"backups":[{"enabled":true},{"enabled":false}]}`)
	send("docker.getContainers", `[{"containerId":"aa11","name":"game-c1-server-1","image":"mc","state":"running","status":"Up 2 days"},{"containerId":"bb22","name":"game-c10-server-1","state":"exited","status":"Exited"}]`)
	send("swarm.getContainerStats", `[{"ID":"aa11","Name":"game-c1-server-1","CPUPerc":"12.50%","MemUsage":"1.5GiB / 7.57GiB","MemPerc":"19.8%"}]`)
	send("settings.getDockerDiskUsage", `[{"type":"Images","size":"14.17GB","sizeBytes":15214921646.08,"reclaimable":"694MB (4%)"}]`)
	send("compose.readLogs", `"hello\n"`)
	send("postgres.stop", `true`)
	send("application.saveEnvironment", `true`)
	send("compose.saveEnvironment", `true`)
	send("deployment.readLogs", `"\u001b[32mok\u001b[0m\r\ndone\n"`)
	send("application.stop", `true`)
	send("application.killBuild", `true`)
	send("compose.deploy", `true`)
	send("rollback.rollback", `true`)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return dokploy{base: srv.URL, key: "k"}
}

func TestDokployServices(t *testing.T) {
	var posted []string
	d := fakeDokploy(t, &posted)
	list, err := d.services(context.Background())
	if err != nil || len(list) != 3 {
		t.Fatalf("%v %+v", err, list)
	}
	s := list[0]
	if s.Kind != "application" || s.Repo != "me/web" || !s.Auto || s.Filtered || s.Project != "Site" {
		t.Errorf("service: %+v", s)
	}
	if len(s.URLs) != 1 || s.URLs[0] != "https://web.example.com" {
		t.Errorf("urls: %v", s.URLs)
	}
	if want := d.base + "/dashboard/project/p1/environment/e1/services/application/a1"; s.Page != want {
		t.Errorf("page: %s", s.Page)
	}
	if len(s.Deploys) != 2 || s.Deploys[0].ID != "d2" || !strings.HasPrefix(s.Deploys[0].Sha, "10692ea") ||
		s.Deploys[0].Title != "New thing" || s.Deploys[0].Rollback != "r2" || s.Deploys[1].Sha != "" {
		t.Errorf("deploys: %+v", s.Deploys)
	}
	if data, _ := json.Marshal(list); strings.Contains(string(data), "SECRET") {
		t.Error("the environment variables reached the window")
	}
	if c := list[1]; c.Kind != "compose" || c.ID != "c1" || c.Status != "idle" || c.Repo != "" {
		t.Errorf("compose: %+v", c)
	}
	if p := list[2]; p.Kind != "postgres" || p.ID != "pg1" || p.Image != "postgres:18" || p.Port != 0 || p.Backups != 1 {
		t.Errorf("postgres: %+v", p)
	}
	if log, err := d.log(context.Background(), "compose", "c1", 10); err != nil || strings.TrimSpace(log) != "hello" {
		t.Errorf("compose log: %q %v", log, err)
	}
	if log, err := d.log(context.Background(), "deploy", "d2", 10); err != nil || log != "ok\ndone\n" {
		t.Errorf("log: %q %v", log, err)
	}
	d.key = "bad"
	if _, err := d.services(context.Background()); err == nil || !strings.Contains(err.Error(), "API key") {
		t.Errorf("bad key: %v", err)
	}
}

func TestDokployActions(t *testing.T) {
	var posted []string
	d := fakeDokploy(t, &posted)
	ctx := context.Background()
	for _, c := range [][3]string{{"application", "a1", "stop"}, {"application", "a1", "cancel"}, {"compose", "c1", "deploy"}, {"application", "r2", "rollback"}, {"postgres", "pg1", "stop"}} {
		if err := d.action(ctx, c[0], c[1], c[2]); err != nil {
			t.Errorf("%v: %v", c, err)
		}
	}
	want := `application.stop {"applicationId":"a1"}|application.killBuild {"applicationId":"a1"}|` +
		`compose.deploy {"composeId":"c1","title":"Deployed from ruben-term"}|rollback.rollback {"rollbackId":"r2"}|postgres.stop {"postgresId":"pg1"}`
	if got := strings.Join(posted, "|"); got != want {
		t.Errorf("posted:\n%s\nwant:\n%s", got, want)
	}
	if d.action(ctx, "application", "a1", "delete") == nil || d.action(ctx, "project", "a1", "stop") == nil || d.action(ctx, "postgres", "pg1", "cancel") == nil {
		t.Error("an unknown action went through")
	}
}

// The key must not follow a redirect to another address.
func TestDokployRedirect(t *testing.T) {
	leaked := false
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { leaked = true }))
	defer other.Close()
	srv := httptest.NewServer(http.RedirectHandler(other.URL+"/api/project.all", 302))
	defer srv.Close()
	_, err := dokploy{base: srv.URL, key: "k"}.services(context.Background())
	if err == nil || !strings.Contains(err.Error(), other.URL) || leaked {
		t.Errorf("err %v, leaked %v", err, leaked)
	}
}

func TestDokployOff(t *testing.T) {
	a := NewApp()
	a.cfg = defaultConfig()
	if a.cfg.Deploys.Enabled {
		t.Error("deploys must be off by default")
	}
	if _, err := a.DokployServices(); err == nil {
		t.Error("answered while off")
	}
	a.cfg.Deploys.Enabled, a.cfg.Deploys.Actions = true, false
	if err := a.DokployAction("application", "a1", "stop"); err == nil {
		t.Error("an action went through while they are off")
	}
}

func TestDokployKey(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("AppData", home)
	if err := saveDkKey(" abc \n"); err != nil || dkKey() != "abc" {
		t.Fatalf("%v %q", err, dkKey())
	}
	if st, _ := os.Stat(dkKeyPath()); runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Errorf("mode %v", st.Mode())
	}
	if saveDkKey("a b") == nil {
		t.Error("a key with spaces was saved")
	}
	if err := saveDkKey(""); err != nil || dkKey() != "" {
		t.Errorf("still there: %v %q", err, dkKey())
	}
}

func TestWriteTemp(t *testing.T) {
	text := strings.Repeat("línea 'x' $HOME\n", 40)
	for _, viaSh := range []bool{false, true} {
		if viaSh && runtime.GOOS == "windows" {
			continue
		}
		e := &environment{Profile: Profile{Kind: "posix"}, viaSh: viaSh}
		p, err := e.writeTemp(context.Background(), "deploy.log", text)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := os.ReadFile(p); err != nil || string(got) != text {
			t.Errorf("viaSh %v: %v %q", viaSh, err, got)
		}
		_ = os.RemoveAll(strings.TrimSuffix(p, "deploy.log"))
	}
}

func TestDokployServer(t *testing.T) {
	var posted []string
	d := fakeDokploy(t, &posted)
	got, err := d.server(context.Background())
	if err != nil || len(got.Containers) != 2 || len(got.Disk) != 1 {
		t.Fatalf("%v %+v", err, got)
	}
	c := got.Containers[0]
	if !c.Measured || c.CPU != 12.5 || c.Mem != 1.5*(1<<30) || !c.of("game-c1") || got.Containers[1].of("game-c1") || got.Containers[1].Measured {
		t.Errorf("containers: %+v", got.Containers)
	}
}

func TestDokployEnv(t *testing.T) {
	var posted []string
	d := fakeDokploy(t, &posted)
	ctx := context.Background()
	v, err := d.env(ctx, "application", "a1")
	if err != nil || v.Env != "SECRET=1" || v.BuildArgs != "A=1" || v.BuildSecrets != "" {
		t.Fatalf("%v %+v", err, v)
	}
	// only env changes: the rest goes back as it was, null included
	if err := d.saveEnv(ctx, "application", "a1", "env", "SECRET=1", "SECRET=2\nB=\"x y\""); err != nil {
		t.Fatal(err)
	}
	if err := d.saveEnv(ctx, "compose", "c1", "env", "", "X=1"); err != nil {
		t.Fatal(err)
	}
	want := `application.saveEnvironment {"applicationId":"a1","buildArgs":"A=1","buildSecrets":null,"createEnvFile":true,"env":"SECRET=2\nB=\"x y\""}|` +
		`compose.saveEnvironment {"composeId":"c1","env":"X=1"}`
	if got := strings.Join(posted, "|"); got != want {
		t.Errorf("posted:\n%s\nwant:\n%s", got, want)
	}
	posted = nil
	if err := d.saveEnv(ctx, "application", "a1", "env", "OLD=1", "X=1"); err == nil || len(posted) > 0 {
		t.Errorf("wrote over a change made somewhere else: %v %v", err, posted)
	}
	if d.saveEnv(ctx, "compose", "c1", "buildArgs", "", "X=1") == nil || d.saveEnv(ctx, "application", "a1", "name", "", "X") == nil {
		t.Error("an unknown part went through")
	}
}

func TestEnvNames(t *testing.T) {
	got := strings.Join(envNames("# c\nA=1\nexport B = 2\nK=\"one\nC=not a name\nend\"\n#D=1\nA=3\nE=\n"), ",")
	if got != "A,B,K,E" {
		t.Error(got)
	}
}

func TestParseHealth(t *testing.T) {
	h, err := parseHealth("Welcome!\n@rt\n3433159.38 1\n0.12 0.11 0.08 2/600 1\n4\ncpu 100 0 100 800 0 0 0 0\ncpu 150 0 150 900 0 0 0 0\nMemTotal: 8000 kB\nMemAvailable: 6000 kB\n/dev/sda1 1000 460 540 46% /\nUbuntu 24.04.4 LTS\nreboot\n")
	if err != nil || h.CPU != 50 || h.Cores != 4 || h.MemTotal != 8000<<10 || h.MemUsed != 2000<<10 || h.DiskTotal != 1000<<10 ||
		h.DiskUsed != 460<<10 || h.OS != "Ubuntu 24.04.4 LTS" || !h.Reboot || int(h.Uptime) != 3433159 || h.Load != 0.12 {
		t.Errorf("%v %+v", err, h)
	}
	if _, err := parseHealth("nothing"); err == nil {
		t.Error("no error")
	}
}

func TestDokployVariablesOff(t *testing.T) {
	a := NewApp()
	a.cfg = defaultConfig()
	a.cfg.Deploys.Enabled = true
	if _, err := a.DokployEnv("application", "a1"); err == nil || !strings.Contains(err.Error(), "off") {
		t.Errorf("read while off: %v", err)
	}
	a.cfg.Deploys.Variables, a.cfg.Deploys.Actions = true, false
	if err := a.DokploySaveEnv("application", "a1", "env", "", "X=1"); err == nil || !strings.Contains(err.Error(), "off") {
		t.Errorf("saved while changes are off: %v", err)
	}
}
