package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	hostName     = "com.sesame.helper"
	uninstallKey = `Software\Microsoft\Windows\CurrentVersion\Uninstall\Sesame`
)

// MessageBox answers.
const (
	idYes = 6
	idNo  = 7
)

var hostKeys = []string{
	`Software\Google\Chrome\NativeMessagingHosts\` + hostName,
	`Software\Microsoft\Edge\NativeMessagingHosts\` + hostName,
}

func say(text string, flags uint32) int32 {
	t, _ := windows.UTF16PtrFromString(text)
	c, _ := windows.UTF16PtrFromString("Sesame")
	r, _ := windows.MessageBox(0, t, c, flags|windows.MB_SETFOREGROUND)
	return r
}

func setup(uninstall, quiet bool) int {
	dir := dataDir()
	if uninstall {
		return remove(dir, quiet)
	}
	update := installedVersion(dir) != ""
	if err := install(dir); err != nil {
		if quiet {
			fmt.Fprintln(os.Stderr, err)
		} else {
			say("Sesame couldn't be installed.\n\n"+err.Error()+"\n\nClose Chrome, then run Sesame Setup again. Your saved logins haven't been touched.", windows.MB_ICONERROR)
		}
		return 1
	}
	if quiet {
		return 0
	}
	if update {
		say("Sesame is up to date ("+version+").", windows.MB_ICONINFORMATION)
	} else if err := openGuide(filepath.Join(dir, "extension")); err != nil {
		say("Sesame is installed, but the guide couldn't be opened.\n\nOpen this file in Chrome to finish:\n"+filepath.Join(dir, "extension", "guide", "index.html"), windows.MB_ICONWARNING)
	}
	return 0
}

// runQuiet runs a newer Sesame Setup from the folder it is about to update.
func runQuiet(file string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return exec.CommandContext(ctx, file, "--quiet").Run()
}

func install(dir string) error {
	id, err := fs.ReadFile(extensionFiles(), "EXTENSION_ID")
	if err != nil {
		return errors.New("This copy of Sesame Setup is incomplete. Download it again.")
	}
	step := func(what string, err error) error {
		if err != nil {
			return fmt.Errorf("%s: %w", what, err)
		}
		return nil
	}
	exe := filepath.Join(dir, "sesame.exe")
	if err := step("The program couldn't be copied into place", copySelf(exe)); err != nil {
		return err
	}
	if err := step("The Chrome extension couldn't be unpacked", unpack(extensionFiles(), filepath.Join(dir, "extension"))); err != nil {
		return err
	}
	if err := step("Sesame couldn't be connected to Chrome", register(dir, exe, strings.TrimSpace(string(id)))); err != nil {
		return err
	}
	addShortcuts(exe) // nice to have, so a failure here doesn't fail the setup
	return nil
}

// copySelf puts this exe at dst. Chrome may be running the one that's there: that can't be overwritten, but it can be renamed.
func copySelf(dst string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if a, err := os.Stat(self); err == nil {
		if b, err := os.Stat(dst); err == nil && os.SameFile(a, b) {
			return nil // run from the installed copy
		}
	}
	b, err := os.ReadFile(self)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return err
	}
	fresh := dst + ".new"
	if err := os.WriteFile(fresh, b, 0o700); err != nil {
		return err
	}
	cleanOld(filepath.Dir(dst))
	old := fmt.Sprintf("%s.old-%d", dst, time.Now().UnixNano())
	if err := os.Rename(dst, old); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := os.Rename(fresh, dst); err != nil {
		os.Rename(old, dst)
		return err
	}
	cleanOld(filepath.Dir(dst))
	return nil
}

// cleanOld removes exes that earlier updates moved aside. One that's still running stays until next time.
func cleanOld(dir string) {
	old, _ := filepath.Glob(filepath.Join(dir, "sesame.exe.old-*"))
	for _, f := range old {
		os.Remove(f)
	}
}

// unpack makes dst match src file by file, so it works while Chrome or Explorer has the folder open. The manifest goes
// last: its version tells the running extension to reload, and by then everything else is in place.
func unpack(src fs.FS, dst string) error {
	want := map[string]bool{}
	write := func(name string) error {
		b, err := fs.ReadFile(src, name)
		if err != nil {
			return err
		}
		to := filepath.Join(dst, filepath.FromSlash(name))
		want[strings.ToLower(to)] = true
		if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
			return err
		}
		return writeAtomic(to, b)
	}
	err := fs.WalkDir(src, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || name == "manifest.json" {
			return err
		}
		return write(name)
	})
	if err != nil {
		return err
	}
	if err := write("manifest.json"); err != nil {
		return err
	}
	var dirs []string
	err = filepath.WalkDir(dst, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			dirs = append(dirs, p)
		} else if !want[strings.ToLower(p)] {
			return os.Remove(p)
		}
		return nil
	})
	for i := len(dirs) - 1; i > 0; i-- {
		os.Remove(dirs[i]) // only succeeds on folders that are now empty
	}
	return err
}

func setValues(path string, values map[string]any) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, path, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	for name, v := range values {
		switch v := v.(type) {
		case string:
			err = k.SetStringValue(name, v)
		case int:
			err = k.SetDWordValue(name, uint32(v))
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func register(dir, exe, extensionID string) error {
	manifest := filepath.Join(dir, hostName+".json")
	b, err := json.MarshalIndent(map[string]any{
		"name":            hostName,
		"description":     "Sesame",
		"path":            exe,
		"type":            "stdio",
		"allowed_origins": []string{"chrome-extension://" + extensionID + "/"},
	}, "", "  ")
	if err != nil {
		return err
	}
	if err := writeAtomic(manifest, b); err != nil {
		return err
	}
	for _, k := range hostKeys {
		if err := setValues(k, map[string]any{"": manifest}); err != nil {
			return err
		}
	}
	size := 0
	if st, err := os.Stat(exe); err == nil {
		size = int(st.Size() / 1024)
	}
	return setValues(uninstallKey, map[string]any{
		"DisplayName":          "Sesame",
		"DisplayVersion":       version,
		"DisplayIcon":          exe,
		"Publisher":            "Sesame",
		"InstallLocation":      dir,
		"UninstallString":      `"` + exe + `" --uninstall`,
		"QuietUninstallString": `"` + exe + `" --uninstall --quiet`,
		"EstimatedSize":        size,
		"NoModify":             1,
		"NoRepair":             1,
	})
}

func guideURL(ext string) string {
	u := url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(ext) + "/guide/index.html",
		RawQuery: "path=" + strings.ReplaceAll(url.QueryEscape(ext), "+", "%20")}
	return u.String()
}

// openGuide starts Chrome itself, or Edge without it. Opening the file through Windows would drop the ?path= part.
func openGuide(ext string) error {
	guide := guideURL(ext)
	for _, name := range []string{"chrome.exe", "msedge.exe"} {
		for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
			k, err := registry.OpenKey(root, `Software\Microsoft\Windows\CurrentVersion\App Paths\`+name, registry.QUERY_VALUE)
			if err != nil {
				continue
			}
			exe, _, err := k.GetStringValue("")
			k.Close()
			if err == nil && exec.Command(strings.Trim(exe, `"`), guide).Start() == nil {
				return nil
			}
		}
	}
	verb, _ := windows.UTF16PtrFromString("open")
	file, err := windows.UTF16PtrFromString(guide)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, file, nil, nil, windows.SW_SHOWNORMAL)
}

