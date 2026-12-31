package main

// Starting Chrome with the keys of remembered devices, from the "Chrome with Sesame" shortcut.

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const shortcutName = "Chrome with Sesame.lnk"

func canLaunch() bool { _, err := chromeExe(); return err == nil }

func appPath(name string) (string, error) {
	for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
		k, err := registry.OpenKey(root, `Software\Microsoft\Windows\CurrentVersion\App Paths\`+name, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		exe, _, err := k.GetStringValue("")
		k.Close()
		if exe = strings.Trim(exe, `"`); err == nil && exe != "" {
			return exe, nil
		}
	}
	return "", errors.New(name + " isn't installed")
}

func chromeExe() (string, error) { return appPath("chrome.exe") }

// What the Chrome that Sesame started was given. Chrome reads the list only when it starts.
type chromeRecord struct {
	PID  uint32 `json:"pid"`
	Flag string `json:"flag"`
}

func readRecord(dir string) (r chromeRecord) {
	if b, err := os.ReadFile(filepath.Join(dir, "chrome.json")); err == nil {
		json.Unmarshal(b, &r)
	}
	return r
}

func processes() []windows.ProcessEntry32 {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snap)
	var out []windows.ProcessEntry32
	e := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		out = append(out, e)
	}
	return out
}

func isChrome(e windows.ProcessEntry32) bool {
	return strings.EqualFold(windows.UTF16ToString(e.ExeFile[:]), "chrome.exe")
}

func chromePIDs() (out []uint32) {
	for _, e := range processes() {
		if isChrome(e) {
			out = append(out, e.ProcessID)
		}
	}
	return out
}

// chromeHas says whether the Chrome above this helper was started by Sesame with exactly this list.
func chromeHas(dir, flag string) bool {
	rec := readRecord(dir)
	if rec.PID == 0 || rec.Flag != flag {
		return false
	}
	all := processes()
	// Chrome starts a helper through cmd.exe, so the browser is a few steps up.
	for pid, i := uint32(os.Getpid()), 0; i < 6; i++ {
		at := slices.IndexFunc(all, func(e windows.ProcessEntry32) bool { return e.ProcessID == pid })
		if at < 0 {
			return false
		}
		if pid == rec.PID && isChrome(all[at]) {
			return true
		}
		pid = all[at].ParentProcessID
	}
	return false
}

var postMessage = windows.NewLazySystemDLL("user32.dll").NewProc("PostMessageW")

// closeChrome asks every Chrome window to close, as the X button does, then ends what is left running in the background.
func closeChrome() {
	pids := chromePIDs()
	cb := syscall.NewCallback(func(h windows.HWND, _ uintptr) uintptr {
		var pid uint32
		windows.GetWindowThreadProcessId(h, &pid)
		if slices.Contains(pids, pid) && windows.IsWindowVisible(h) {
			postMessage.Call(uintptr(h), 0x0010 /* WM_CLOSE */, 0, 0)
		}
		return 1
	})
	windows.EnumWindows(cb, nil)
	for i := 0; i < 80 && len(chromePIDs()) > 0; i++ {
		time.Sleep(100 * time.Millisecond)
	}
	for _, pid := range chromePIDs() {
		if p, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, pid); err == nil {
			windows.TerminateProcess(p, 0)
			windows.WaitForSingleObject(p, 3000)
			windows.CloseHandle(p)
		}
	}
}

func launchChrome(dir string, args []string) int {
	exe, err := chromeExe()
	if err != nil {
		say("Sesame couldn't find Google Chrome on this PC.", windows.MB_ICONERROR)
		return 1
	}
	flag := pinFlag(loadPins(dir))
	var pass []string // addresses and the like go on to Chrome
	for _, a := range args {
		if a != "--chrome" && a != "--restart" {
			pass = append(pass, a)
		}
	}
	running := chromePIDs()
	rec := readRecord(dir)
	current := flag == "" || (rec.Flag == flag && slices.Contains(running, rec.PID))
	if len(running) > 0 && !current {
		if !slices.Contains(args, "--restart") && say("Chrome is running without the keys of your devices, so it still warns about their certificates.\n\nRestart Chrome now? Your tabs come back. Text you were typing in a page may be lost.", windows.MB_YESNO|windows.MB_ICONQUESTION) != idYes {
			return start(exe, pass)
		}
		closeChrome()
		running, pass = nil, append(pass, "--restore-last-session")
	}
	if len(running) > 0 {
		return start(exe, pass) // a new window in the Chrome that is running
	}
	if flag != "" {
		// Chrome only takes the list together with the profile folder, which is named here as the usual one.
		local, _ := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
		pass = append([]string{"--user-data-dir=" + filepath.Join(local, "Google", "Chrome", "User Data"), "--ignore-certificate-errors-spki-list=" + flag}, pass...)
	}
	cmd := exec.Command(exe, pass...)
	if err := cmd.Start(); err != nil {
		say("Chrome couldn't be started.\n\n"+err.Error(), windows.MB_ICONERROR)
		return 1
	}
	b, _ := json.Marshal(chromeRecord{PID: uint32(cmd.Process.Pid), Flag: flag})
	writeAtomic(filepath.Join(dir, "chrome.json"), b)
	return 0
}

