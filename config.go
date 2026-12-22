package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// Launcher is a program that opens in a new tab, in the folder of the tab you are on.
type Launcher struct {
	Name    string `json:"name"`
	Command string `json:"command"`
}

// Config is the user's config.json. Missing keys keep their default.
type Config struct {
	// SetupDone is false in a new install, until its welcome guide ends.
	SetupDone      bool              `json:"setupDone"`
	FontFamily     string            `json:"fontFamily"`
	FontSize       int               `json:"fontSize"`
	LineHeight     float64           `json:"lineHeight"`
	Theme          string            `json:"theme"` // dark | light | system
	Colors         map[string]string `json:"colors"`
	Scrollback     int               `json:"scrollback"`
	CursorBlink    bool              `json:"cursorBlink"`
	CopyOnSelect   bool              `json:"copyOnSelect"`
	DefaultProfile string            `json:"defaultProfile"`
	// LoadUserRc reads your own ~/.zshrc (never the terminal-setup block in it).
	LoadUserRc bool       `json:"loadUserRc"`
	Launchers  []Launcher `json:"launchers"`
	// ProjectRoots: each one is a group in the Projects panel, named after the folder.
	ProjectRoots []string `json:"projectRoots"`
	// Panel is the side panel to start with: ports, ssh, projects, or empty for none.
	Panel string `json:"panel"`
	// Servers are SSH hosts added in Settings, shown in the SSH panel before the hosts
	// of ~/.ssh/config.
	Servers []Server `json:"servers"`
	// HiddenPorts are left out of the Ports panel: each one a port number, a program
	// name, or a folder (anything with a / in it: the programs that run in it).
	HiddenPorts []string `json:"hiddenPorts"`
	// RestoreTabs opens the tabs and panes of the last run, each in its folder.
	RestoreTabs bool        `json:"restoreTabs"`
	Git         GitSettings `json:"git"`
	// Copilot shows in the top bar how much of GitHub Copilot's premium requests is
	// left (needs gh, logged in). Only while AI is on.
	Copilot bool `json:"copilot"`
	// Claude shows in the top bar how much of a Claude subscription's limits is used
	// (needs Claude Code, logged in). Only while AI is on.
	Claude  bool           `json:"claude"`
	AI      AISettings     `json:"ai"`
	Deploys DeploySettings `json:"deploys"`
	// Docker shows the Docker button, and the containers of the project in the project
	// bar. Off: the app does not ask docker for them.
	Docker bool `json:"docker"`
	// Shortcuts overrides the default keyboard shortcuts: action name -> key combo
	// (an empty string disables that shortcut).
	Shortcuts map[string]string `json:"shortcuts"`
}

// DeploySettings connect the project bar to a Dokploy server. The API key is not here:
// it has its own file (see dokploy.go). Off: the app never contacts the server.
type DeploySettings struct {
	Enabled bool   `json:"enabled"`
	URL     string `json:"url"`
	// Notify shows a message when a deploy ends.
	Notify bool `json:"notify"`
	// Actions allows deploying, stopping, starting and rolling back from the app.
	Actions bool `json:"actions"`
	// Variables shows the environment variables, and changes them when Actions is on.
	Variables bool `json:"variables"`
	// SSH is the host (see SSHHosts) to read the health of the server from, as the
	// profile SSHProfile reaches it. Empty: it is not shown.
	SSH        string `json:"ssh"`
	SSHProfile string `json:"sshProfile"`
	// Apps are the services chosen by hand: owner/name of a repo -> the id of its
	// service, or "none". The others are found by their repo.
	Apps map[string]string `json:"apps"`
}

// AISettings are the AI command-line tools (Claude, opencode, Gemini…). With Enabled
// off, every AI button, palette entry and the Copilot badge are hidden.
type AISettings struct {
	Enabled bool `json:"enabled"`
	// Tools open in a new tab like launchers; the first one is the default (Shift+Enter
	// on a project in the palette).
	Tools []Launcher `json:"tools"`
}

