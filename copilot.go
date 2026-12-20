package main

import (
	"context"
	"encoding/json"
	"time"
)

// CopilotUsage is how much of this month's GitHub Copilot premium requests is left,
// the numbers of github.com/settings/copilot/features. It comes from gh, logged in
// with gh auth login.
type CopilotUsage struct {
	Plan             string  `json:"plan"`
	Entitlement      float64 `json:"entitlement"`
	Remaining        float64 `json:"remaining"`
	PercentRemaining float64 `json:"percentRemaining"`
	Unlimited        bool    `json:"unlimited"`
	OveragePermitted bool    `json:"overagePermitted"`
	OverageCount     float64 `json:"overageCount"`
	ResetDate        string  `json:"resetDate"`
}

// parseCopilotUsage reads the answer of /copilot_internal/user (not a documented
// API: the one the Copilot editor plugins use).
func parseCopilotUsage(data []byte) (CopilotUsage, error) {
	var r struct {
		Plan      string `json:"copilot_plan"`
		ResetDate string `json:"quota_reset_date"`
		Quotas    struct {
			Premium *struct {
				Entitlement      float64 `json:"entitlement"`
				Remaining        float64 `json:"quota_remaining"`
				PercentRemaining float64 `json:"percent_remaining"`
				Unlimited        bool    `json:"unlimited"`
				OveragePermitted bool    `json:"overage_permitted"`
				OverageCount     float64 `json:"overage_count"`
			} `json:"premium_interactions"`
		} `json:"quota_snapshots"`
	}
	if err := json.Unmarshal(data, &r); err != nil {
		return CopilotUsage{}, err
	}
	u := CopilotUsage{Plan: r.Plan, ResetDate: r.ResetDate}
	if p := r.Quotas.Premium; p != nil {
		u.Entitlement, u.Remaining, u.PercentRemaining = p.Entitlement, p.Remaining, p.PercentRemaining
		u.Unlimited, u.OveragePermitted, u.OverageCount = p.Unlimited, p.OveragePermitted, p.OverageCount
	} else {
		u.Unlimited = true
	}
	return u, nil
}

// CopilotUsage asks GitHub, with the gh of the profile's machine (inside WSL for a
// WSL profile), how much of Copilot is left.
func (a *App) CopilotUsage(profileID string) (CopilotUsage, error) {
	e, err := a.env(profileID)
	if err != nil {
		return CopilotUsage{}, err
	}
	// Before the time limit starts: a stopped WSL has to boot first.
	if err := e.prepare(); err != nil {
		return CopilotUsage{}, err
	}
	ctx, cancel := context.WithTimeout(a.ctx, 20*time.Second)
	defer cancel()
	out, err := e.tool(ctx, "~", "gh", "api", "/copilot_internal/user")
	if err != nil {
		return CopilotUsage{}, err
	}
	return parseCopilotUsage([]byte(out))
}
