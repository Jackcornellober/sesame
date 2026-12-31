package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// The test binary doubles as the helper, so tests can run several real processes.
func TestMain(m *testing.M) {
	if os.Getenv("SESAME_AS_HOST") != "" {
		os.Args = []string{"sesame", "chrome-extension://test/", "--parent-window=0"}
		main()
		return
	}
	os.Exit(m.Run())
}

type obj = map[string]any

func call(t *testing.T, s store, op string, args obj) obj {
	t.Helper()
	req := obj{"id": 7, "op": op}
	for k, v := range args {
		req[k] = v
	}
	b, _ := json.Marshal(req)
	var res obj
	if err := json.Unmarshal(answer(s, b), &res); err != nil {
		t.Fatal(err)
	}
	if res["id"] != 7.0 {
		t.Fatalf("reply id %v", res["id"])
	}
	return res
}

func good(t *testing.T, s store, op string, args obj) obj {
	t.Helper()
	r := call(t, s, op, args)
	if r["ok"] != true {
		t.Fatalf("%s: %v %v", op, r["error"], r["message"])
	}
	return r
}

func refused(t *testing.T, s store, code, op string, args obj) {
	t.Helper()
	if r := call(t, s, op, args); r["ok"] != false || r["error"] != code || r["message"] == "" {
		t.Fatalf("%s: got %v, want error %s", op, r, code)
	}
}

func put(t *testing.T, s store, it obj) obj {
	t.Helper()
	return good(t, s, "put", obj{"item": it})["item"].(obj)
}

func items(t *testing.T, s store) []any { return good(t, s, "list", nil)["items"].([]any) }

func login(name, site, user, pass string) obj {
	return obj{"name": name, "sites": []string{site}, "username": user, "password": pass}
}

func TestPut(t *testing.T) {
	s := store{t.TempDir()}
	a := put(t, s, login("Phone", "HTTP://Phone:80/login?x=1", "admin", "hunter2"))
	if a["type"] != "site" || a["auto"] != true || a["hasPassword"] != true || a["hasTotp"] != false || a["sites"].([]any)[0] != "http://phone" {
		t.Fatal(a)
	}
	if a["formTo"] == nil {
		t.Fatal("formTo should be []")
	}
	id := a["id"]
	b := put(t, s, obj{"id": id, "name": "Desk phone", "auto": false})
	if b["name"] != "Desk phone" || b["auto"] != false || b["username"] != "admin" || b["created"] != a["created"] {
		t.Fatal(b)
	}
	if r := good(t, s, "reveal", obj{"itemId": id}); r["password"] != "hunter2" {
		t.Fatal("password was lost")
	}
	if raw, _ := json.Marshal(items(t, s)); strings.Contains(string(raw), "hunter2") {
		t.Fatal("list leaks a password")
	}
	if raw, _ := os.ReadFile(s.path("vault.dat")); bytes.Contains(raw, []byte("hunter2")) || bytes.Contains(raw, []byte("admin")) {
		t.Fatal("vault is not encrypted")
	}
	refused(t, s, "not_found", "put", obj{"item": obj{"id": "nope", "name": "x"}})
	refused(t, s, "bad_request", "put", obj{"item": obj{"name": "no site"}})
	refused(t, s, "bad_request", "put", obj{"item": login("x", "javascript:alert(1)", "", "")})
	refused(t, s, "bad_request", "put", obj{"item": obj{"id": id, "name": "half", "totp": "not base32!"}})
	refused(t, s, "bad_request", "put", nil)
	refused(t, s, "bad_request", "put", obj{"item": "text"})
	refused(t, s, "unknown_op", "dance", nil)
	if items(t, s)[0].(obj)["name"] != "Desk phone" {
		t.Fatal("a refused put was saved")
	}
	good(t, s, "used", obj{"itemId": id, "at": 1234})
	if u := good(t, s, "used", obj{"itemId": id, "at": 5678})["item"].(obj); u["uses"] != 2.0 || u["lastUsed"] != 5678.0 {
		t.Fatal(u)
	}
	if h := good(t, s, "hello", nil); h["count"] != 1.0 || h["version"] != version || h["installed"] != "" {
		t.Fatal(h)
	}
	if good(t, s, "delete", obj{"ids": []any{id, "nope"}})["deleted"] != 1.0 || len(items(t, s)) != 0 {
		t.Fatal("delete")
	}
	refused(t, s, "not_found", "reveal", obj{"itemId": id})
}