// aiCommands are the programs that count as AI tools when an old config.json (one
// without "ai") is moved over: those launchers become AI tools.
var aiCommands = map[string]bool{
	"claude": true, "opencode": true, "gemini": true, "codex": true, "copilot": true,
	"aider": true, "cursor-agent": true, "qwen": true, "crush": true, "amp": true, "goose": true,
}

// GitSettings are the Git panel's options.
type GitSettings struct {
	// Bar shows the project bar under the terminals: branch, changes, push, Actions.
	Bar bool `json:"bar"`
	// ClaudeModel writes the commit messages: haiku, sonnet, opus, or empty for Claude
	// Code's own default.
	ClaudeModel string `json:"claudeModel"`
	// View is where Git opens: "window" (a window over the terminals), "side" (in the
	// side panel) or "overlay" (all over the terminals).
	View string `json:"view"`
	// DiffStyle is "split" (side by side) or "inline" (one column).
	DiffStyle string `json:"diffStyle"`
	// Refresh is how often the panel looks for changes, in seconds (0: only when asked,
	// and when the pane's folder changes).
	Refresh int `json:"refresh"`
	// FetchEvery is how often the app asks the remote for new commits, in minutes (0:
	// never). It only fetches: your files do not change.
	FetchEvery int `json:"fetchEvery"`
	// SmartCommit commits everything when nothing is staged.
	SmartCommit bool `json:"smartCommit"`
	// ConfirmPush asks before push and sync.
	ConfirmPush bool `json:"confirmPush"`
	// GitHub shows workflow runs and releases (needs the gh command).
	GitHub   bool `json:"github"`
	WordWrap bool `json:"wordWrap"`
	// FocusChanges folds the unchanged parts of a file in the diff.
	FocusChanges bool `json:"focusChanges"`
	// PanelWidth is the width of the side panel while it shows Git.
	PanelWidth int `json:"panelWidth"`
}

// Server is an SSH host kept in config.json, so it does not need ~/.ssh/config.
type Server struct {
	Name     string `json:"name"`
	HostName string `json:"hostName"`
	User     string `json:"user"`
	Port     string `json:"port"`
	Identity string `json:"identity"` // a key file, ~ allowed; empty: ssh's default
}

func defaultConfig() Config {
	return Config{
		FontFamily:   `"Cascadia Code", "JetBrainsMono Nerd Font", "JetBrainsMono NF", "SF Mono", Menlo, Consolas, monospace`,
		FontSize:     13,
		LineHeight:   1.2,
		Theme:        "dark",
		Colors:       map[string]string{},
		Scrollback:   10000,
		CursorBlink:  false,
		CopyOnSelect: false,
		LoadUserRc:   true,
		Launchers:    []Launcher{},
		ProjectRoots: []string{},
		Panel:        "",
		Servers:      []Server{},
		HiddenPorts:  []string{},
		RestoreTabs:  true,
		Copilot:      true,
		Claude:       true,
		Docker:       true,
		AI: AISettings{
			Enabled: true,
			Tools: []Launcher{
				{Name: "Claude", Command: "claude"},
				{Name: "opencode", Command: "opencode"},
			},
		},
		Git: GitSettings{
			Bar: true, ClaudeModel: "haiku", View: "window", DiffStyle: "split", Refresh: 5, FetchEvery: 3, SmartCommit: true,
			ConfirmPush: true, GitHub: true, WordWrap: false, FocusChanges: true, PanelWidth: 520,
		},
		Deploys:   DeploySettings{Notify: true, Actions: true, Apps: map[string]string{}},
		Shortcuts: map[string]string{},
	}
}

// configDir is ~/.config/ruben-term on macOS and Linux, %AppData%\ruben-term on Windows.
func configDir() string {
	if runtime.GOOS == "windows" {
		if d, err := os.UserConfigDir(); err == nil {
			return filepath.Join(d, "ruben-term")
		}
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "ruben-term")
}

