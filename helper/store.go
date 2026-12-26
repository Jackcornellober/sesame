package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

const vaultFormat = 1

type vault struct {
	Format int     `json:"format"`
	Items  []*item `json:"items"`
}

type item struct {
	ID       string   `json:"id"`
	Type     string   `json:"type"`
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`
	Username string   `json:"username"`
	Sites    []string `json:"sites"`
	FormTo   []string `json:"formTo"`
	Auto     bool     `json:"auto"`
	Primary  bool     `json:"primary"`
	Note     string   `json:"note"`
	Created  int64    `json:"created"`
	Updated  int64    `json:"updated"`
	LastUsed int64    `json:"lastUsed"`
	Uses     int64    `json:"uses"`

	// Only ever in the encrypted file. view leaves these out.
	Password string `json:"password,omitempty"`
	TOTP     *totp  `json:"totp,omitempty"`
}

// view is an item as the extension sees it.
func (it *item) view() any {
	c := *it
	c.Password, c.TOTP = "", nil
	c.Sites = append([]string{}, it.Sites...) // [] rather than null
	c.FormTo = append([]string{}, it.FormTo...)
	return struct {
		item
		HasPassword bool `json:"hasPassword"`
		HasTOTP     bool `json:"hasTotp"`
	}{c, it.Password != "", it.TOTP != nil}
}

func (v *vault) find(id string) *item {
	for _, it := range v.Items {
		if it.ID == id {
			return it
		}
	}
	return nil
}

// store is the folder that holds the vault. Nothing is cached, because another Chrome profile's helper may have changed it.
type store struct{ dir string }

func (s store) path(name string) string { return filepath.Join(s.dir, name) }

// with runs fn on the current vault while holding the lock, and saves the vault if fn says it changed.
func (s store) with(fn func(*vault) (changed bool, err error)) error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	unlock, err := lockFile(s.path("vault.lock"))
	if err != nil {
		return err
	}
	defer unlock()

	raw, err := os.ReadFile(s.path("vault.dat"))
	if errors.Is(err, fs.ErrNotExist) {
		raw, err = os.ReadFile(s.path("vault.bak")) // vault.dat was lost, so carry on from the previous copy
		if errors.Is(err, fs.ErrNotExist) {
			raw, err = nil, nil
		}
	}
	if err != nil {
		return err
	}
	v := &vault{Format: vaultFormat}
	if raw != nil {
		plain, err := unprotect(s.dir, raw)
		if err != nil || json.Unmarshal(plain, v) != nil || v.Format < 1 {
			return fail("vault_unreadable", "Your saved logins can't be opened. The file is damaged or belongs to a different Windows login. Nothing was changed. The files are vault.dat and vault.bak in "+s.dir)
		}
		if v.Format > vaultFormat {
			return fail("vault_unreadable", "Your saved logins were written by a newer Sesame. Restart Chrome to use the new version.")
		}
	}
	changed, err := fn(v)
	if err != nil || !changed {
		return err
	}
	plain, err := json.Marshal(v)
	if err != nil {
		return err
	}
	sealed, err := protect(s.dir, plain)
	if err != nil {
		return err
	}
	if raw != nil {
		if err := writeAtomic(s.path("vault.bak"), raw); err != nil {
			return err
		}
	}
	return writeAtomic(s.path("vault.dat"), sealed)
}

func writeAtomic(path string, b []byte) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	// Antivirus and indexers sometimes hold a file open for a moment on Windows.
	for i := 0; err == nil; i++ {
		e := os.Rename(tmp, path)
		if e == nil {
			return nil
		}
		if i == 20 {
			err = e
		}
		time.Sleep(50 * time.Millisecond)
	}
	os.Remove(tmp)
	return err
}
