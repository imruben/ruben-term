package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Dokploy, for the Deploy step of the project bar and the Server window: what is on the
// server, its deploys and their logs (the variables and the server itself: dokploy_env.go
// and dokploy_server.go). The app talks to the Dokploy API itself; the key stays here
// and is never sent to the window.

// DkService is an application, a compose or a database of Dokploy.
type DkService struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"` // application | compose | one of dkDatabases
	Name    string `json:"name"`
	App     string `json:"app"`     // its name in Docker: the containers' start with it
	Image   string `json:"image"`   // of a database
	Build   string `json:"build"`   // dockerfile, nixpacks… of an application
	Port    int    `json:"port"`    // of a database, open to the internet; 0: closed
	Backups int    `json:"backups"` // planned ones, of a database
	Created string `json:"created"`
	Remote  bool   `json:"remote"` // on another server that Dokploy manages
	Project string `json:"project"`
	Env     string `json:"env"`
	Status  string `json:"status"` // idle | running | done | error
	Repo    string `json:"repo"`   // owner/name in lower case; empty: not from a repo
	Branch  string `json:"branch"`
	// Auto: a push to Branch deploys it (with Filtered, only when some files changed).
	Auto     bool       `json:"auto"`
	Filtered bool       `json:"filtered"`
	URLs     []string   `json:"urls"`
	Page     string     `json:"page"`    // in the Dokploy dashboard
	Deploys  []DkDeploy `json:"deploys"` // newest first
}

type DkDeploy struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Sha        string `json:"sha"`    // empty for a deploy made by hand
	Status     string `json:"status"` // running | done | error | cancelled
	CreatedAt  string `json:"createdAt"`
	StartedAt  string `json:"startedAt"`
	FinishedAt string `json:"finishedAt"`
	Error      string `json:"error"`
	Rollback   string `json:"rollback"` // id to go back to it; empty when it cannot
}

const maxDkDeploys = 15

// The kinds of database, as the API calls them.
var dkDatabases = []string{"postgres", "mysql", "mariadb", "mongo", "redis", "libsql"}

