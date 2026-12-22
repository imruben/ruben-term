package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The Docker window and the Docker part of the project bar: the containers of the
// machine the pane runs on, through its docker command, and docker compose.

// Container is a container, running or not.
type Container struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Image  string `json:"image"`
	State  string `json:"state"`  // running, exited, created, paused, restarting…
	Status string `json:"status"` // as docker says it: Up 2 hours (healthy)
	Health string `json:"health"` // healthy, unhealthy, starting, or empty
	Exit   int    `json:"exit"`   // the exit code of one that ended
	// Ports are the ones open on this computer; PortsText is what docker prints.
	Ports     []int  `json:"ports"`
	PortsText string `json:"portsText"`
	Created   string `json:"created"`
	// Of docker compose, empty for the others: the project, the service, the folder it
	// was started in and its files.
	Project string   `json:"project"`
	Service string   `json:"service"`
	Dir     string   `json:"dir"`
	Files   []string `json:"files"`
	EnvFile []string `json:"envFile"`
}

// DockerInfo is what docker answered. Problem: "missing" (no docker command), "off" (it
// is not running), or empty.
type DockerInfo struct {
	Problem    string      `json:"problem"`
	Containers []Container `json:"containers"`
}

// ContainerUse is what a running container uses, memory in bytes.
type ContainerUse struct {
	CPU float64 `json:"cpu"`
	Mem float64 `json:"mem"`
}

const (
	dockerTime = 15 * time.Second
	maxLog     = 512 << 10
	psLabel    = `{{.Label "com.docker.compose.`
)

var psFormat = strings.Join([]string{
	"{{.ID}}", "{{.Names}}", "{{.Image}}", "{{.State}}", "{{.Status}}", "{{.Ports}}", "{{.CreatedAt}}",
	psLabel + `project"}}`, psLabel + `service"}}`, psLabel + `project.working_dir"}}`,
	psLabel + `project.config_files"}}`, psLabel + `project.environment_file"}}`,
}, "\t")

var (
	containerID = regexp.MustCompile(`^[0-9a-f]{12,64}$`)
	composeName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
	exitCode    = regexp.MustCompile(`^Exited \((\d+)\)`)
	healthText  = regexp.MustCompile(`\((?:health: )?(healthy|unhealthy|starting)\)`)
	plainArg    = regexp.MustCompile(`^[A-Za-z0-9_./:@+-]+$`)
)

// parseContainers reads `docker ps` printed with psFormat.
func parseContainers(out string) []Container {
	list := []Container{}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Split(strings.TrimRight(line, "\r"), "\t")
		if len(f) < 12 {
			continue
		}
		c := Container{ID: f[0], Image: f[2], State: f[3], Status: f[4], PortsText: f[5], Created: f[6],
			Project: f[7], Service: f[8], Dir: f[9], Files: splitList(f[10]), EnvFile: splitList(f[11]), Ports: []int{}}
		c.Name, _, _ = strings.Cut(f[1], ",") // the others are its links
		if m := exitCode.FindStringSubmatch(c.Status); m != nil {
			c.Exit, _ = strconv.Atoi(m[1])
		}
		if m := healthText.FindStringSubmatch(c.Status); m != nil {
			c.Health = m[1]
		}
		for _, p := range strings.Split(c.PortsText, ",") { // 0.0.0.0:5432->5432/tcp
			host, to, ok := strings.Cut(strings.TrimSpace(p), "->")
			if !ok || !strings.HasSuffix(to, "/tcp") {
				continue
			}
			if _, port, ok := splitAddr(host); ok && !slices.Contains(c.Ports, port) {
				c.Ports = append(c.Ports, port)
			}
		}
		slices.Sort(c.Ports)
		list = append(list, c)
	}
	return list
}

func splitList(s string) []string {
	list := []string{}
	for _, v := range strings.Split(s, ",") {
		if v != "" {
			list = append(list, v)
		}
	}
	return list
}

// dockerProblem says if an error of docker means that it is not there or not running.
func dockerProblem(err error) string {
	s := strings.ToLower(err.Error())
	switch {
	case strings.Contains(s, "docker: not installed"):
		return "missing"
	case strings.Contains(s, "permission denied"): // running, but not for this user
		return ""
	}
	for _, off := range []string{"cannot connect", "failed to connect", "error during connect", "could not be found in this wsl", "daemon running", "daemon is running", "docker desktop is unable"} {
		if strings.Contains(s, off) {
			return "off"
		}
	}
	return ""
}