func start(exe string, args []string) int {
	if exec.Command(exe, args...).Start() != nil {
		return 1
	}
	return 0
}

// restartChrome is asked for from inside Chrome, so the work is handed to a process that outlives it.
func restartChrome(dir string) error {
	self := filepath.Join(dir, "sesame.exe")
	for _, flags := range []uint32{windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_BREAKAWAY_FROM_JOB, windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP} {
		cmd := exec.Command(self, "--chrome", "--restart")
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: flags}
		if cmd.Start() == nil {
			return nil
		}
	}
	return fail("io", "Chrome couldn't be restarted. Close it and open it with the Chrome with Sesame shortcut.")
}

// ---- the shortcut --------------------------------------------------------------------------------------------

var coCreateInstance = windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance")

// method calls a COM method by its place in the interface.
func method(obj unsafe.Pointer, index int, args ...uintptr) error {
	table := *(**[32]uintptr)(obj)
	hr, _, _ := syscall.SyscallN(table[index], append([]uintptr{uintptr(obj)}, args...)...)
	if int32(hr) < 0 {
		return syscall.Errno(hr)
	}
	return nil
}

func makeShortcut(lnk, target, args, icon, about string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != windows.ERROR_SUCCESS && err != syscall.Errno(1) /* already initialised */ {
		return err
	}
	defer windows.CoUninitialize()
	guid := func(a uint32) windows.GUID {
		return windows.GUID{Data1: a, Data4: [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
	}
	shellLink, iShellLink, iPersistFile := guid(0x00021401), guid(0x000214F9), guid(0x0000010B)
	var link, file unsafe.Pointer
	if hr, _, _ := coCreateInstance.Call(uintptr(unsafe.Pointer(&shellLink)), 0, 1 /* in this process */, uintptr(unsafe.Pointer(&iShellLink)), uintptr(unsafe.Pointer(&link))); int32(hr) < 0 {
		return syscall.Errno(hr)
	}
	defer method(link, 2) // Release
	str := func(s string) uintptr { p, _ := windows.UTF16PtrFromString(s); return uintptr(unsafe.Pointer(p)) }
	// IShellLinkW: SetPath 20, SetArguments 11, SetIconLocation 17, SetDescription 7, SetWorkingDirectory 9
	for _, step := range []func() error{
		func() error { return method(link, 20, str(target)) },
		func() error { return method(link, 11, str(args)) },
		func() error { return method(link, 17, str(icon), 0) },
		func() error { return method(link, 7, str(about)) },
		func() error { return method(link, 9, str(filepath.Dir(target))) },
		func() error {
			return method(link, 0, uintptr(unsafe.Pointer(&iPersistFile)), uintptr(unsafe.Pointer(&file)))
		}, // QueryInterface
	} {
		if err := step(); err != nil {
			return err
		}
	}
	defer method(file, 2)
	return method(file, 6, str(lnk), 1) // IPersistFile::Save
}

func shortcutPlaces() (out []string) {
	for _, id := range []*windows.KNOWNFOLDERID{windows.FOLDERID_Desktop, windows.FOLDERID_Programs} {
		if d, err := windows.KnownFolderPath(id, 0); err == nil {
			out = append(out, filepath.Join(d, shortcutName))
		}
	}
	return out
}

// addShortcuts puts "Chrome with Sesame" on the desktop and in the Start menu. Without Chrome there is nothing to start.
func addShortcuts(exe string) {
	chrome, err := chromeExe()
	if err != nil {
		return
	}
	for _, lnk := range shortcutPlaces() {
		makeShortcut(lnk, exe, "--chrome", chrome, "Chrome, without certificate warnings for the devices Sesame remembers")
	}
}

func removeShortcuts() {
	for _, lnk := range shortcutPlaces() {
		os.Remove(lnk)
	}
}
