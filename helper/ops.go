package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const maxNote = 4000 // keeps the list reply well under Chrome's 1 MB

func newID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func now() int64 { return time.Now().UnixMilli() }

func notFound() error { return fail("not_found", "That login isn't saved any more.") }

func (s store) hello() (reply, error) {
	res := reply{"version": version, "installed": installedVersion(s.dir), "platform": runtime.GOOS, "count": 0}
	err := s.with(func(v *vault) (bool, error) {
		res["count"] = len(v.Items)
		return false, nil
	})
	if err != nil {
		// Still say hello, so the extension can update itself. Every other op reports the problem in full.
		res["problem"] = err.Error()
	}
	return res, nil
}

func installedVersion(dir string) string {
	var m struct{ Version string }
	b, err := os.ReadFile(filepath.Join(dir, "extension", "manifest.json"))
	if err != nil || json.Unmarshal(b, &m) != nil {
		return ""
	}
	return m.Version
}

func (s store) list() (reply, error) {
	items := []any{}
	err := s.with(func(v *vault) (bool, error) {
		for _, it := range v.Items {
			items = append(items, it.view())
		}
		return false, nil
	})
	return reply{"items": items}, err
}

// change is the item in a put. Fields left out are nil and keep their stored value.
type change struct {
	ID       string    `json:"id"`
	Type     *string   `json:"type"`
	Name     *string   `json:"name"`
	Kind     *string   `json:"kind"`
	Username *string   `json:"username"`
	Sites    *[]string `json:"sites"`
	FormTo   *[]string `json:"formTo"`
	Auto     *bool     `json:"auto"`
	Primary  *bool     `json:"primary"`
	Note     *string   `json:"note"`
	Password *string   `json:"password"`
	TOTP     *string   `json:"totp"`
}

func set[T any](dst *T, src *T) {
	if src != nil {
		*dst = *src
	}
}

func (c *change) apply(it *item) error {
	set(&it.Type, c.Type)
	set(&it.Name, c.Name)
	set(&it.Kind, c.Kind)
	set(&it.Username, c.Username)
	set(&it.Auto, c.Auto)
	set(&it.Primary, c.Primary)
	set(&it.Note, c.Note)
	set(&it.Password, c.Password)
	var err error
	if c.Sites != nil {
		if it.Sites, err = origins(*c.Sites); err != nil {
			return err
		}
	}
	if c.FormTo != nil {
		if it.FormTo, err = origins(*c.FormTo); err != nil {
			return err
		}
	}
	if c.TOTP != nil {
		it.TOTP = nil
		if strings.TrimSpace(*c.TOTP) != "" {
			if it.TOTP, err = parseTOTP(*c.TOTP); err != nil {
				return err
			}
		}
	}
	if it.Type != "site" && it.Type != "key" {
		return fail("bad_request", "A saved login must be of type site or key.")
	}
	if it.Type == "site" && len(it.Sites) == 0 {
		return fail("bad_request", "Add the address of the site this login is for.")
	}
	if utf8.RuneCountInString(it.Note) > maxNote {
		return fail("bad_request", "That note is too long. Keep it under 4,000 characters.")
	}
	if it.Name == "" && len(it.Sites) > 0 {
		it.Name = hostOf(it.Sites[0])
	}
	return nil
}

func (s store) put(c *change) (reply, error) {
	if c == nil {
		return nil, fail("bad_request", "There was nothing to save.")
	}
	var out any
	err := s.with(func(v *vault) (bool, error) {
		t := now()
		it := &item{ID: newID(), Type: "site", Auto: true, Created: t}
		if c.ID != "" {
			if it = v.find(c.ID); it == nil {
				return false, notFound()
			}
		} else {
			v.Items = append(v.Items, it)
		}
		if err := c.apply(it); err != nil {
			return false, err // v is thrown away, so a half-applied change is never saved
		}
		it.Updated = t
		if it.Primary {
			v.clearPrimary(it)
		}
		out = it.view()
		return true, nil
	})
	return reply{"item": out}, err
}

// clearPrimary leaves it as the only primary item on each of its sites.
func (v *vault) clearPrimary(it *item) {
	for _, o := range v.Items {
		if o != it && o.Primary && overlaps(o, it) {
			o.Primary = false
		}
	}
}

func overlaps(a, b *item) bool {
	return slices.ContainsFunc(a.Sites, func(s string) bool { return covers(b.Sites, s) }) ||
		slices.ContainsFunc(b.Sites, func(s string) bool { return covers(a.Sites, s) })
}

func (s store) delete(ids []string) (reply, error) {
	n := 0
	err := s.with(func(v *vault) (bool, error) {
		before := len(v.Items)
		v.Items = slices.DeleteFunc(v.Items, func(it *item) bool { return slices.Contains(ids, it.ID) })
		n = before - len(v.Items)
		return n > 0, nil
	})
	return reply{"deleted": n}, err
}

