// A stand-in for chrome.exe in the wine test: notes how it was started, optionally starts the helper the way Chrome
// does (through cmd.exe), and then stays around like a browser.
package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

func main() {
	dir := filepath.Dir(os.Args[0])
	b, _ := json.Marshal(os.Args[1:])
	os.WriteFile(filepath.Join(dir, "started-"+strconv.Itoa(os.Getpid())+".json"), b, 0o600)
	if host, err := os.ReadFile(filepath.Join(dir, "host.txt")); err == nil {
		// cmd.exe /c "host" chrome-extension://x/ < request > reply
		cmd := exec.Command("cmd.exe", "/d", "/c", string(host), "chrome-extension://abc/", "--parent-window=0")
		in, _ := os.Open(filepath.Join(dir, "request.bin"))
		out, _ := os.Create(filepath.Join(dir, "reply.bin"))
		cmd.Stdin, cmd.Stdout = in, out
		cmd.Run()
		out.Close()
	}
	time.Sleep(90 * time.Second)
}
