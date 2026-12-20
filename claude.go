package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// ClaudeLimit is one of Claude's usage limits: how much of it is used, 0–100, and
// when it starts over (RFC 3339, empty when unknown).
type ClaudeLimit struct {
	Used     float64 `json:"used"`
	ResetsAt string  `json:"resetsAt"`
}

// ClaudeUsage is how much of a Claude Pro/Max subscription's limits is used, the
// numbers of Claude Code's /usage. Limits the account does not have are nil.
type ClaudeUsage struct {
	Plan           string       `json:"plan"`
	FiveHour       *ClaudeLimit `json:"fiveHour"`
	SevenDay       *ClaudeLimit `json:"sevenDay"`
	SevenDayOpus   *ClaudeLimit `json:"sevenDayOpus"`
	SevenDaySonnet *ClaudeLimit `json:"sevenDaySonnet"`
}

// claudeCreds reads Claude Code's login (~/.claude/.credentials.json).
func claudeCreds(data []byte) (token, plan string, err error) {
	var c struct {
		OAuth *struct {
			AccessToken      string `json:"accessToken"`
			ExpiresAt        int64  `json:"expiresAt"`
			SubscriptionType string `json:"subscriptionType"`
		} `json:"claudeAiOauth"`
	}
	if json.Unmarshal(data, &c) != nil || c.OAuth == nil || c.OAuth.AccessToken == "" {
		return "", "", errors.New("not logged in to Claude Code with a Claude subscription")
	}
	if c.OAuth.ExpiresAt > 0 && time.UnixMilli(c.OAuth.ExpiresAt).Before(time.Now()) {
		return "", "", errors.New("the Claude Code login has expired: run claude once to renew it")
	}
	return c.OAuth.AccessToken, c.OAuth.SubscriptionType, nil
}

// parseClaudeUsage reads the answer of /api/oauth/usage (not a documented API: the
// one Claude Code's /usage uses).
func parseClaudeUsage(data []byte) (ClaudeUsage, error) {
	type limit struct {
		Utilization *float64 `json:"utilization"`
		ResetsAt    *string  `json:"resets_at"`
	}
	var r struct {
		FiveHour       *limit `json:"five_hour"`
		SevenDay       *limit `json:"seven_day"`
		SevenDayOpus   *limit `json:"seven_day_opus"`
		SevenDaySonnet *limit `json:"seven_day_sonnet"`
	}
	if err := json.Unmarshal(data, &r); err != nil {
		return ClaudeUsage{}, err
	}
	conv := func(l *limit) *ClaudeLimit {
		if l == nil || l.Utilization == nil {
			return nil
		}
		out := &ClaudeLimit{Used: *l.Utilization}
		if l.ResetsAt != nil {
			out.ResetsAt = *l.ResetsAt
		}
		return out
	}
	u := ClaudeUsage{FiveHour: conv(r.FiveHour), SevenDay: conv(r.SevenDay), SevenDayOpus: conv(r.SevenDayOpus), SevenDaySonnet: conv(r.SevenDaySonnet)}
	if u.FiveHour == nil && u.SevenDay == nil {
		return u, errors.New("no usage limits in Claude's answer")
	}
	return u, nil
}

// readClaudeCreds finds Claude Code's login on the profile's machine: the file
// inside WSL for a WSL profile, the Keychain on macOS, the file otherwise.
func (e *environment) readClaudeCreds(ctx context.Context) ([]byte, error) {
	if err := e.prepare(); err != nil {
		return nil, err
	}
	if e.scripted() {
		out, err := e.run(ctx, `cat "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.credentials.json" 2>/dev/null || exit 3`)
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if err != nil {
			return nil, errors.New("Claude Code is not logged in here")
		}
		return []byte(out), nil
	}
	dir := os.Getenv("CLAUDE_CONFIG_DIR")
	if dir == "" {
		dir = filepath.Join(e.home, ".claude")
	}
	if data, err := os.ReadFile(filepath.Join(dir, ".credentials.json")); err == nil {
		return data, nil
	}
	if runtime.GOOS == "darwin" {
		cmd := exec.CommandContext(ctx, "security", "find-generic-password", "-s", "Claude Code-credentials", "-w")
		if out, err := cmd.Output(); err == nil {
			return []byte(strings.TrimSpace(string(out))), nil
		}
	}
	return nil, errors.New("Claude Code is not logged in here")
}

// ClaudeUsage asks Anthropic, with Claude Code's login on the profile's machine, how
// much of the Claude subscription's limits is used.
func (a *App) ClaudeUsage(profileID string) (ClaudeUsage, error) {
	e, err := a.env(profileID)
	if err != nil {
		return ClaudeUsage{}, err
	}
	// Before the time limit starts: a stopped WSL has to boot first.
	if err := e.prepare(); err != nil {
		return ClaudeUsage{}, err
	}
	ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
	defer cancel()
	data, err := e.readClaudeCreds(ctx)
	if err != nil {
		return ClaudeUsage{}, err
	}
	token, plan, err := claudeCreds(data)
	if err != nil {
		return ClaudeUsage{}, err
	}
	req, err := http.NewRequestWithContext(ctx, "GET", "https://api.anthropic.com/api/oauth/usage", nil)
	if err != nil {
		return ClaudeUsage{}, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("anthropic-beta", "oauth-2025-04-20")
	req.Header.Set("Accept", "application/json")
	// Without Claude Code's User-Agent the endpoint answers 429 for most of an hour.
	req.Header.Set("User-Agent", "claude-code/2.1.353")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return ClaudeUsage{}, err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return ClaudeUsage{}, errors.New("Claude refused the login: run claude once to renew it")
	}
	if res.StatusCode == http.StatusTooManyRequests {
		return ClaudeUsage{}, errors.New("Claude is limiting requests right now: try again in a few minutes")
	}
	if res.StatusCode != http.StatusOK {
		return ClaudeUsage{}, fmt.Errorf("Claude answered %s", res.Status)
	}
	u, err := parseClaudeUsage(body)
	u.Plan = plan
	return u, err
}
