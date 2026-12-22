package main

import (
	"context"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The server behind Dokploy: its containers and what they use, from the API, and the
// machine itself (CPU, memory, disk), over ssh.

type DkContainer struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Image  string `json:"image"`
	State  string `json:"state"`  // running, exited…
	Status string `json:"status"` // "Up 3 days"
	// Measured: CPU (100 is one core) and Mem (bytes) are known.
	Measured bool    `json:"measured"`
	CPU      float64 `json:"cpu"`
	Mem      float64 `json:"mem"`
}

// of: the container is of the service with that name in Docker (app.1.xyz in a swarm,
// app-web-1 in a compose).
func (c DkContainer) of(app string) bool {
	return app != "" && (c.Name == app || strings.HasPrefix(c.Name, app+".") || strings.HasPrefix(c.Name, app+"-"))
}

// DkDisk is what Docker uses of the disk: images, volumes, build cache…
type DkDisk struct {
	Type        string  `json:"type"`
	Size        string  `json:"size"`
	Bytes       float64 `json:"sizeBytes"`
	Reclaimable string  `json:"reclaimable"`
}

type DkServer struct {
	Containers []DkContainer `json:"containers"`
	Disk       []DkDisk      `json:"disk"`
}

func (d dokploy) containers(ctx context.Context) ([]DkContainer, error) {
	var raw []struct {
		ID     string `json:"containerId"`
		Name   string `json:"name"`
		Image  string `json:"image"`
		State  string `json:"state"`
		Status string `json:"status"`
	}
	if err := d.call(ctx, "docker.getContainers", nil, nil, &raw); err != nil {
		return nil, err
	}
	list := make([]DkContainer, 0, len(raw))
	for _, c := range raw {
		list = append(list, DkContainer{ID: c.ID, Name: c.Name, Image: c.Image, State: c.State, Status: c.Status})
	}
	return list, nil
}

// server: what cannot be measured is left out, only the list of containers is needed.
func (d dokploy) server(ctx context.Context) (DkServer, error) {
	var stats []struct{ ID, Name, CPUPerc, MemUsage string }
	disk := []DkDisk{}
	done := make(chan struct{}, 2)
	go func() {
		_ = d.call(ctx, "swarm.getContainerStats", nil, nil, &stats)
		done <- struct{}{}
	}()
	go func() {
		if d.call(ctx, "settings.getDockerDiskUsage", nil, nil, &disk) != nil || disk == nil {
			disk = []DkDisk{}
		}
		done <- struct{}{}
	}()
	list, err := d.containers(ctx)
	<-done
	<-done
	if err != nil {
		return DkServer{Containers: []DkContainer{}, Disk: disk}, err
	}
	for i := range list {
		for _, s := range stats {
			if s.Name != list[i].Name {
				continue
			}
			used, _, _ := strings.Cut(s.MemUsage, "/")
			mem, ok := parseSize(used)
			cpu, err := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(s.CPUPerc), "%"), 64)
			list[i].CPU, list[i].Mem, list[i].Measured = cpu, mem, ok && err == nil
		}
	}
	return DkServer{Containers: list, Disk: disk}, nil
}

var sizeText = regexp.MustCompile(`^([\d.]+)\s*([kKMGT]?)(i?)B$`)

// parseSize reads the sizes docker prints: 182.6MiB, 14.17GB.
func parseSize(s string) (float64, bool) {
	m := sizeText.FindStringSubmatch(strings.TrimSpace(s))
	if m == nil {
		return 0, false
	}
	n, err := strconv.ParseFloat(m[1], 64)
	step := 1000.0
	if m[3] != "" {
		step = 1024
	}
	for i := strings.Index(" KMGT", strings.ToUpper(m[2] + " ")[:1]); i > 0; i-- {
		n *= step
	}
	return n, err == nil
}

// ServerHealth is the machine: sizes in bytes, CPU and uptime in % and seconds.
type ServerHealth struct {
	CPU       float64 `json:"cpu"`
	Cores     int     `json:"cores"`
	Load      float64 `json:"load"`
	MemTotal  float64 `json:"memTotal"`
	MemUsed   float64 `json:"memUsed"`
	DiskTotal float64 `json:"diskTotal"`
	DiskUsed  float64 `json:"diskUsed"`
	Uptime    float64 `json:"uptime"`
	OS        string  `json:"os"`
	Reboot    bool    `json:"reboot"` // an update waits for a restart
}