func TestOrigin(t *testing.T) {
	for in, want := range map[string]string{
		"https://10.1.1.5/":              "https://10.1.1.5",
		"HTTPS://Example.COM:443/a?b#c":  "https://example.com",
		"http://phone:8080":              "http://phone:8080",
		"http://h:443":                   "http://h:443",
		"https://h:80":                   "https://h:80",
		"http://user:pw@h/":              "http://h",
		"http://[FE80::0:1]:80/":         "http://[fe80::1]",
		"http://[::1]:81":                "http://[::1]:81",
		"http://[::ffff:1.2.3.4]":        "http://[::ffff:102:304]",
		"chrome://settings":              "",
		"android://abc@com.x/":           "",
		"10.1.1.5":                       "",
		"https://":                       "",
		"https://h:99999":                "",
		"null":                           "",
		"https://a b/":                   "",
		"http://my_printer.local./admin": "http://my_printer.local.",
	} {
		got, err := origin(in)
		if got != want || (err != nil) != (want == "") {
			t.Errorf("%s: %q %v, want %q", in, got, err, want)
		}
	}
}

func TestSiteRule(t *testing.T) {
	s := store{t.TempDir()}
	h := put(t, s, login("H", "http://h", "u", "p"))["id"]
	hs := put(t, s, login("HS", "https://s", "u", "p"))["id"]
	port := put(t, s, login("Port", "http://p:8080", "u", "p"))["id"]
	key := put(t, s, obj{"type": "key", "name": "svc-scan", "username": "svc", "password": "k", "totp": "GEZDGNBV"})["id"]
	for _, c := range []struct {
		id   any
		site string
		ok   bool
	}{
		{h, "http://h", true}, {h, "https://h", true}, {h, "https://h:8443", false}, {h, "http://h:81", false},
		{h, "https://h.evil.com", false}, {h, "http://s", false},
		{hs, "https://s", true}, {hs, "http://s", false},
		{port, "http://p:8080", true}, {port, "https://p:8080", false}, {port, "https://p", false},
		{key, "http://h", true}, {key, "https://h", true}, {key, "http://elsewhere", false}, {key, "", false},
	} {
		if c.ok {
			good(t, s, "secret", obj{"itemId": c.id, "site": c.site})
		} else {
			refused(t, s, "wrong_site", "secret", obj{"itemId": c.id, "site": c.site})
			refused(t, s, "wrong_site", "totp", obj{"itemId": c.id, "site": c.site})
		}
	}
	good(t, s, "totp", obj{"itemId": key, "site": "http://h"})
	refused(t, s, "not_found", "totp", obj{"itemId": h, "site": "http://h"})
	refused(t, s, "not_found", "secret", obj{"itemId": "nope", "site": "http://h"})
}

func TestPrimary(t *testing.T) {
	s := store{t.TempDir()}
	mk := func(sites ...string) any {
		return put(t, s, obj{"name": "x", "sites": sites, "primary": true})["id"]
	}
	primaries := func() string {
		out := ""
		for _, i := range items(t, s) {
			if i.(obj)["primary"] == true {
				out += "1"
			} else {
				out += "0"
			}
		}
		return out
	}
	a := mk("http://a", "http://b")
	mk("http://c")
	if primaries() != "11" {
		t.Fatal(primaries())
	}
	mk("https://b") // http://b also covers https://b
	if primaries() != "011" {
		t.Fatal(primaries())
	}
	put(t, s, obj{"id": a, "primary": true})
	if primaries() != "110" {
		t.Fatal(primaries())
	}
	put(t, s, obj{"id": a, "sites": []string{"http://c"}}) // moving a primary item keeps the rule too
	if primaries() != "100" {
		t.Fatal(primaries())
	}
}

