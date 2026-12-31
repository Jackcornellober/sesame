//go:build !windows

package main

// Only for tests: everything lives in SESAME_HOME, encrypted with a key kept in a file beside it.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

func dataDir() string {
	d := os.Getenv("SESAME_HOME")
	if d == "" {
		os.Stderr.WriteString("Set SESAME_HOME to a folder first.\n")
		os.Exit(2)
	}
	return d
}

func downloadsDir() (string, error) { return filepath.Join(dataDir(), "Downloads"), nil }

func lockFile(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	for {
		if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != syscall.EINTR {
			break
		}
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return func() { f.Close() }, nil
}

func testKey(dir string) (cipher.AEAD, error) {
	path := filepath.Join(dir, "vault.key")
	key, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		key = make([]byte, 32)
		rand.Read(key)
		err = os.WriteFile(path, key, 0o600)
	}
	if err != nil {
		return nil, err
	}
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(b)
}

func protect(dir string, b []byte) ([]byte, error) {
	g, err := testKey(dir)
	if err != nil {
		return nil, err
	}
	return g.Seal(nil, nil, b, nil), nil
}

func unprotect(dir string, b []byte) ([]byte, error) {
	g, err := testKey(dir)
	if err != nil {
		return nil, err
	}
	return g.Open(nil, nil, b, nil)
}

func cleanOld(string) {}

func init() {
	if k := os.Getenv("SESAME_UPDATE_KEY"); k != "" {
		updateKey = k
	}
}

// Chrome is only started on Windows. Tests can pretend, and then see what was asked for.
func canLaunch() bool { return os.Getenv("SESAME_TEST_CAN_LAUNCH") != "" }

func chromeHas(dir, flag string) bool { return os.Getenv("SESAME_TEST_PINS_ACTIVE") != "" }

func restartChrome(dir string) error {
	if !canLaunch() {
		return fail("unsupported", "Chrome can only be restarted on Windows.")
	}
	return os.WriteFile(filepath.Join(dir, "restart-asked"), []byte(pinFlag(loadPins(dir))), 0o600)
}

func launchChrome(dir string, args []string) int { return 2 }

func runQuiet(file string) error { return exec.Command(file, "--quiet").Run() }

func setup(uninstall, quiet bool) int {
	os.Stderr.WriteString("Setup only works on Windows.\n")
	return 2
}