// dkBase cleans the address people paste: only the scheme and the host stay.
func dkBase(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func dkKeyPath() string { return filepath.Join(configDir(), "dokploy-key") }

func dkKey() string {
	data, _ := os.ReadFile(dkKeyPath())
	return strings.TrimSpace(string(data))
}

// saveDkKey keeps the key out of config.json, in a file only you can read. Empty: forgets it.
func saveDkKey(key string) error {
	key = strings.TrimSpace(key)
	if key == "" {
		if err := os.Remove(dkKeyPath()); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if strings.ContainsAny(key, "\r\n\t ") {
		return errors.New("the API key cannot have spaces")
	}
	if err := os.MkdirAll(configDir(), 0o755); err != nil {
		return err
	}
	tmp := dkKeyPath() + ".tmp"
	_ = os.Remove(tmp) // an old one could have other permissions
	if err := os.WriteFile(tmp, []byte(key+"\n"), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, dkKeyPath())
}

type dokploy struct{ base, key string }

// Redirects are not followed: the key would go to the other address too.
var dkClient = &http.Client{
	Timeout:       25 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// call asks for a procedure of the API: a GET with params, or a POST when body is given.
func (d dokploy) call(ctx context.Context, name string, params url.Values, body, out any) error {
	method, addr := "GET", d.base+"/api/"+name
	var in io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		method, in = "POST", bytes.NewReader(data)
	} else if len(params) > 0 {
		addr += "?" + params.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, addr, in)
	if err != nil {
		return err
	}
	req.Header.Set("x-api-key", d.key)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := dkClient.Do(req)
	if err != nil {
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			return errors.New("Dokploy did not answer in time")
		}
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("could not reach Dokploy: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if err != nil {
		return fmt.Errorf("could not reach Dokploy: %w", err)
	}
	switch {
	case res.StatusCode >= 300 && res.StatusCode < 400:
		if to := dkBase(res.Header.Get("Location")); to != "" && to != d.base {
			return fmt.Errorf("this address sends to %s: use that one in Settings → Servers", to)
		}
		return errors.New("Dokploy sent the app to another page: check the address in Settings → Servers")
	case res.StatusCode == http.StatusUnauthorized:
		return errors.New("Dokploy did not accept the API key")
	case res.StatusCode >= 400:
		var e struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(data, &e) == nil && e.Message != "" {
			return errors.New("Dokploy: " + e.Message)
		}
		return errors.New("Dokploy answered " + res.Status)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return errors.New("the answer is not from Dokploy: check the address in Settings → Servers")
	}
	return nil
}

// dkRecord is what the app reads of application.one and compose.one. The rest (such as
// the environment variables) is dropped here.
type dkRecord struct {
	ServerID     string `json:"serverId"`
	Name         string `json:"name"`
	AppName      string `json:"appName"`
	BuildType    string `json:"buildType"`
	DockerImage  string `json:"dockerImage"`
	ExternalPort int    `json:"externalPort"`
	CreatedAt    string `json:"createdAt"`
	Backups      []struct {
		Enabled *bool `json:"enabled"`
	} `json:"backups"`
	ApplicationStatus string `json:"applicationStatus"`
	ComposeStatus     string `json:"composeStatus"`

	SourceType          string   `json:"sourceType"`
	Owner               string   `json:"owner"`
	Repository          string   `json:"repository"`
	Branch              string   `json:"branch"`
	GitlabPathNamespace string   `json:"gitlabPathNamespace"`
	GitlabBranch        string   `json:"gitlabBranch"`
	GiteaOwner          string   `json:"giteaOwner"`
	GiteaRepository     string   `json:"giteaRepository"`
	GiteaBranch         string   `json:"giteaBranch"`
	BitbucketOwner      string   `json:"bitbucketOwner"`
	BitbucketRepository string   `json:"bitbucketRepository"`
	BitbucketSlug       string   `json:"bitbucketRepositorySlug"`
	BitbucketBranch     string   `json:"bitbucketBranch"`
	CustomGitURL        string   `json:"customGitUrl"`
	CustomGitBranch     string   `json:"customGitBranch"`
	AutoDeploy          bool     `json:"autoDeploy"`
	TriggerType         string   `json:"triggerType"`
	WatchPaths          []string `json:"watchPaths"`
	EnvironmentID       string   `json:"environmentId"`
	Environment         struct {
		Name    string `json:"name"`
		Project struct {
			ProjectID string `json:"projectId"`
			Name      string `json:"name"`
		} `json:"project"`
	} `json:"environment"`
	Domains []struct {
		Host    string `json:"host"`
		Path    string `json:"path"`
		HTTPS   bool   `json:"https"`
		Enabled *bool  `json:"enabled"`
	} `json:"domains"`
	Deployments []struct {
		DeploymentID string `json:"deploymentId"`
		Title        string `json:"title"`
		Description  string `json:"description"`
		Status       string `json:"status"`
		CreatedAt    string `json:"createdAt"`
		StartedAt    string `json:"startedAt"`
		FinishedAt   string `json:"finishedAt"`
		ErrorMessage string `json:"errorMessage"`
		RollbackID   string `json:"rollbackId"`
		Preview      bool   `json:"isPreviewDeployment"`
	} `json:"deployments"`
}

var dkCommit = regexp.MustCompile(`(?i)\b(?:commit|hash):\s*([0-9a-f]{7,40})\b`)

func (r dkRecord) service(base, kind, id string) DkService {
	s := DkService{
		ID: id, Kind: kind, Name: r.Name, App: r.AppName, Created: r.CreatedAt, Status: r.ApplicationStatus,
		Project: r.Environment.Project.Name, Env: r.Environment.Name,
		Remote: r.ServerID != "", URLs: []string{}, Deploys: []DkDeploy{},
	}
	switch kind {
	case "application":
		s.Build = r.BuildType
	case "compose":
		s.Status = r.ComposeStatus
	default:
		s.Image, s.Port = r.DockerImage, r.ExternalPort
		for _, b := range r.Backups {
			if b.Enabled == nil || *b.Enabled {
				s.Backups++
			}
		}
	}
	if kind == "application" || kind == "compose" {
		s.Auto = r.AutoDeploy && (r.TriggerType == "" || r.TriggerType == "push")
		s.Filtered = len(r.WatchPaths) > 0
	}
	join := func(owner, name string) string {
		if owner == "" || name == "" {
			return ""
		}
		return strings.ToLower(owner + "/" + strings.TrimSuffix(name, ".git"))
	}
	switch r.SourceType {
	case "github":
		s.Repo, s.Branch = join(r.Owner, r.Repository), r.Branch
	case "gitlab":
		s.Repo, s.Branch = strings.ToLower(r.GitlabPathNamespace), r.GitlabBranch
	case "gitea":
		s.Repo, s.Branch = join(r.GiteaOwner, r.GiteaRepository), r.GiteaBranch
	case "bitbucket":
		name := r.BitbucketSlug
		if name == "" {
			name = r.BitbucketRepository
		}
		s.Repo, s.Branch = join(r.BitbucketOwner, name), r.BitbucketBranch
	case "git":
		s.Repo, s.Branch = repoSlug(r.CustomGitURL), r.CustomGitBranch
	}
	if p := r.Environment.Project.ProjectID; p != "" && r.EnvironmentID != "" {
		s.Page = base + "/dashboard/project/" + url.PathEscape(p) + "/environment/" + url.PathEscape(r.EnvironmentID) +
			"/services/" + s.Kind + "/" + url.PathEscape(s.ID)
	}
	for _, d := range r.Domains {
		if d.Host == "" || (d.Enabled != nil && !*d.Enabled) {
			continue
		}
		scheme := "http://"
		if d.HTTPS {
			scheme = "https://"
		}
		s.URLs = append(s.URLs, scheme+d.Host+strings.TrimSuffix(d.Path, "/"))
	}
	for _, d := range r.Deployments {
		if d.Preview {
			continue
		}
		dep := DkDeploy{
			ID: d.DeploymentID, Title: firstLine(d.Title), Status: d.Status, CreatedAt: d.CreatedAt,
			StartedAt: d.StartedAt, FinishedAt: d.FinishedAt, Error: d.ErrorMessage, Rollback: d.RollbackID,
		}
		if m := dkCommit.FindStringSubmatch(d.Description); m != nil {
			dep.Sha = strings.ToLower(m[1])
		}
		s.Deploys = append(s.Deploys, dep)
	}
	sort.SliceStable(s.Deploys, func(i, j int) bool { return s.Deploys[i].CreatedAt > s.Deploys[j].CreatedAt })
	if len(s.Deploys) > maxDkDeploys {
		s.Deploys = s.Deploys[:maxDkDeploys]
	}
	return s
}

// repoSlug is owner/name (lower case) of a git address: https, ssh:// or git@host:….
func repoSlug(remote string) string {
	s := strings.TrimSpace(remote)
	if i := strings.Index(s, "://"); i >= 0 {
		_, path, ok := strings.Cut(s[i+3:], "/")
		if !ok {
			return ""
		}
		s = path
	} else if _, path, ok := strings.Cut(s, ":"); ok && !strings.HasPrefix(s, "/") {
		s = path
	} else {
		return "" // a folder
	}
	s = strings.ToLower(strings.TrimSuffix(strings.Trim(s, "/"), ".git"))
	if !strings.Contains(s, "/") {
		return ""
	}
	return s
}

// one asks for a service with its deploys.
func (d dokploy) one(ctx context.Context, kind, id string) (DkService, error) {
	field, err := dkField(kind)
	if err != nil {
		return DkService{}, err
	}
	var r dkRecord
	if err := d.call(ctx, kind+".one", url.Values{field: {id}}, nil, &r); err != nil {
		return DkService{}, err
	}
	if r.Name == "" && r.AppName == "" {
		return DkService{}, errors.New("the answer is not from Dokploy: check the address in Settings → Servers")
	}
	return r.service(d.base, kind, id), nil
}

// dkField is the name of the id of a kind of service.
func dkField(kind string) (string, error) {
	if kind == "application" || kind == "compose" || slices.Contains(dkDatabases, kind) {
		return kind + "Id", nil
	}
	return "", errors.New("unknown kind of service: " + kind)
}

// services lists every application, compose and database. A service that cannot be read is left
// out; the error is returned only when none can.
func (d dokploy) services(ctx context.Context) ([]DkService, error) {
	var projects []struct {
		Environments []map[string]json.RawMessage `json:"environments"`
	}
	if err := d.call(ctx, "project.all", nil, nil, &projects); err != nil {
		return nil, err
	}
	type ref struct{ kind, id string }
	refs := []ref{}
	for _, p := range projects {
		for _, e := range p.Environments {
			for _, kind := range append([]string{"application", "compose"}, dkDatabases...) {
				key := kind
				if kind == "application" {
					key = "applications"
				}
				var items []map[string]any
				_ = json.Unmarshal(e[key], &items) // an old Dokploy does not have every kind
				for _, it := range items {
					if id, _ := it[kind+"Id"].(string); id != "" {
						refs = append(refs, ref{kind, id})
					}
				}
			}
		}
	}
	got := make([]DkService, len(refs))
	errs := make([]error, len(refs))
	slots := make(chan struct{}, 5)
	var wg sync.WaitGroup
	for i, r := range refs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			got[i], errs[i] = d.one(ctx, r.kind, r.id)
		}()
	}
	wg.Wait()
	list := []DkService{}
	var bad error
	for i, s := range got {
		if errs[i] == nil {
			list = append(list, s)
		} else {
			bad = errs[i]
		}
	}
	if len(list) == 0 && bad != nil {
		return nil, bad
	}
	return list, nil
}

