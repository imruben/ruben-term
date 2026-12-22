package main

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"strings"
)

// The environment variables of a service of Dokploy. They hold passwords: they are read
// only when you open them, and never written on this computer.

// DkEnv has the variables as the text Dokploy keeps, one KEY=value per line. Build args
// and secrets are only of applications.
type DkEnv struct {
	Env          string `json:"env"`
	BuildArgs    string `json:"buildArgs"`
	BuildSecrets string `json:"buildSecrets"`
}

// dkEnvRecord keeps null apart from empty, to send back what did not change as it was.
type dkEnvRecord struct {
	Env           *string `json:"env"`
	BuildArgs     *string `json:"buildArgs"`
	BuildSecrets  *string `json:"buildSecrets"`
	CreateEnvFile *bool   `json:"createEnvFile"`
}

func strOf(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func (d dokploy) envRecord(ctx context.Context, kind, id string) (dkEnvRecord, string, error) {
	var r dkEnvRecord
	field, err := dkField(kind)
	if err == nil {
		err = d.call(ctx, kind+".one", url.Values{field: {id}}, nil, &r)
	}
	return r, field, err
}

func (d dokploy) env(ctx context.Context, kind, id string) (DkEnv, error) {
	r, _, err := d.envRecord(ctx, kind, id)
	return DkEnv{Env: strOf(r.Env), BuildArgs: strOf(r.BuildArgs), BuildSecrets: strOf(r.BuildSecrets)}, err
}

// saveEnv replaces one part (env, buildArgs or buildSecrets), but only when it still is
// what you saw: Dokploy writes the whole text, over what someone else changed.
func (d dokploy) saveEnv(ctx context.Context, kind, id, part, seen, text string) error {
	r, field, err := d.envRecord(ctx, kind, id)
	if err != nil {
		return err
	}
	target := map[string]**string{"env": &r.Env, "buildArgs": &r.BuildArgs, "buildSecrets": &r.BuildSecrets}[part]
	if target == nil || (kind != "application" && part != "env") {
		return errors.New("unknown variables: " + part)
	}
	if strOf(*target) != seen {
		return errors.New("the variables changed in Dokploy while you were editing. Open them again to see the new ones")
	}
	*target = &text
	body := map[string]any{field: id, "env": r.Env}
	if kind == "application" {
		body["buildArgs"], body["buildSecrets"] = r.BuildArgs, r.BuildSecrets
		body["createEnvFile"] = r.CreateEnvFile == nil || *r.CreateEnvFile
	}
	return d.call(ctx, kind+".saveEnvironment", nil, body, nil)
}

var envLine = regexp.MustCompile(`^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*)$`)

// envNames lists the names of a .env file, without their values.
func envNames(text string) []string {
	names, seen := []string{}, map[string]bool{}
	open := "" // the quote of a value that goes on in the next lines
	for _, line := range strings.Split(text, "\n") {
		if open != "" {
			if strings.Contains(line, open) {
				open = ""
			}
			continue
		}
		m := envLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		if !seen[m[1]] {
			seen[m[1]] = true
			names = append(names, m[1])
		}
		if v := m[2]; v != "" && strings.Contains("\"'`", v[:1]) && !strings.Contains(v[1:], v[:1]) {
			open = v[:1]
		}
	}
	return names
}

// EnvFile is a .env file of a repo: only its names leave the Go side.
type EnvFile struct {
	File  string   `json:"file"`
	Names []string `json:"names"`
}

// ── the window's calls ──

func (a *App) dkVariables(write bool) error {
	a.mu.Lock()
	set := a.cfg.Deploys
	a.mu.Unlock()
	if !set.Variables {
		return errors.New("variables are off in Settings → Servers")
	}
	if write && !set.Actions {
		return errors.New("changing things is off in Settings → Servers")
	}
	return nil
}

func (a *App) DokployEnv(kind, id string) (DkEnv, error) {
	if err := a.dkVariables(false); err != nil {
		return DkEnv{}, err
	}
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return DkEnv{}, err
	}
	defer cancel()
	return d.env(ctx, kind, id)
}

func (a *App) DokploySaveEnv(kind, id, part, seen, text string) error {
	if err := a.dkVariables(true); err != nil {
		return err
	}
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return err
	}
	defer cancel()
	return d.saveEnv(ctx, kind, id, part, seen, text)
}

// EnvFiles lists the names in the .env files at the top of a repo, to compare.
func (a *App) EnvFiles(profileID, root string) ([]EnvFile, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return nil, err
	}
	defer cancel()
	files := []EnvFile{}
	for _, name := range []string{".env.example", ".env"} {
		if text, ok := e.readWork(ctx, root, name); ok {
			files = append(files, EnvFile{File: name, Names: envNames(text)})
		}
	}
	return files, nil
}