func TestMatch(t *testing.T) {
	s := store{t.TempDir()}
	id := put(t, s, login("A", "http://h", "Admin", "one"))["id"]
	check := func(site, user, pass, status string, want any) {
		t.Helper()
		r := good(t, s, "match", obj{"site": site, "username": user, "password": pass})
		if r["status"] != status || r["itemId"] != want {
			t.Fatalf("%s %s: %v", site, user, r)
		}
	}
	check("http://h", " admin ", "one", "known", id)
	check("https://h", "admin", "two", "changed", id)
	check("http://h", "other", "one", "new", nil)
	check("http://x", "admin", "one", "new", nil)
	check("http://h", "", "one", "known", id)
	check("http://h", "", "two", "changed", id)
	id2 := put(t, s, login("B", "https://h", "admin", "two"))["id"]
	check("https://h", "admin", "two", "known", id2)
	check("https://h", "admin", "one", "known", id)
	check("https://h", "admin", "three", "changed", id2)
	check("https://h", "", "one", "new", nil)
}

func TestImport(t *testing.T) {
	s := store{t.TempDir()}
	put(t, s, login("A", "http://h", "admin", "one"))
	r := good(t, s, "import", obj{"items": []obj{
		{"site": "http://h/login", "username": "Admin", "password": "one"},            // same
		{"site": "https://h", "username": "admin", "password": "one"},                 // covered by http://h
		{"site": "http://h", "username": "admin", "password": "two"},                  // changed
		{"site": "https://h", "username": "admin", "password": "three"},               // its own login
		{"site": "https://new:444/x", "username": "u", "password": "p", "note": "hi"}, // new
		{"site": "android://x@com.app/", "username": "u", "password": "p"},
		{"site": "https://empty", "username": "u", "password": ""},
	}})
	if r["added"] != 2.0 || r["updated"] != 1.0 || r["skipped"] != 4.0 {
		t.Fatal(r)
	}
	if n := items(t, s)[2].(obj); n["name"] != "new:444" || n["note"] != "hi" || n["auto"] != true {
		t.Fatal(n)
	}
}

func TestTOTPVectors(t *testing.T) { // RFC 6238 appendix B
	seed := "1234567890123456789012345678901234567890123456789012345678901234"
	for _, c := range []struct {
		alg  string
		n    int
		want []string
	}{
		{"SHA1", 20, []string{"94287082", "07081804", "14050471", "89005924", "69279037", "65353130"}},
		{"SHA256", 32, []string{"46119246", "68084774", "67062674", "91819424", "90698825", "77737706"}},
		{"SHA512", 64, []string{"90693936", "25091201", "99943326", "93441116", "38618901", "47863826"}},
	} {
		k := totp{[]byte(seed[:c.n]), c.alg, 8, 30}
		for i, at := range []int64{59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000} {
			if got, left, _ := k.code(time.Unix(at, 0)); got != c.want[i] || left != 30-at%30 {
				t.Errorf("%s at %d: %s (%d left), want %s", c.alg, at, got, left, c.want[i])
			}
		}
	}
}