// The colors and the like that build tools print, and the \r of progress bars.
var ansiCodes = regexp.MustCompile("\x1b\\[[0-9;?]*[ -/]*[@-~]|\x1b\\][^\x07\x1b]*(?:\x07|\x1b\\\\)")

func cleanLog(s string) string {
	s = ansiCodes.ReplaceAllString(strings.ReplaceAll(s, "\r\n", "\n"), "")
	return strings.ReplaceAll(s, "\r", "\n")
}

// log is the build log of a deploy, or with the kind of a service what it prints.
func (d dokploy) log(ctx context.Context, kind, id string, lines int) (string, error) {
	tail := strconv.Itoa(lines)
	if kind == "compose" {
		return d.composeLog(ctx, id, tail)
	}
	name, field := "deployment.readLogs", "deploymentId"
	if kind != "deploy" {
		f, err := dkField(kind)
		if err != nil {
			return "", err
		}
		name, field = kind+".readLogs", f
	}
	var out string
	err := d.call(ctx, name, url.Values{field: {id}, "tail": {tail}}, nil, &out)
	return cleanLog(out), err
}

// composeLog is what each container of a compose prints, one after the other.
func (d dokploy) composeLog(ctx context.Context, id, tail string) (string, error) {
	s, err := d.one(ctx, "compose", id)
	if err != nil {
		return "", err
	}
	all, err := d.containers(ctx)
	if err != nil {
		return "", err
	}
	mine := []DkContainer{}
	for _, c := range all {
		if c.of(s.App) {
			mine = append(mine, c)
		}
	}
	if len(mine) == 0 {
		return "", errors.New("nothing is running, so there is no log")
	}
	var sb strings.Builder
	for _, c := range mine {
		var out string
		if err := d.call(ctx, "compose.readLogs", url.Values{"composeId": {id}, "containerId": {c.ID}, "tail": {tail}}, nil, &out); err != nil {
			out = err.Error()
		}
		if len(mine) > 1 {
			sb.WriteString("── " + c.Name + " ──\n")
		}
		sb.WriteString(strings.TrimRight(cleanLog(out), "\n") + "\n\n")
	}
	return sb.String(), nil
}