func (e *environment) containers(ctx context.Context) (DockerInfo, error) {
	info := DockerInfo{Containers: []Container{}}
	out, err := e.tool(ctx, "~", "docker", "ps", "-a", "--format", psFormat)
	if err != nil {
		if info.Problem = dockerProblem(err); info.Problem != "" {
			err = nil
		}
		return info, err
	}
	info.Containers = parseContainers(out)
	return info, nil
}

// parseUse reads `docker stats` lines: id<TAB>0.34%<TAB>46.04MiB / 15.62GiB.
func parseUse(out string) map[string]ContainerUse {
	res := map[string]ContainerUse{}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Split(strings.TrimSpace(line), "\t")
		if len(f) != 3 {
			continue
		}
		cpu, err := strconv.ParseFloat(strings.TrimSuffix(f[1], "%"), 64)
		used, _, _ := strings.Cut(f[2], "/")
		mem, ok := parseSize(used)
		if err == nil && ok {
			res[f[0]] = ContainerUse{CPU: cpu, Mem: mem}
		}
	}
	return res
}

// containerLog is the end of what a container printed, on stdout and stderr in the
// order it came.
func (e *environment) containerLog(ctx context.Context, id string, lines int) (string, error) {
	if !containerID.MatchString(id) {
		return "", errors.New("not a container: " + id)
	}
	args := []string{"logs", "--tail", strconv.Itoa(lines), id}
	var out string
	var err error
	if e.scripted() {
		out, err = e.run(ctx, "exec docker "+strings.Join(args, " ")+" 2>&1\n")
	} else {
		bin := findTool("docker")
		if bin == "" {
			return "", errors.New("docker: not installed")
		}
		cmd := exec.CommandContext(ctx, bin, args...)
		hideWindow(cmd)
		var both bytes.Buffer
		cmd.Stdout, cmd.Stderr = &both, &both
		err = cmd.Run()
		out = both.String()
	}
	if err != nil {
		if msg := strings.TrimSpace(out); msg != "" {
			err = errors.New(clip(msg, 500))
		}
		return "", err
	}
	if len(out) > maxLog {
		out = out[len(out)-maxLog:]
		_, out, _ = strings.Cut(out, "\n")
	}
	return cleanLog(strings.ToValidUTF8(out, "")), nil
}

func (e *environment) containerAction(ctx context.Context, id, op string) error {
	if !containerID.MatchString(id) {
		return errors.New("not a container: " + id)
	}
	switch op {
	case "start", "stop", "restart", "unpause", "rm": // rm: docker refuses while it runs
	default:
		return errors.New("unknown action: " + op)
	}
	_, err := e.tool(ctx, "~", "docker", op, id)
	return err
}

// ── docker compose ──

// The names compose looks for, in its order.
var composeFiles = []string{"compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"}

// composeFile is the compose file of a project, or empty.
func (e *environment) composeFile(ctx context.Context, root string) (string, error) {
	if err := e.prepare(); err != nil {
		return "", err
	}
	if e.scripted() {
		out, err := e.run(ctx, "cd "+shQuote(root)+" || exit 1\n"+
			"for f in "+strings.Join(composeFiles, " ")+"; do [ -f \"$f\" ] && { echo \"$f\"; break; }; done\nexit 0\n")
		return strings.TrimSpace(out), err
	}
	for _, name := range composeFiles {
		if st, err := os.Stat(filepath.Join(e.hostDir(root), name)); err == nil && !st.IsDir() {
			return name, nil
		}
	}
	return "", nil
}

// ComposeInput is something to do with a compose project. Dir is its folder. Project,
// Files and EnvFile come from its containers; without any, compose finds them itself.
type ComposeInput struct {
	Op      string   `json:"op"` // up, build, start, stop, restart, down
	Dir     string   `json:"dir"`
	Project string   `json:"project"`
	Files   []string `json:"files"`
	EnvFile []string `json:"envFile"`
}

var composeOps = map[string]string{
	"up": "up -d", "build": "up -d --build", "start": "start", "stop": "stop", "restart": "restart", "down": "down",
}

// quoteArg quotes an argument for the shell of a profile (see spawn).
func (e *environment) quoteArg(s string) (string, error) {
	switch {
	case plainArg.MatchString(s):
		return s, nil
	case strings.ContainsAny(s, "\r\n\x00"):
		return "", errors.New("cannot use this path: " + s)
	case e.Kind == "posix":
		return shArg(s), nil
	case e.ID == "cmd":
		if strings.ContainsAny(s, `"%^&|<>!`) {
			return "", errors.New("cmd cannot use this path: " + s)
		}
		return `"` + s + `"`, nil
	}
	return "'" + strings.ReplaceAll(s, "'", "''") + "'", nil
}