// forSite finds an item and checks that it may be used on site.
func (v *vault) forSite(id, site string) (*item, error) {
	it := v.find(id)
	if it == nil {
		return nil, notFound()
	}
	o, err := origin(site)
	ok := err == nil
	if ok && it.Type == "key" {
		ok = slices.ContainsFunc(v.Items, func(x *item) bool { return x.Type == "site" && covers(x.Sites, o) })
	} else if ok {
		ok = covers(it.Sites, o)
	}
	if !ok {
		return nil, fail("wrong_site", "That login isn't saved for this site, so it wasn't used.")
	}
	return it, nil
}

func (s store) secret(id, site string) (res reply, err error) {
	err = s.with(func(v *vault) (bool, error) {
		it, err := v.forSite(id, site)
		if err == nil {
			res = reply{"username": it.Username, "password": it.Password}
		}
		return false, err
	})
	return
}

func (s store) totp(id, site string, at time.Time) (res reply, err error) {
	err = s.with(func(v *vault) (bool, error) {
		it, err := v.forSite(id, site)
		if err != nil {
			return false, err
		}
		if it.TOTP == nil {
			return false, fail("not_found", "That login has no one-time code set up.")
		}
		code, left, err := it.TOTP.code(at)
		res = reply{"code": code, "remaining": left}
		return false, err
	})
	return
}

func (s store) reveal(id string) (res reply, err error) {
	err = s.with(func(v *vault) (bool, error) {
		it := v.find(id)
		if it == nil {
			return false, notFound()
		}
		res = reply{"password": it.Password}
		return false, nil
	})
	return
}

func sameUser(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

func (s store) match(site, username, password string) (reply, error) {
	o, err := origin(site)
	if err != nil {
		return nil, err
	}
	res := reply{"status": "new"}
	err = s.with(func(v *vault) (bool, error) {
		var here, found []*item
		for _, it := range v.Items {
			if it.Type == "site" && covers(it.Sites, o) {
				here = append(here, it)
				if sameUser(it.Username, username) {
					found = append(found, it)
				}
			}
		}
		if len(found) == 0 && strings.TrimSpace(username) == "" && len(here) == 1 {
			found = here
		}
		if len(found) == 0 {
			return false, nil
		}
		// The same name can be saved for both http and https. One that already fits wins, then the exact address.
		best, status := found[0], "changed"
		for _, it := range found {
			if slices.Contains(it.Sites, o) {
				best = it
				break
			}
		}
		for _, it := range found {
			if it.Password == password {
				best, status = it, "known"
				break
			}
		}
		res["status"], res["itemId"] = status, best.ID
		return false, nil
	})
	return res, err
}

func (s store) used(id string, at int64) (res reply, err error) {
	err = s.with(func(v *vault) (bool, error) {
		it := v.find(id)
		if it == nil {
			return false, notFound()
		}
		if at <= 0 {
			at = now()
		}
		it.LastUsed = at
		it.Uses++
		res = reply{"item": it.view()}
		return true, nil
	})
	return
}

type importItem struct {
	Name     string `json:"name"`
	Site     string `json:"site"`
	Username string `json:"username"`
	Password string `json:"password"`
	Note     string `json:"note"`
	Kind     string `json:"kind"`
}

func (s store) importAll(in []importItem) (reply, error) {
	added, updated, skipped := 0, 0, 0
	err := s.with(func(v *vault) (bool, error) {
		t := now()
		for _, n := range in {
			o, err := origin(n.Site)
			if err != nil || n.Password == "" { // e.g. Chrome's android:// entries
				skipped++
				continue
			}
			var exact *item
			known := false
			for _, it := range v.Items {
				if it.Type != "site" || !sameUser(it.Username, n.Username) {
					continue
				}
				if exact == nil && slices.Contains(it.Sites, o) {
					exact = it
				}
				known = known || it.Password == n.Password && covers(it.Sites, o)
			}
			switch {
			case known:
				skipped++
			case exact != nil:
				exact.Password, exact.Updated = n.Password, t
				updated++
			default:
				if n.Name == "" {
					n.Name = hostOf(o)
				}
				if r := []rune(n.Note); len(r) > maxNote {
					n.Note = string(r[:maxNote])
				}
				v.Items = append(v.Items, &item{ID: newID(), Type: "site", Name: n.Name, Kind: n.Kind, Username: n.Username,
					Sites: []string{o}, Auto: true, Note: n.Note, Created: t, Updated: t, Password: n.Password})
				added++
			}
		}
		return added+updated > 0, nil
	})
	return reply{"added": added, "updated": updated, "skipped": skipped}, err
}