// action is deploy, start, stop or cancel (id is the service), or rollback (id is the
// rollback of a deploy).
func (d dokploy) action(ctx context.Context, kind, id, op string) error {
	if op == "rollback" {
		return d.call(ctx, "rollback.rollback", nil, map[string]string{"rollbackId": id}, nil)
	}
	field, err := dkField(kind)
	if err != nil {
		return err
	}
	database := slices.Contains(dkDatabases, kind)
	name, ok := map[string]string{"deploy": "deploy", "start": "start", "stop": "stop", "cancel": "killBuild"}[op]
	if !ok || (database && op == "cancel") {
		return errors.New("unknown action: " + op)
	}
	body := map[string]string{field: id}
	if op == "deploy" && !database {
		body["title"] = "Deployed from ruben-term"
	}
	return d.call(ctx, kind+"."+name, nil, body, nil)
}

// writeTemp puts text in a new file of the environment's temporary folder, that only
// you can read, and returns its path there.
func (e *environment) writeTemp(ctx context.Context, name, text string) (string, error) {
	if e.scripted() {
		enc := base64.StdEncoding.EncodeToString([]byte(text))
		var sb strings.Builder
		sb.WriteString("set -e\numask 077\nd=$(mktemp -d)\nbase64 -d > \"$d\"/" + shArg(name) + " <<'RUBEN_TERM_EOF'\n")
		for len(enc) > 76 {
			sb.WriteString(enc[:76] + "\n")
			enc = enc[76:]
		}
		sb.WriteString(enc + "\nRUBEN_TERM_EOF\nprintf '%s' \"$d\"/" + shArg(name) + "\n")
		return e.run(ctx, sb.String())
	}
	dir, err := os.MkdirTemp("", "ruben-term-")
	if err != nil {
		return "", err
	}
	full := filepath.Join(dir, name)
	return full, os.WriteFile(full, []byte(text), 0o600)
}

