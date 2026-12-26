package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// updateKey is the public half of the key every release is signed with. The private half is never in the source.
var updateKey = "N/16toV7Z/CwEou7/60fsF9mHrf5hlI7ma6O7oyJmxE="

const signContext = "sesame-update-1\n" // so a signature can't be reused for anything else

type release struct {
	Version string `json:"version"`
	File    string `json:"file"`
	Size    int    `json:"size"`
	SHA256  string `json:"sha256"`
	Notes   string `json:"notes"`
}

// update installs a release that the extension has downloaded. The helper itself never uses the network. It trusts
// nothing about the download: the release note must be signed, newer than what is here, and match the program exactly.
func (s store) update(note string, program []byte) (reply, error) {
	bad := func(msg string) (reply, error) { return nil, fail("bad_update", msg) }
	var env struct {
		Payload []byte `json:"payload"`
		Sig     []byte `json:"sig"`
	}
	key, err := base64.StdEncoding.DecodeString(updateKey)
	if err != nil || len(key) != ed25519.PublicKeySize || json.Unmarshal([]byte(note), &env) != nil ||
		!ed25519.Verify(key, append([]byte(signContext), env.Payload...), env.Sig) {
		return bad("The update isn't signed by Sesame, so it wasn't installed.")
	}
	var r release
	if json.Unmarshal(env.Payload, &r) != nil || versionNumbers(r.Version) == nil {
		return bad("The update's description can't be read.")
	}
	sum := sha256.Sum256(program)
	if len(program) != r.Size || hex.EncodeToString(sum[:]) != r.SHA256 {
		return bad("The update didn't arrive whole. It will be downloaded again.")
	}

	unlock, err := lockFile(filepath.Join(s.dir, "update.lock"))
	if err != nil {
		return nil, err
	}
	defer unlock()
	installed := installedVersion(s.dir)
	if installed == r.Version {
		return reply{"version": r.Version}, nil // another Chrome profile was first
	}
	if !newer(r.Version, version) || (installed != "" && !newer(r.Version, installed)) {
		return bad("That update isn't newer than this version.")
	}
	file := filepath.Join(s.dir, "sesame-update.exe")
	if err := os.WriteFile(file, program, 0o700); err != nil {
		return nil, err
	}
	defer os.Remove(file)
	if err := runQuiet(file); err != nil {
		return nil, fail("bad_update", "The update couldn't be installed: "+err.Error())
	}
	if got := installedVersion(s.dir); got != r.Version {
		return bad("The update ran, but version " + r.Version + " isn't in place.")
	}
	return reply{"version": r.Version}, nil
}

func versionNumbers(v string) []int {
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return nil
	}
	out := make([]int, 3)
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return nil
		}
		out[i] = n
	}
	return out
}

func newer(a, b string) bool {
	x, y := versionNumbers(a), versionNumbers(b)
	if x == nil || y == nil {
		return x != nil
	}
	for i := range x {
		if x[i] != y[i] {
			return x[i] > y[i]
		}
	}
	return false
}
