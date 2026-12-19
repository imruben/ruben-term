package main

import (
	"reflect"
	"testing"
)

func TestParseClaudeUsage(t *testing.T) {
	data := `{"five_hour":{"utilization":12.5,"resets_at":"2026-12-19T18:00:00+00:00"},
		"seven_day":{"utilization":40,"resets_at":"2026-12-24T09:00:00+00:00"},"seven_day_opus":null}`
	u, err := parseClaudeUsage([]byte(data))
	if err != nil {
		t.Fatal(err)
	}
	want := ClaudeUsage{
		FiveHour: &ClaudeLimit{Used: 12.5, ResetsAt: "2026-12-19T18:00:00+00:00"},
		SevenDay: &ClaudeLimit{Used: 40, ResetsAt: "2026-12-24T09:00:00+00:00"},
	}
	if !reflect.DeepEqual(u, want) {
		t.Fatalf("got %+v, want %+v", u, want)
	}
	if _, err := parseClaudeUsage([]byte(`{}`)); err == nil {
		t.Fatal("no limits should be an error")
	}
}

func TestClaudeCreds(t *testing.T) {
	tok, plan, err := claudeCreds([]byte(`{"claudeAiOauth":{"accessToken":"abc","expiresAt":99999999999999,"subscriptionType":"max"}}`))
	if err != nil || tok != "abc" || plan != "max" {
		t.Fatalf("got %q %q %v", tok, plan, err)
	}
	if _, _, err := claudeCreds([]byte(`{"claudeAiOauth":{"accessToken":"abc","expiresAt":1000}}`)); err == nil {
		t.Fatal("an expired login should be an error")
	}
	if _, _, err := claudeCreds([]byte(`{}`)); err == nil {
		t.Fatal("no login should be an error")
	}
}