func TestTOTPParse(t *testing.T) {
	a, err := parseTOTP(" gezd-gnbv gy3t qojq ")
	if err != nil || string(a.Secret) != "1234567890" || a.Digits != 6 || a.Period != 30 || a.Algorithm != "SHA1" {
		t.Fatal(a, err)
	}
	a, err = parseTOTP("otpauth://totp/Acme:me@x.com?secret=GEZDGNBV&issuer=Acme&algorithm=sha256&digits=8&period=60")
	if err != nil || string(a.Secret) != "12345" || a.Digits != 8 || a.Period != 60 || a.Algorithm != "SHA256" {
		t.Fatal(a, err)
	}
	for _, bad := range []string{"0189", "-", "otpauth://hotp/x?secret=GEZDGNBV", "otpauth://totp/x", "otpauth://totp/x?secret=GEZDGNBV&digits=99",
		"otpauth://totp/x?secret=GEZDGNBV&period=0", "otpauth://totp/x?secret=GEZDGNBV&algorithm=MD5"} {
		if _, err := parseTOTP(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	s := store{t.TempDir()}
	id := put(t, s, obj{"sites": []string{"http://h"}, "totp": "GEZDGNBV"})["id"]
	if put(t, s, obj{"id": id, "name": "n"})["hasTotp"] != true || put(t, s, obj{"id": id, "totp": ""})["hasTotp"] != false {
		t.Fatal("totp keep/remove")
	}
}

func TestBackup(t *testing.T) {
	a, b := store{t.TempDir()}, store{t.TempDir()}
	t.Setenv("SESAME_HOME", a.dir)
	shared := put(t, a, login("Shared", "http://s", "u", "old"))
	put(t, a, login("Same login", "http://t", "u", "from-a"))
	put(t, a, obj{"type": "key", "name": "svc", "username": "svc", "password": "k", "totp": "GEZDGNBV"})
	refused(t, a, "bad_passphrase", "backup", obj{"passphrase": "short"})
	p1 := good(t, a, "backup", obj{"passphrase": "correct horse"})["path"].(string)
	p2 := good(t, a, "backup", obj{"passphrase": "correct horse"})["path"].(string)
	want := "Sesame backup " + time.Now().Format("2006-01-02")
	if filepath.Base(p1) != want+".sesame" || filepath.Base(p2) != want+" (2).sesame" {
		t.Fatal(p1, p2)
	}
	raw, _ := os.ReadFile(p1)
	if bytes.Contains(raw, []byte("Shared")) {
		t.Fatal("backup is not encrypted")
	}
	data := base64.StdEncoding.EncodeToString(raw)
	refused(t, b, "bad_passphrase", "restore", obj{"data": data, "passphrase": "wrong horse"})
	refused(t, b, "bad_request", "restore", obj{"data": "aGVsbG8=", "passphrase": "correct horse"})
	refused(t, b, "bad_request", "restore", obj{"data": "%%%", "passphrase": "correct horse"})

	counts := func(s store, data string, add, upd, skip float64) {
		t.Helper()
		r := good(t, s, "restore", obj{"data": data, "passphrase": "correct horse"})
		if r["added"] != add || r["updated"] != upd || r["skipped"] != skip {
			t.Fatal(r)
		}
	}
	time.Sleep(2 * time.Millisecond)
	mine := put(t, b, login("Mine", "http://t", "U", "from-b")) // same site+username as in the backup, but newer
	counts(b, data, 2, 0, 1)
	counts(b, data, 0, 0, 3)
	if good(t, b, "reveal", obj{"itemId": mine["id"]})["password"] != "from-b" {
		t.Fatal("an older backup replaced a newer login")
	}
	put(t, b, obj{"id": shared["id"], "password": "new"})
	t.Setenv("SESAME_HOME", b.dir)
	raw, _ = os.ReadFile(good(t, b, "backup", obj{"passphrase": "correct horse"})["path"].(string))
	counts(a, base64.StdEncoding.EncodeToString(raw), 0, 2, 1)
	if good(t, a, "reveal", obj{"itemId": shared["id"]})["password"] != "new" || len(items(t, a)) != 3 {
		t.Fatal("newer login did not win")
	}
}

func TestUnreadableVault(t *testing.T) {
	s := store{t.TempDir()}
	put(t, s, login("A", "http://a", "u", "1"))
	put(t, s, login("B", "http://b", "u", "2"))
	full, _ := os.ReadFile(s.path("vault.dat"))
	for _, junk := range [][]byte{[]byte("junk"), {}, full[:len(full)-1]} {
		os.WriteFile(s.path("vault.dat"), junk, 0o600)
		bak, _ := os.ReadFile(s.path("vault.bak"))
		refused(t, s, "vault_unreadable", "list", nil)
		refused(t, s, "vault_unreadable", "put", obj{"item": login("C", "http://c", "u", "3")})
		refused(t, s, "vault_unreadable", "import", obj{"items": []obj{{"site": "http://z", "password": "z"}}})
		if good(t, s, "hello", nil)["problem"] == nil {
			t.Fatal("hello hides the problem")
		}
		now, _ := os.ReadFile(s.path("vault.dat"))
		nowBak, _ := os.ReadFile(s.path("vault.bak"))
		if !bytes.Equal(now, junk) || !bytes.Equal(bak, nowBak) {
			t.Fatal("an unreadable vault was touched")
		}
	}
	os.Remove(s.path("vault.dat")) // lost altogether: the previous copy takes over
	if l := items(t, s); len(l) != 1 || l[0].(obj)["name"] != "A" {
		t.Fatal(l)
	}
}

func TestFraming(t *testing.T) {
	s := store{t.TempDir()}
	var in, out bytes.Buffer
	writeFrame(&in, []byte(`{"id":"x1","op":"hello"}`))
	writeFrame(&in, []byte(`{broken`))
	writeFrame(&in, []byte(`{"id":3,"op":"put","item":{"name":"Ünï 🔑","sites":["http://h"]}}`))
	if err := serve(s, &in, &out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"id":"x1"`, `"error":"bad_request","id":null`, `Ünï 🔑`} {
		if b, err := readFrame(&out); err != nil || !json.Valid(b) || !strings.Contains(string(b), want) {
			t.Fatalf("%s %v", b, err)
		}
	}
	if out.Len() != 0 {
		t.Fatal("extra bytes")
	}
	if serve(s, bytes.NewReader([]byte{9, 0, 0, 0, '{'}), io.Discard) == nil || serve(s, bytes.NewReader([]byte{255, 255, 255, 255}), io.Discard) == nil {
		t.Fatal("a broken frame should end the connection")
	}
}

func TestReplyLimit(t *testing.T) {
	s := store{t.TempDir()}
	many := []obj{}
	for i := range 6000 {
		many = append(many, obj{"site": fmt.Sprintf("https://host%d", i), "username": "u", "password": "p"})
	}
	if good(t, s, "import", obj{"items": many})["added"] != 6000.0 {
		t.Fatal("import")
	}
	refused(t, s, "io", "list", nil)
}

func TestConcurrentHelpers(t *testing.T) {
	home := t.TempDir()
	id := put(t, store{home}, login("Shared", "http://shared", "u", "p"))["id"].(string)
	const procs, each = 6, 25
	var wg sync.WaitGroup
	for p := range procs {
		wg.Go(func() {
			cmd := exec.Command(os.Args[0])
			cmd.Env = append(os.Environ(), "SESAME_AS_HOST=1", "SESAME_HOME="+home)
			in, _ := cmd.StdinPipe()
			out, _ := cmd.StdoutPipe()
			if err := cmd.Start(); err != nil {
				t.Error(err)
				return
			}
			for i := range each {
				for _, m := range []string{
					fmt.Sprintf(`{"id":1,"op":"put","item":{"sites":["http://h%d-%d"],"password":"x"}}`, p, i),
					fmt.Sprintf(`{"id":2,"op":"used","itemId":%q,"at":1}`, id),
				} {
					writeFrame(in, []byte(m))
					if b, err := readFrame(out); err != nil || !bytes.Contains(b, []byte(`"ok":true`)) {
						t.Errorf("%s %v", b, err)
					}
				}
			}
			in.Close()
			if err := cmd.Wait(); err != nil {
				t.Error("helper should exit cleanly on EOF:", err)
			}
		})
	}
	wg.Wait()
	l := items(t, store{home})
	if len(l) != procs*each+1 || l[0].(obj)["uses"] != float64(procs*each) {
		t.Fatalf("lost writes: %d items, %v uses", len(l), l[0].(obj)["uses"])
	}
}

func TestUpdate(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	was := updateKey
	updateKey = base64.StdEncoding.EncodeToString(pub)
	oldVersion := version
	version = "1.1.0"
	defer func() { updateKey, version = was, oldVersion }()

	s := store{t.TempDir()}
	manifest := func(v string) []byte { return []byte(`{"version": "` + v + `"}`) }
	os.MkdirAll(filepath.Join(s.dir, "extension"), 0o700)
	at := filepath.Join(s.dir, "extension", "manifest.json")
	os.WriteFile(at, manifest("1.1.0"), 0o600)
	program := func(v string) []byte {
		return []byte("#!/bin/sh\necho '{\"version\": \"" + v + "\"}' > \"$SESAME_TEST_MANIFEST\"\n")
	}
	t.Setenv("SESAME_TEST_MANIFEST", at)
	sign := func(v string, p []byte, key ed25519.PrivateKey) string {
		sum := sha256.Sum256(p)
		payload, _ := json.Marshal(release{Version: v, Size: len(p), SHA256: hex.EncodeToString(sum[:])})
		b, _ := json.Marshal(obj{"payload": payload, "sig": ed25519.Sign(key, append([]byte(signContext), payload...))})
		return string(b)
	}
	try := func(note string, p []byte) obj {
		return obj{"release": note, "data": base64.StdEncoding.EncodeToString(p)}
	}
	p := program("1.10.0")
	_, other, _ := ed25519.GenerateKey(nil)
	refused(t, s, "bad_update", "update", try(sign("1.10.0", p, other), p))                             // someone else's key
	refused(t, s, "bad_update", "update", try(sign("1.10.0", p, priv), append(program("1.10.0"), 'x'))) // changed program
	refused(t, s, "bad_update", "update", try(sign("1.0.9", program("1.0.9"), priv), program("1.0.9"))) // going back
	refused(t, s, "bad_update", "update", try("", p))
	if v := installedVersion(s.dir); v != "1.1.0" {
		t.Fatalf("a refused update changed the version to %s", v)
	}
	good(t, s, "update", try(sign("1.10.0", p, priv), p))
	if v := installedVersion(s.dir); v != "1.10.0" {
		t.Fatalf("installed %s", v)
	}
	if _, err := os.Stat(filepath.Join(s.dir, "sesame-update.exe")); err == nil {
		t.Fatal("the download was left behind")
	}
	refused(t, s, "bad_update", "update", try(sign("1.9.0", program("1.9.0"), priv), program("1.9.0"))) // older than what an earlier update put here
}

func TestPins(t *testing.T) {
	s := store{t.TempDir()}
	serve := func() (string, string) {
		srv := httptest.NewTLSServer(http.NotFoundHandler())
		t.Cleanup(srv.Close)
		sum := sha256.Sum256(srv.Certificate().RawSubjectPublicKeyInfo)
		return srv.URL, base64.StdEncoding.EncodeToString(sum[:])
	}
	site, key := serve()
	if r := good(t, s, "pin", obj{"site": site + "/login?x=1"}); r["status"] != "new" || r["site"] != site {
		t.Fatalf("first pin: %v", r)
	}
	if r := good(t, s, "pin", obj{"site": site}); r["status"] != "same" {
		t.Fatalf("second pin: %v", r)
	}
	list := good(t, s, "pins", nil)["pins"].([]any)
	if len(list) != 1 || list[0].(obj)["spki"] != key || list[0].(obj)["site"] != site {
		t.Fatalf("pins: %v", list)
	}
	// Public sites, plain http and devices that don't answer are never remembered.
	refused(t, s, "not_local", "pin", obj{"site": "https://example.com"})
	refused(t, s, "not_local", "pin", obj{"site": "https://8.8.8.8"})
	refused(t, s, "bad_request", "pin", obj{"site": "http://10.1.2.3"})
	refused(t, s, "unreachable", "pin", obj{"site": "https://127.0.0.1:1"})
	for host, want := range map[string]bool{"10.0.2.9": true, "192.168.1.1": true, "172.20.0.1": true, "172.32.0.1": false, "printer": true, "nas.local": true, "example.com": false, "1.1.1.1": false, "": false} {
		if localHost(host) != want {
			t.Errorf("localHost(%q) = %v", host, !want)
		}
	}
	other, key2 := serve()
	good(t, s, "pin", obj{"site": other})
	keys := []string{key, key2}
	slices.Sort(keys)
	keys = slices.Compact(keys) // two devices can share a key, and Chrome wants each once
	if got := pinFlag(loadPins(s.dir)); got != strings.Join(keys, ",") {
		t.Fatalf("flag %q", got)
	}
	good(t, s, "unpin", obj{"sites": []string{site}})
	if got := pinFlag(loadPins(s.dir)); got != key2 {
		t.Fatalf("after unpin %q", got)
	}
}
