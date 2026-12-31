// Sesame's helper: one exe that installs itself when double-clicked and answers Chrome when Chrome starts it.
package main

import (
	"embed"
	"io/fs"
	"os"
	"slices"
	"strings"
)

var version = "0.0.0"

//go:embed all:embed
var embedded embed.FS

func extensionFiles() fs.FS {
	f, _ := fs.Sub(embedded, "embed/extension")
	return f
}

func main() {
	args := os.Args[1:]
	// Chrome and Edge start a host as: sesame.exe chrome-extension://<id>/ --parent-window=0
	if slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "chrome-extension://") }) {
		cleanOld(dataDir())
		if serve(store{dataDir()}, os.Stdin, os.Stdout) != nil {
			os.Exit(1)
		}
		return
	}
	// The "Chrome with Sesame" shortcut: starts Chrome so that it accepts the certificates of remembered devices.
	if slices.Contains(args, "--chrome") {
		os.Exit(launchChrome(dataDir(), args))
	}
	os.Exit(setup(slices.Contains(args, "--uninstall"), slices.Contains(args, "--quiet")))
}