func remove(dir string, quiet bool) int {
	forget := false
	if !quiet {
		switch say("Sesame will be removed from this PC.\n\nDelete your saved logins as well? Choose No to keep them in case you install Sesame again.", windows.MB_YESNOCANCEL|windows.MB_ICONQUESTION|windows.MB_DEFBUTTON2) {
		case idYes:
			forget = true
		case idNo:
		default:
			return 0
		}
	}
	// Registry first, so Chrome can't start the helper again.
	for _, k := range append(hostKeys[:len(hostKeys):len(hostKeys)], uninstallKey) {
		registry.DeleteKey(registry.CURRENT_USER, k)
	}
	stopHelpers(dir)
	removeShortcuts()
	err := os.RemoveAll(filepath.Join(dir, "extension"))
	files := []string{hostName + ".json", "sesame.exe.new", "vault.lock", "update.lock", "pins.lock", "pins.json", "chrome.json", "sesame-update.exe", "vault.dat.tmp", "vault.bak.tmp"}
	if forget {
		files = append(files, "vault.dat", "vault.bak")
	}
	for _, f := range files {
		if e := os.Remove(filepath.Join(dir, f)); e != nil && !errors.Is(e, fs.ErrNotExist) && err == nil {
			err = e
		}
	}
	cleanOld(dir)

	if err != nil {
		if quiet {
			fmt.Fprintln(os.Stderr, err)
		} else {
			say("Some of Sesame's files couldn't be deleted.\n\n"+err.Error()+"\n\nClose Chrome, then delete this folder yourself:\n"+dir, windows.MB_ICONERROR)
		}
	} else if !quiet {
		text := "Sesame is removed. Your saved logins are still in " + dir + "."
		if forget {
			text = "Sesame and your saved logins are removed."
		}
		say(text+"\n\nOne thing left: in Chrome, open chrome://extensions and click Remove under Sesame.", windows.MB_ICONINFORMATION)
	}
	// A running exe can't delete itself, so a hidden prompt does it a moment after this one ends. Names are relative
	// so nothing in the path needs escaping. rd only removes an empty folder, so a kept vault stays.
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"))
	cmd.Dir = filepath.Dir(dir)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW,
		CmdLine: `cmd.exe /d /c "ping -n 3 127.0.0.1 >nul & del /q Sesame\sesame.exe & rd Sesame"`}
	cmd.Start()
	if err != nil {
		return 1
	}
	return 0
}

// stopHelpers ends the helpers Chrome still has running from dir. The vault is replaced atomically, so this can't damage it.
func stopHelpers(dir string) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return
	}
	defer windows.CloseHandle(snap)
	e := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		if e.ProcessID == uint32(os.Getpid()) || !strings.HasPrefix(strings.ToLower(windows.UTF16ToString(e.ExeFile[:])), "sesame.exe") {
			continue
		}
		p, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, e.ProcessID)
		if err != nil {
			continue
		}
		buf := make([]uint16, windows.MAX_LONG_PATH)
		n := uint32(len(buf))
		if windows.QueryFullProcessImageName(p, 0, &buf[0], &n) == nil &&
			strings.EqualFold(filepath.Dir(windows.UTF16ToString(buf[:n])), dir) {
			windows.TerminateProcess(p, 0)
			windows.WaitForSingleObject(p, 5000)
		}
		windows.CloseHandle(p)
	}
}