// healthScript only reads. @rt: what is before it is a greeting of the server.
const healthScript = `echo @rt; cat /proc/uptime /proc/loadavg; grep -c ^processor /proc/cpuinfo; head -n 1 /proc/stat; sleep 1; head -n 1 /proc/stat; ` +
	`grep -E "^Mem(Total|Available):" /proc/meminfo; df -Pk / | tail -n 1; (. /etc/os-release; echo "$PRETTY_NAME"); if [ -f /var/run/reboot-required ]; then echo reboot; fi`

func parseHealth(out string) (ServerHealth, error) {
	var h ServerHealth
	bad := errors.New("the server did not say how it is (it has to be Linux)")
	_, out, ok := strings.Cut(out, "@rt\n")
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if !ok || len(lines) < 9 {
		return h, bad
	}
	num := func(s string, i int) float64 {
		f := strings.Fields(s)
		if i >= len(f) {
			return 0
		}
		n, _ := strconv.ParseFloat(f[i], 64)
		return n
	}
	h.Uptime, h.Load, h.Cores = num(lines[0], 0), num(lines[1], 0), int(num(lines[2], 0))
	// user nice system idle iowait irq softirq steal, since it started
	sum := func(s string) (busy, all float64) {
		for i := 1; i <= 8; i++ {
			all += num(s, i)
		}
		return all - num(s, 4) - num(s, 5), all
	}
	busy0, all0 := sum(lines[3])
	busy1, all1 := sum(lines[4])
	if all1 > all0 {
		h.CPU = (busy1 - busy0) / (all1 - all0) * 100
	}
	h.MemTotal = num(lines[5], 1) * 1024
	h.MemUsed = h.MemTotal - num(lines[6], 1)*1024
	// as df counts it: what root keeps for itself is not free
	h.DiskUsed = num(lines[7], 2) * 1024
	h.DiskTotal = h.DiskUsed + num(lines[7], 3)*1024
	h.OS = strings.TrimSpace(lines[8])
	h.Reboot = strings.TrimSpace(lines[len(lines)-1]) == "reboot"
	if h.MemTotal == 0 || h.DiskTotal == 0 {
		return h, bad
	}
	return h, nil
}

// sshArgs are the arguments to run a command on a host without asking for anything.
func sshArgs(h SSHHost, command string) []string {
	args := []string{"-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8"}
	to := h.Name
	if h.Saved {
		if h.Port != "" {
			args = append(args, "-p", h.Port)
		}
		if h.Identity != "" {
			args = append(args, "-i", h.Identity)
		}
		to = h.HostName
		if h.User != "" {
			to = h.User + "@" + to
		}
	}
	return append(args, "--", to, command)
}

// ── the window's calls ──

func (a *App) DokployServer() (DkServer, error) {
	d, ctx, cancel, err := a.dokploy()
	if err != nil {
		return DkServer{Containers: []DkContainer{}, Disk: []DkDisk{}}, err
	}
	defer cancel()
	return d.server(ctx)
}

// ServerHealth asks the server chosen in Settings → Servers, over ssh.
func (a *App) ServerHealth() (ServerHealth, error) {
	a.mu.Lock()
	set := a.cfg.Deploys
	servers := append([]Server(nil), a.cfg.Servers...)
	a.mu.Unlock()
	if !set.Enabled || set.SSH == "" {
		return ServerHealth{}, errors.New("choose the server in Settings → Servers")
	}
	e, ctx, cancel, err := a.toolCtx(set.SSHProfile, 25*time.Second)
	if err != nil {
		return ServerHealth{}, err
	}
	defer cancel()
	hosts, err := e.sshHosts(ctx)
	if err != nil {
		return ServerHealth{}, err
	}
	for _, h := range mergeHosts(servers, hosts) {
		if h.Name != set.SSH {
			continue
		}
		out, err := e.tool(ctx, "~", "ssh", sshArgs(h, healthScript)...)
		if err != nil && !strings.Contains(out, "@rt\n") {
			return ServerHealth{}, err
		}
		return parseHealth(strings.ReplaceAll(out, "\r\n", "\n"))
	}
	return ServerHealth{}, errors.New("the server " + set.SSH + " is not in your list now: choose it again in Settings → Servers")
}
