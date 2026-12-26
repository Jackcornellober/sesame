package main

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"hash"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type totp struct {
	Secret    []byte `json:"secret"`
	Algorithm string `json:"algorithm"`
	Digits    int    `json:"digits"`
	Period    int64  `json:"period"`
}

var algorithms = map[string]func() hash.Hash{"SHA1": sha1.New, "SHA256": sha256.New, "SHA512": sha512.New}

// parseTOTP takes a base32 secret or an otpauth://totp/ address.
func parseTOTP(s string) (*totp, error) {
	bad := fail("bad_request", "That one-time code setup key isn't valid. Paste the key or the otpauth:// address the site shows.")
	s = strings.TrimSpace(s)
	t := &totp{Algorithm: "SHA1", Digits: 6, Period: 30}
	if len(s) >= 8 && strings.EqualFold(s[:8], "otpauth:") {
		u, err := url.Parse(s)
		if err != nil || !strings.EqualFold(u.Host, "totp") {
			return nil, bad
		}
		q := u.Query()
		s = q.Get("secret")
		if a := q.Get("algorithm"); a != "" {
			t.Algorithm = strings.ReplaceAll(strings.ToUpper(a), "-", "")
		}
		if d := q.Get("digits"); d != "" {
			t.Digits, _ = strconv.Atoi(d)
		}
		if p := q.Get("period"); p != "" {
			t.Period, _ = strconv.ParseInt(p, 10, 32)
		}
	}
	s = strings.ToUpper(strings.NewReplacer(" ", "", "\u00a0", "", "\t", "", "-", "").Replace(s))
	var err error
	t.Secret, err = base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.TrimRight(s, "="))
	if err != nil || len(t.Secret) == 0 || algorithms[t.Algorithm] == nil || t.Digits < 6 || t.Digits > 8 || t.Period < 1 {
		return nil, bad
	}
	return t, nil
}

// code returns the RFC 6238 code for a moment and the seconds it has left.
func (t *totp) code(at time.Time) (string, int64, error) {
	alg := algorithms[t.Algorithm]
	if alg == nil || t.Period < 1 {
		return "", 0, fail("bad_request", "The one-time code setup for this login is damaged. Add it again.")
	}
	m := hmac.New(alg, t.Secret)
	m.Write(binary.BigEndian.AppendUint64(nil, uint64(at.Unix()/t.Period)))
	sum := m.Sum(nil)
	n := binary.BigEndian.Uint32(sum[sum[len(sum)-1]&15:]) & 0x7fffffff
	mod := uint32(1)
	for range t.Digits {
		mod *= 10
	}
	return fmt.Sprintf("%0*d", t.Digits, n%mod), t.Period - at.Unix()%t.Period, nil
}
