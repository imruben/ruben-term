package main

import "testing"

func TestParseCopilotUsage(t *testing.T) {
	data := `{"copilot_plan":"business","quota_reset_date":"2027-01-01","quota_snapshots":{"premium_interactions":{
		"overage_count":0,"overage_permitted":true,"percent_remaining":84.3,"quota_id":"premium_interactions",
		"quota_remaining":12645.8,"unlimited":false,"entitlement":15000,"remaining":12645}}}`
	u, err := parseCopilotUsage([]byte(data))
	if err != nil {
		t.Fatal(err)
	}
	want := CopilotUsage{Plan: "business", Entitlement: 15000, Remaining: 12645.8, PercentRemaining: 84.3,
		OveragePermitted: true, ResetDate: "2027-01-01"}
	if u != want {
		t.Fatalf("got %+v, want %+v", u, want)
	}

	u, err = parseCopilotUsage([]byte(`{"quota_snapshots":{}}`))
	if err != nil || !u.Unlimited {
		t.Fatalf("no premium quota: got %+v, %v", u, err)
	}
}
