package main

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

// The Run button of the project bar: the targets of the project's Makefile (and of
// its Makefile.custom), and starting one.

// MakeTarget is something `make` can do in a project.
type MakeTarget struct {
	Name string `json:"name"`
	Help string `json:"help"`
	// File is the makefile to name with -f. Empty: the one make finds by itself.
	File string `json:"file"`
}

const customMakefile = "Makefile.custom"

// The names make looks for, in its order.
var makefileNames = []string{"GNUmakefile", "makefile", "Makefile"}

var (
	makeName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_./-]*$`)
	// lines that are not rules, whatever they have in them
	makeWord = regexp.MustCompile(`^(-?include|sinclude|if(n?eq|n?def)|else|endif|export|unexport|override|vpath|undefine)\b`)
	// `target: ## what it does`, and the "make target   what it does" of a help target
	makeHelp   = regexp.MustCompile(`(?:^|\s)##\s*(.+)$`)
	makeEcho   = regexp.MustCompile(`^\s*@?echo\s+["']\s*make ([A-Za-z0-9][A-Za-z0-9_./-]*)(?: \S+)*\s{2,}(.+?)["']\s*$`)
	customIncl = regexp.MustCompile(`(?m)^(?:-|s)?include\b.*\bMakefile\.custom\b`)
)

// parseMakefile lists the targets of a makefile in the order they are written. It only
// reads the text: asking make itself would run the $(shell …) of the file.
func parseMakefile(text string) []MakeTarget {
	var list []MakeTarget
	at := map[string]int{}
	phony, needed, echoed := map[string]bool{}, map[string]bool{}, map[string]string{}

	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\\\n", " ")
	define := false
	for _, line := range strings.Split(text, "\n") {
		if m := makeEcho.FindStringSubmatch(line); m != nil {
			if echoed[m[1]] == "" {
				echoed[m[1]] = m[2]
			}
			continue
		}
		if f := strings.Fields(line); len(f) > 0 && (f[0] == "define" || f[0] == "endef") {
			define = f[0] == "define"
			continue
		}
		if define || line == "" || line[0] == '\t' || line[0] == '#' || makeWord.MatchString(strings.TrimSpace(line)) {
			continue
		}
		help := ""
		if m := makeHelp.FindStringSubmatch(line); m != nil {
			help = strings.TrimSpace(m[1])
		}
		rule, _, _ := strings.Cut(line, "#")
		names, needs, ok := strings.Cut(rule, ":")
		if !ok || strings.Contains(names, "=") {
			continue
		}
		needs = strings.TrimPrefix(needs, ":")
		if strings.HasPrefix(strings.TrimPrefix(needs, ":"), "=") { // := and ::=
			continue
		}
		needs, _, _ = strings.Cut(needs, ";")
		if strings.Contains(needs, "=") { // a variable for one target
			needs = ""
		}
		if strings.TrimSpace(names) == ".PHONY" {
			for _, n := range strings.Fields(needs) {
				phony[n] = true
			}
			continue
		}
		for _, n := range strings.Fields(needs) {
			needed[n] = true
		}
		for _, n := range strings.Fields(names) {
			if !makeName.MatchString(n) {
				continue
			}
			i, seen := at[n]
			if !seen {
				i = len(list)
				at[n] = i
				list = append(list, MakeTarget{Name: n})
			}
			if list[i].Help == "" {
				list[i].Help = help
			}
		}
	}

	res := []MakeTarget{}
	for _, t := range list {
		if t.Help == "" {
			t.Help = echoed[t.Name]
		}
		// Files that make builds on the way to something else are not for the list.
		if !phony[t.Name] && t.Help == "" && (needed[t.Name] || strings.ContainsAny(t.Name, "./")) {
			continue
		}
		res = append(res, t)
	}
	return res
}

// makeTargets reads the makefiles of a project. Without any, the list is empty.
func (e *environment) makeTargets(ctx context.Context, root string) ([]MakeTarget, error) {
	if err := e.prepare(); err != nil {
		return nil, err
	}
	var text, custom string
	if e.scripted() { // one call: starting wsl.exe is slow
		out, err := e.run(ctx, "cd "+shQuote(root)+" || exit 1\n"+
			"for f in "+strings.Join(makefileNames, " ")+"; do [ -f \"$f\" ] && { cat \"$f\"; break; }; done\n"+
			"printf '\\n\\001\\n'\n"+
			"[ -f "+customMakefile+" ] && cat "+customMakefile+"\nexit 0\n")
		if err != nil {
			return nil, err
		}
		text, custom, _ = strings.Cut(out, "\n\x01\n")
	} else {
		for _, name := range makefileNames {
			var ok bool
			if text, ok = e.readWork(ctx, root, name); ok {
				break
			}
		}
		custom, _ = e.readWork(ctx, root, customMakefile)
	}

	list := parseMakefile(text)
	have := map[string]bool{}
	for _, t := range list {
		have[t.Name] = true
	}
	included := customIncl.MatchString(text)
	for _, t := range parseMakefile(custom) {
		if included && have[t.Name] {
			continue
		}
		if !included {
			t.File = customMakefile
		}
		list = append(list, t)
	}
	return list, nil
}

// makeCommand is the command line of a target.
func makeCommand(t MakeTarget) (string, error) {
	if !makeName.MatchString(t.Name) || (t.File != "" && t.File != customMakefile) {
		return "", errors.New("not a make target: " + t.Name)
	}
	if t.File != "" {
		return "make -f " + t.File + " " + t.Name, nil
	}
	return "make " + t.Name, nil
}

func (a *App) MakeTargets(profileID, root string) ([]MakeTarget, error) {
	e, ctx, cancel, err := a.toolCtx(profileID, localTime)
	if err != nil {
		return nil, err
	}
	defer cancel()
	return e.makeTargets(ctx, root)
}

// MakeRun starts a target in its own terminal, which ends when make does (pty:exit has
// its exit code).
func (a *App) MakeRun(profileID, root string, target MakeTarget, cols, rows int) (string, error) {
	cmd, err := makeCommand(target)
	if err != nil {
		return "", err
	}
	return a.startSession(profileID, root, cmd, "", true, cols, rows)
}
