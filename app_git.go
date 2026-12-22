package main

import (
	"context"
	"time"
)

// The Git panel's calls. dir is the folder of the pane you are in; root is the repo's
// top folder, as GitStatus returned it. Both are paths of the pane's environment.

func (a *App) toolCtx(profileID string, d time.Duration) (*environment, context.Context, context.CancelFunc, error) {
	e, err := a.env(profileID)
	if err != nil {
		return nil, nil, nil, err
	}
	base := a.ctx
	if base == nil {
		base = context.Background()
	}
	ctx, cancel := context.WithTimeout(base, d)
	return e, ctx, cancel, nil
}

const (
	localTime  = 30 * time.Second
	remoteTime = 3 * time.Minute // push, pull, GitHub
)

func (a *App) GitStatus(profileID, dir string) (GitStatus, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return GitStatus{Files: []GitFile{}}, err
	}
	defer cancel()
	return e.gitStatus(ctx, dir)
}

func (a *App) GitDiff(profileID, root string, file GitFile, staged bool) (GitDiff, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return GitDiff{}, err
	}
	defer cancel()
	return e.gitDiff(ctx, root, file, staged)
}

func (a *App) GitSave(profileID, root, file, content string, crlf bool) error {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.saveWork(ctx, root, file, content, crlf)
}

func (a *App) GitStage(profileID, root string, paths []string) error {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitStage(ctx, root, paths)
}

func (a *App) GitUnstage(profileID, root string, paths []string) error {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitUnstage(ctx, root, paths)
}

func (a *App) GitDiscard(profileID, root string, tracked, untracked []string) error {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitDiscard(ctx, root, tracked, untracked)
}

func (a *App) GitCommit(profileID, root, message string, all, amend bool) (string, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime) // hooks can take a while
	if err != nil {
		return "", err
	}
	defer cancel()
	return e.gitCommit(ctx, root, message, all, amend)
}

func (a *App) GitSync(profileID, root, op string) error {
	limit := remoteTime
	if op == "autoFetch" {
		limit = time.Minute // a pull waits for it
	}
	e, ctx, cancel, err := a.toolCtx(profileID, limit)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitSync(ctx, root, op)
}

func (a *App) GitBranches(profileID, root string) ([]GitBranch, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return []GitBranch{}, err
	}
	defer cancel()
	return e.gitBranches(ctx, root)
}

func (a *App) GitSwitch(profileID, root, name string, create bool) error {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitSwitch(ctx, root, name, create)
}

func (a *App) GitTags(profileID, root string) ([]GitTag, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return []GitTag{}, err
	}
	defer cancel()
	return e.gitTags(ctx, root)
}

func (a *App) GitTag(profileID, root string, in GitTagInput) error {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitTag(ctx, root, in)
}

func (a *App) GitPushTag(profileID, root, name string, force bool) error {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitPushTag(ctx, root, name, force)
}

func (a *App) GitDeleteTag(profileID, root, name string, remote bool) error {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.gitDeleteTag(ctx, root, name, remote)
}

func (a *App) GitLog(profileID, root string) ([]GitCommitInfo, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return []GitCommitInfo{}, err
	}
	defer cancel()
	return e.gitLog(ctx, root, 30)
}

func (a *App) GhInfo(profileID, root string) GhInfo {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return GhInfo{Problem: "repo", Error: err.Error()}
	}
	defer cancel()
	return e.ghInfo(ctx, root)
}

func (a *App) GhRuns(profileID, root, branch string) ([]GhRun, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return []GhRun{}, err
	}
	defer cancel()
	return e.ghRuns(ctx, root, branch)
}

func (a *App) GhJobs(profileID, root string, id int64) ([]GhJob, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return []GhJob{}, err
	}
	defer cancel()
	return e.ghJobs(ctx, root, id)
}

func (a *App) GhRunAction(profileID, root string, id int64, op string) error {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.ghRunAction(ctx, root, id, op)
}

func (a *App) GhReleases(profileID, root string) ([]GhRelease, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return []GhRelease{}, err
	}
	defer cancel()
	return e.ghReleases(ctx, root)
}

func (a *App) GhCreateRelease(profileID, root string, in GhReleaseInput) (string, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return "", err
	}
	defer cancel()
	return e.ghCreateRelease(ctx, root, in)
}

func (a *App) GhDeleteRelease(profileID, root, tag string, withTag bool) error {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.ghDeleteRelease(ctx, root, tag, withTag)
}

func (a *App) GitFiles(profileID, root string) ([]string, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return []string{}, err
	}
	defer cancel()
	return e.gitFiles(ctx, root)
}

func (a *App) GitGrep(profileID, root, query string) ([]GitMatch, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return []GitMatch{}, err
	}
	defer cancel()
	return e.gitGrep(ctx, root, query)
}
