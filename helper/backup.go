package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/scrypt"
)

// A backup is the magic, a 16-byte salt, a 12-byte nonce, then the vault's JSON sealed with AES-256-GCM.
// The scrypt cost belongs to the format: change it and the magic together.
const backupMagic = "SESAME1\n"

const backupHead = len(backupMagic) + 16 + 12

func backupKey(passphrase string, salt []byte) (cipher.AEAD, error) {
	key, err := scrypt.Key([]byte(passphrase), salt, 1<<17, 8, 1, 32)
	if err != nil {
		return nil, err
	}
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(b)
}

func (s store) backup(passphrase string, at time.Time) (reply, error) {
	if utf8.RuneCountInString(passphrase) < 8 {
		return nil, fail("bad_passphrase", "Use a passphrase of at least 8 characters.")
	}
	var plain []byte
	err := s.with(func(v *vault) (_ bool, err error) {
		plain, err = json.Marshal(v)
		return false, err
	})
	if err != nil {
		return nil, err
	}
	head := make([]byte, backupHead)
	rand.Read(head[copy(head, backupMagic):])
	g, err := backupKey(passphrase, head[len(backupMagic):backupHead-12])
	if err != nil {
		return nil, err
	}
	sealed := g.Seal(head, head[backupHead-12:], plain, []byte(backupMagic))

	dir, err := downloadsDir()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	base := "Sesame backup " + at.Format("2006-01-02")
	for n := 1; ; n++ {
		path := filepath.Join(dir, base+".sesame")
		if n > 1 {
			path = filepath.Join(dir, fmt.Sprintf("%s (%d).sesame", base, n))
		}
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		_, err = f.Write(sealed)
		if err == nil {
			err = f.Sync()
		}
		if e := f.Close(); err == nil {
			err = e
		}
		if err != nil {
			os.Remove(path)
			return nil, err
		}
		return reply{"path": path}, nil
	}
}

func (s store) restore(data []byte, passphrase string) (reply, error) {
	if len(data) < backupHead || string(data[:len(backupMagic)]) != backupMagic {
		return nil, fail("bad_request", "That file isn't a Sesame backup.")
	}
	g, err := backupKey(passphrase, data[len(backupMagic):backupHead-12])
	if err != nil {
		return nil, err
	}
	plain, err := g.Open(nil, data[backupHead-12:backupHead], data[backupHead:], []byte(backupMagic))
	if err != nil {
		return nil, fail("bad_passphrase", "That passphrase doesn't open this backup.")
	}
	var in vault
	if json.Unmarshal(plain, &in) != nil || in.Format != vaultFormat {
		return nil, fail("bad_request", "This backup was made by a newer Sesame. Update Sesame, then try again.")
	}
	added, updated, skipped := 0, 0, 0
	err = s.with(func(v *vault) (bool, error) {
		for _, n := range in.Items {
			old := v.find(n.ID)
			if old == nil {
				if i := slices.IndexFunc(v.Items, n.sameLogin); i >= 0 {
					old = v.Items[i]
				}
			}
			switch {
			case old == nil:
				v.Items = append(v.Items, n)
				added++
			case n.Updated > old.Updated:
				if n.ID != old.ID { // two separate records of one login: keep every address
					n.ID = old.ID
					for _, s := range old.Sites {
						if !slices.Contains(n.Sites, s) {
							n.Sites = append(n.Sites, s)
						}
					}
				}
				n.LastUsed, n.Uses = max(n.LastUsed, old.LastUsed), max(n.Uses, old.Uses)
				*old = *n
				n = old
				updated++
			default:
				skipped++
				continue
			}
			if n.Primary {
				// The more recently edited item keeps the site.
				if slices.ContainsFunc(v.Items, func(o *item) bool {
					return o != n && o.Primary && o.Updated >= n.Updated && overlaps(o, n)
				}) {
					n.Primary = false
				} else {
					v.clearPrimary(n)
				}
			}
		}
		return added+updated > 0, nil
	})
	return reply{"added": added, "updated": updated, "skipped": skipped}, err
}

func (a *item) sameLogin(b *item) bool {
	if a.Type != b.Type || !sameUser(a.Username, b.Username) {
		return false
	}
	if a.Type == "key" {
		return a.Name == b.Name
	}
	return slices.ContainsFunc(a.Sites, func(s string) bool { return slices.Contains(b.Sites, s) })
}