func configPath() string { return filepath.Join(configDir(), "config.json") }

// loadConfig reads config.json over the defaults; the first run writes the defaults so
// there is a file to edit. A file that does not parse is reported and left alone.
func loadConfig() (Config, error) {
	cfg := defaultConfig()
	data, err := os.ReadFile(configPath())
	if os.IsNotExist(err) {
		if err := os.MkdirAll(configDir(), 0o755); err != nil {
			return cfg, err
		}
		out, _ := json.MarshalIndent(cfg, "", "  ")
		return cfg, os.WriteFile(configPath(), append(out, '\n'), 0o644)
	}
	if err != nil {
		cfg.SetupDone = true
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		cfg = defaultConfig()
		cfg.SetupDone = true // the guide would write over the file
		return cfg, err
	}
	var keys map[string]json.RawMessage
	if json.Unmarshal(data, &keys) == nil {
		if keys["ai"] == nil {
			cfg = moveAILaunchers(cfg)
		}
		if keys["setupDone"] == nil {
			cfg.SetupDone = true // a file from before the guide: not a new install
		}
		var git map[string]json.RawMessage
		if json.Unmarshal(keys["git"], &git) == nil && git["bar"] == nil {
			cfg.Git.View = defaultConfig().Git.View // from before the Git window: start using it
		}
	}
	return normalize(cfg), nil
}