// ── the window's calls ──

func (a *App) dokploy() (dokploy, context.Context, context.CancelFunc, error) {
	a.mu.Lock()
	set := a.cfg.Deploys
	a.mu.Unlock()
	d := dokploy{base: set.URL, key: dkKey()}
	switch {
	case !set.Enabled:
		return d, nil, nil, errors.New("the server is off: turn it on in Settings → Servers")
	case d.base == "":
		return d, nil, nil, errors.New("the address of Dokploy is missing in Settings → Servers")
	case d.key == "":
		return d, nil, nil, errors.New("the API key of Dokploy is missing in Settings → Servers")
	}
	ctx, cancel := a.dkCtx()
	return d, ctx, cancel, nil
}

func (a *App) dkCtx() (context.Context, context.CancelFunc) {
	base := a.ctx
	if base == nil {
		base = context.Background()
	}
	return context.WithTimeout(base, time.Minute)
}

func (a *App) DokployServices() ([]DkService, error) {
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return nil, err
	}
	defer cancel()
	return d.services(ctx)
}

func (a *App) DokployService(kind, id string) (DkService, error) {
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return DkService{}, err
	}
	defer cancel()
	return d.one(ctx, kind, id)
}

func (a *App) DokployLog(kind, id string) (string, error) {
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return "", err
	}
	defer cancel()
	return d.log(ctx, kind, id, 1000)
}

func (a *App) DokployAction(kind, id, op string) error {
	a.mu.Lock()
	allowed := a.cfg.Deploys.Actions
	a.mu.Unlock()
	if !allowed {
		return errors.New("changing deploys is off in Settings → Servers")
	}
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return err
	}
	defer cancel()
	return d.action(ctx, kind, id, op)
}

// DokployLogFile saves the build log of a deploy where the shell of the profile can
// read it, for Claude, and returns its path.
func (a *App) DokployLogFile(profileID, deployID string) (string, error) {
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return "", err
	}
	defer cancel()
	e, err := a.env(profileID)
	if err != nil {
		return "", err
	}
	text, err := d.log(ctx, "deploy", deployID, 5000)
	if err != nil {
		return "", err
	}
	return e.writeTemp(ctx, "deploy.log", text)
}

// DokployTest tries an address and a key before they are saved (an empty key: the
// saved one) and returns what is there.
func (a *App) DokployTest(address, key string) ([]DkService, error) {
	d := dokploy{base: dkBase(address), key: strings.TrimSpace(key)}
	if d.base == "" {
		return nil, errors.New("write the address of Dokploy, like https://dokploy.example.com")
	}
	if d.key == "" {
		d.key = dkKey()
	}
	if d.key == "" {
		return nil, errors.New("write the API key")
	}
	ctx, cancel := a.dkCtx()
	defer cancel()
	return d.services(ctx)
}

func (a *App) DokployHasKey() bool             { return dkKey() != "" }
func (a *App) DokploySaveKey(key string) error { return saveDkKey(key) }

// RepoSlug is owner/name of the repo's remote, to find what is deployed from it.
func (a *App) RepoSlug(profileID, root string) (string, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return "", err
	}
	defer cancel()
	name, err := e.remote(ctx, root)
	if err != nil {
		return "", nil // no remote
	}
	out, err := e.git(ctx, root, "remote", "get-url", name)
	return repoSlug(out), err
}