// composeCommand is the command line, to run in in.Dir. The files are named only when
// they are not the ones compose finds in there.
func (e *environment) composeCommand(in ComposeInput) (string, error) {
	op, ok := composeOps[in.Op]
	if !ok {
		return "", errors.New("unknown action: " + in.Op)
	}
	cmd := "docker compose"
	if in.Project != "" {
		if !composeName.MatchString(in.Project) {
			return "", errors.New("not a compose project: " + in.Project)
		}
		cmd += " -p " + in.Project
	}
	rel := func(p string) string {
		if s, ok := strings.CutPrefix(p, strings.TrimRight(in.Dir, `/\`)); ok && in.Dir != "" && s != "" && strings.ContainsRune(`/\`, rune(s[0])) {
			return s[1:]
		}
		return p
	}
	add := func(flag string, paths []string) error {
		for _, p := range paths {
			q, err := e.quoteArg(rel(p))
			if err != nil {
				return err
			}
			cmd += " " + flag + " " + q
		}
		return nil
	}
	files := make([]string, len(in.Files))
	for i, f := range in.Files {
		files[i] = rel(f)
	}
	if !defaultCompose(files) {
		if err := add("-f", in.Files); err != nil {
			return "", err
		}
	}
	if err := add("--env-file", in.EnvFile); err != nil {
		return "", err
	}
	return cmd + " " + op, nil
}

// defaultCompose: compose finds these files by itself (one, and maybe its override).
func defaultCompose(files []string) bool {
	if len(files) == 0 {
		return true
	}
	if len(files) > 2 || !slices.Contains(composeFiles, files[0]) {
		return false
	}
	base := strings.TrimSuffix(files[0], filepath.Ext(files[0]))
	return len(files) == 1 || files[1] == base+".override.yml" || files[1] == base+".override.yaml"
}

// ── the window's calls ──

func (a *App) Docker(profileID string) (DockerInfo, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, dockerTime)
	if err != nil {
		return DockerInfo{Containers: []Container{}}, err
	}
	defer cancel()
	return e.containers(ctx)
}

// DockerUse is what each running container uses, by id. Docker takes a second or two.
func (a *App) DockerUse(profileID string) (map[string]ContainerUse, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, dockerTime)
	if err != nil {
		return nil, err
	}
	defer cancel()
	out, err := e.tool(ctx, "~", "docker", "stats", "--no-stream", "--format", "{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}")
	return parseUse(out), err
}

func (a *App) DockerLog(profileID, id string) (string, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, dockerTime)
	if err != nil {
		return "", err
	}
	defer cancel()
	return e.containerLog(ctx, id, 500)
}

func (a *App) DockerAction(profileID, id, op string) error {
	e, ctx, cancel, err := a.toolCtx(profileID, remoteTime)
	if err != nil {
		return err
	}
	defer cancel()
	return e.containerAction(ctx, id, op)
}

func (a *App) ComposeFile(profileID, root string) (string, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return "", err
	}
	defer cancel()
	return e.composeFile(ctx, root)
}

// ComposeRun starts a docker compose command in its own terminal, like MakeRun.
func (a *App) ComposeRun(profileID string, in ComposeInput, cols, rows int) (string, error) {
	e, err := a.env(profileID)
	if err != nil {
		return "", err
	}
	cmd, err := e.composeCommand(in)
	if err != nil {
		return "", err
	}
	return a.startSession(profileID, in.Dir, cmd, "", true, cols, rows)
}

// DockerStart opens Docker Desktop.
func (a *App) DockerStart() error {
	switch runtime.GOOS {
	case "windows":
		exe := filepath.Join(os.Getenv("ProgramFiles"), "Docker", "Docker", "Docker Desktop.exe")
		if _, err := os.Stat(exe); err != nil {
			return errors.New("Docker Desktop is not installed in its usual folder")
		}
		return exec.Command(exe).Start()
	case "darwin":
		if out, err := exec.Command("open", "-a", "Docker").CombinedOutput(); err != nil {
			return errors.New(strings.TrimSpace(string(out)))
		}
		return nil
	}
	return errors.New("start Docker with: sudo systemctl start docker")
}
