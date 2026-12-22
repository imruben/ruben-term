package main

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

// GitHub, for the Git panel: workflow runs and releases, through the gh command
// (`gh auth login` once). gh runs where git does: in WSL for a WSL tab.

// GhInfo says whether gh can be used for the repo, and if not, why.
type GhInfo struct {
	Ready bool   `json:"ready"`
	Repo  string `json:"repo"` // owner/name
	URL   string `json:"url"`
	// Branch is the default branch.
	Branch string `json:"branch"`
	// Problem: "missing" (gh not installed), "auth" (not logged in), "repo" (not on GitHub).
	Problem string `json:"problem"`
	Error   string `json:"error"`
}

func ghProblem(err error) string {
	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "not installed") || strings.Contains(msg, "not found"):
		return "missing"
	case strings.Contains(msg, "gh auth login") || strings.Contains(msg, "authentication") || strings.Contains(msg, "not logged"):
		return "auth"
	default:
		return "repo"
	}
}

func (e *environment) ghInfo(ctx context.Context, root string) GhInfo {
	out, err := e.tool(ctx, root, "gh", "repo", "view", "--json", "nameWithOwner,url,defaultBranchRef")
	if err != nil {
		return GhInfo{Problem: ghProblem(err), Error: err.Error()}
	}
	var r struct {
		NameWithOwner string `json:"nameWithOwner"`
		URL           string `json:"url"`
		Default       struct {
			Name string `json:"name"`
		} `json:"defaultBranchRef"`
	}
	if err := json.Unmarshal([]byte(out), &r); err != nil {
		return GhInfo{Problem: "repo", Error: err.Error()}
	}
	return GhInfo{Ready: true, Repo: r.NameWithOwner, URL: r.URL, Branch: r.Default.Name}
}

// GhRun is a workflow run (gh run list --json).
type GhRun struct {
	ID         int64  `json:"databaseId"`
	Number     int    `json:"number"`
	Title      string `json:"displayTitle"`
	Workflow   string `json:"workflowName"`
	Status     string `json:"status"`     // queued, in_progress, completed…
	Conclusion string `json:"conclusion"` // success, failure, cancelled… when completed
	Branch     string `json:"headBranch"`
	Sha        string `json:"headSha"`
	Event      string `json:"event"`
	CreatedAt  string `json:"createdAt"`
	URL        string `json:"url"`
}

const ghRunFields = "databaseId,number,displayTitle,workflowName,status,conclusion,headBranch,headSha,event,createdAt,url"

func (e *environment) ghRuns(ctx context.Context, root, branch string) ([]GhRun, error) {
	args := []string{"run", "list", "-L", "20", "--json", ghRunFields}
	if branch != "" {
		args = append(args, "-b", branch)
	}
	out, err := e.tool(ctx, root, "gh", args...)
	if err != nil {
		return nil, err
	}
	runs := []GhRun{}
	return runs, json.Unmarshal([]byte(out), &runs)
}

// GhJob is a job of a run, with its steps.
type GhJob struct {
	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	URL        string `json:"url"`
	StartedAt  string `json:"startedAt"`
	EndedAt    string `json:"completedAt"`
	Steps      []struct {
		Name       string `json:"name"`
		Number     int    `json:"number"`
		Status     string `json:"status"`
		Conclusion string `json:"conclusion"`
	} `json:"steps"`
}

func (e *environment) ghJobs(ctx context.Context, root string, id int64) ([]GhJob, error) {
	out, err := e.tool(ctx, root, "gh", "run", "view", strconv.FormatInt(id, 10), "--json", "jobs")
	if err != nil {
		return nil, err
	}
	var r struct {
		Jobs []GhJob `json:"jobs"`
	}
	if err := json.Unmarshal([]byte(out), &r); err != nil {
		return nil, err
	}
	if r.Jobs == nil {
		r.Jobs = []GhJob{}
	}
	return r.Jobs, nil
}

// ghRunAction is rerun, rerunFailed or cancel.
func (e *environment) ghRunAction(ctx context.Context, root string, id int64, op string) error {
	n := strconv.FormatInt(id, 10)
	var err error
	switch op {
	case "rerun":
		_, err = e.tool(ctx, root, "gh", "run", "rerun", n)
	case "rerunFailed":
		_, err = e.tool(ctx, root, "gh", "run", "rerun", n, "--failed")
	case "cancel":
		_, err = e.tool(ctx, root, "gh", "run", "cancel", n)
	default:
		err = errors.New("unknown action: " + op)
	}
	return err
}

// GhRelease is a release (gh release list --json).
type GhRelease struct {
	Tag         string `json:"tagName"`
	Name        string `json:"name"`
	Draft       bool   `json:"isDraft"`
	Prerelease  bool   `json:"isPrerelease"`
	Latest      bool   `json:"isLatest"`
	PublishedAt string `json:"publishedAt"`
	CreatedAt   string `json:"createdAt"`
}

func (e *environment) ghReleases(ctx context.Context, root string) ([]GhRelease, error) {
	out, err := e.tool(ctx, root, "gh", "release", "list", "-L", "15", "--json", "tagName,name,isDraft,isPrerelease,isLatest,publishedAt,createdAt")
	if err != nil {
		return nil, err
	}
	rels := []GhRelease{}
	return rels, json.Unmarshal([]byte(out), &rels)
}

// GhReleaseInput is a new release. A tag that does not exist yet is made by GitHub,
// on Target (a branch or commit; empty: the default branch).
type GhReleaseInput struct {
	Tag        string `json:"tag"`
	Title      string `json:"title"`
	Notes      string `json:"notes"`
	Generate   bool   `json:"generate"` // notes from the commits and pull requests
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Target     string `json:"target"`
}

func releaseArgs(in GhReleaseInput) ([]string, error) {
	if err := validRefName(in.Tag); err != nil {
		return nil, err
	}
	args := []string{"release", "create", in.Tag}
	if in.Title != "" {
		args = append(args, "--title", in.Title)
	}
	if in.Generate {
		args = append(args, "--generate-notes")
	}
	if in.Notes != "" || !in.Generate {
		args = append(args, "--notes", in.Notes)
	}
	if in.Draft {
		args = append(args, "--draft")
	}
	if in.Prerelease {
		args = append(args, "--prerelease")
	}
	if in.Target != "" {
		if strings.HasPrefix(in.Target, "-") {
			return nil, errors.New("not a branch or commit: " + in.Target)
		}
		args = append(args, "--target", in.Target)
	}
	return args, nil
}

// ghCreateRelease returns the page of the new release.
func (e *environment) ghCreateRelease(ctx context.Context, root string, in GhReleaseInput) (string, error) {
	args, err := releaseArgs(in)
	if err != nil {
		return "", err
	}
	out, err := e.tool(ctx, root, "gh", args...)
	return strings.TrimSpace(out), err
}

func (e *environment) ghDeleteRelease(ctx context.Context, root, tag string, withTag bool) error {
	if err := validRefName(tag); err != nil {
		return err
	}
	args := []string{"release", "delete", tag, "--yes"}
	if withTag {
		args = append(args, "--cleanup-tag")
	}
	_, err := e.tool(ctx, root, "gh", args...)
	return err
}