// moveAILaunchers turns the AI launchers of a config from before the AI settings into
// AI tools; the other launchers stay.
func moveAILaunchers(cfg Config) Config {
	tools, rest := []Launcher{}, []Launcher{}
	for _, l := range cfg.Launchers {
		prog := strings.Fields(l.Command + " x")[0]
		prog = strings.TrimSuffix(strings.ToLower(prog[strings.LastIndexAny(prog, `/\`)+1:]), ".exe")
		if aiCommands[prog] {
			tools = append(tools, l)
		} else {
			rest = append(rest, l)
		}
	}
	if len(tools) > 0 {
		cfg.AI.Tools = tools
	}
	cfg.Launchers = rest
	return cfg
}

// normalize fixes what is out of range and drops empty entries.
func normalize(cfg Config) Config {
	def := defaultConfig()
	if cfg.FontSize < 6 || cfg.FontSize > 40 {
		cfg.FontSize = def.FontSize
	}
	if cfg.LineHeight < 1 || cfg.LineHeight > 2 {
		cfg.LineHeight = def.LineHeight
	}
	if cfg.Scrollback < 0 {
		cfg.Scrollback = def.Scrollback
	}
	if strings.TrimSpace(cfg.FontFamily) == "" {
		cfg.FontFamily = def.FontFamily
	}
	switch cfg.Theme {
	case "dark", "light", "system":
	default:
		cfg.Theme = def.Theme
	}
	switch cfg.Panel {
	case "", "ports", "ssh", "projects", "git":
	default:
		cfg.Panel = ""
	}
	switch cfg.Git.View {
	case "window", "side", "overlay":
	default:
		cfg.Git.View = def.Git.View
	}
	switch cfg.Git.ClaudeModel {
	case "", "haiku", "sonnet", "opus":
	default:
		cfg.Git.ClaudeModel = def.Git.ClaudeModel
	}
	switch cfg.Git.DiffStyle {
	case "split", "inline":
	default:
		cfg.Git.DiffStyle = def.Git.DiffStyle
	}
	if cfg.Git.Refresh < 0 || cfg.Git.Refresh > 3600 {
		cfg.Git.Refresh = def.Git.Refresh
	}
	if cfg.Git.FetchEvery < 0 || cfg.Git.FetchEvery > 1440 {
		cfg.Git.FetchEvery = def.Git.FetchEvery
	}
	if cfg.Git.PanelWidth < 280 || cfg.Git.PanelWidth > 2000 {
		cfg.Git.PanelWidth = def.Git.PanelWidth
	}
	if cfg.Colors == nil {
		cfg.Colors = map[string]string{}
	}
	if base := dkBase(cfg.Deploys.URL); base != "" {
		cfg.Deploys.URL = base
	}
	apps := map[string]string{}
	for repo, id := range cfg.Deploys.Apps {
		if repo, id = strings.ToLower(strings.TrimSpace(repo)), strings.TrimSpace(id); repo != "" && id != "" {
			apps[repo] = id
		}
	}
	cfg.Deploys.Apps = apps
	shortcuts := map[string]string{}
	for k, v := range cfg.Shortcuts {
		k = strings.TrimSpace(k)
		if k != "" {
			shortcuts[k] = strings.TrimSpace(v)
		}
	}
	cfg.Shortcuts = shortcuts
	cfg.ProjectRoots = uniqueTrimmed(cfg.ProjectRoots)
	cfg.HiddenPorts = uniqueTrimmed(cfg.HiddenPorts)
	cfg.Launchers = cleanLaunchers(cfg.Launchers)
	cfg.AI.Tools = cleanLaunchers(cfg.AI.Tools)
	servers := []Server{}
	for _, s := range cfg.Servers {
		s.Name, s.HostName = strings.TrimSpace(s.Name), strings.TrimSpace(s.HostName)
		s.User, s.Port, s.Identity = strings.TrimSpace(s.User), strings.TrimSpace(s.Port), strings.TrimSpace(s.Identity)
		if s.HostName == "" {
			continue
		}
		if s.Name == "" {
			s.Name = s.HostName
		}
		servers = append(servers, s)
	}
	cfg.Servers = servers
	return cfg
}

// cleanLaunchers drops the ones without a command and names the ones without a name.
func cleanLaunchers(list []Launcher) []Launcher {
	res := []Launcher{}
	for _, l := range list {
		l.Name, l.Command = strings.TrimSpace(l.Name), strings.TrimSpace(l.Command)
		if l.Command == "" {
			continue
		}
		if l.Name == "" {
			l.Name = l.Command
		}
		res = append(res, l)
	}
	return res
}

// uniqueTrimmed drops empty and repeated entries.
func uniqueTrimmed(list []string) []string {
	res := []string{}
	seen := map[string]bool{}
	for _, s := range list {
		s = strings.TrimSpace(s)
		if s != "" && !seen[s] {
			seen[s] = true
			res = append(res, s)
		}
	}
	return res
}

// saveConfig writes config.json (what Settings changed).
func saveConfig(cfg Config) error {
	if err := os.MkdirAll(configDir(), 0o755); err != nil {
		return err
	}
	out, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := configPath() + ".tmp"
	if err := os.WriteFile(tmp, append(out, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, configPath())
}

// windowState is the size the window had when it was last closed.
type windowState struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

func statePath() string { return filepath.Join(configDir(), "state.json") }

func loadState() windowState {
	st := windowState{Width: 1100, Height: 700}
	if data, err := os.ReadFile(statePath()); err == nil {
		_ = json.Unmarshal(data, &st)
	}
	if st.Width < 480 || st.Width > 10000 {
		st.Width = 1100
	}
	if st.Height < 300 || st.Height > 10000 {
		st.Height = 700
	}
	return st
}

func saveState(st windowState) {
	if data, err := json.Marshal(st); err == nil {
		_ = os.MkdirAll(configDir(), 0o755)
		_ = os.WriteFile(statePath(), data, 0o644)
	}
}

// session.json: the tabs and panes of the last run (see SaveSession). screens.json:
// what each pane showed, by pane id (see SaveScreens).
func sessionPath() string { return filepath.Join(configDir(), "session.json") }
func screensPath() string { return filepath.Join(configDir(), "screens.json") }

func readJSONFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil || !json.Valid(data) {
		return ""
	}
	return string(data)
}

// writeJSONFile replaces the file in one step, so a crash leaves the old one.
func writeJSONFile(path, data string) error {
	if !json.Valid([]byte(data)) {
		return errors.New(filepath.Base(path) + ": not JSON")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(data), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
