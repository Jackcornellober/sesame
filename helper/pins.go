package main

// Devices on a local network mostly have certificates that nobody signed, so Chrome warns about each of them. Chrome can
// be started with a list of keys to accept anyway. This file keeps that list: one key per device, remembered on request.
// It is the only place where the helper uses the network, and only to read a local device's certificate.

import (
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

type pin struct {
	SPKI string `json:"spki"` // base64 SHA-256 of the certificate's public key, the form Chrome takes
	Name string `json:"name"` // what the certificate calls itself
	At   int64  `json:"at"`
}

var localName = regexp.MustCompile(`(?i)\.(local|lan|internal|home|corp|intranet)$`)

// localHost says whether a host is on a private network. Public sites are never given a pass.
func localHost(host string) bool {
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast()
	}
	return host != "" && (!strings.Contains(host, ".") || localName.MatchString(host))
}

func loadPins(dir string) map[string]pin {
	m := map[string]pin{}
	if b, err := os.ReadFile(filepath.Join(dir, "pins.json")); err == nil {
		json.Unmarshal(b, &m)
	}
	return m
}

func changePins(dir string, change func(map[string]pin)) error {
	unlock, err := lockFile(filepath.Join(dir, "pins.lock"))
	if err != nil {
		return err
	}
	defer unlock()
	m := loadPins(dir)
	change(m)
	b, _ := json.MarshalIndent(m, "", "  ")
	return writeAtomic(filepath.Join(dir, "pins.json"), b)
}

// pinFlag is the value for Chrome's --ignore-certificate-errors-spki-list. It also tells two lists apart.
func pinFlag(m map[string]pin) string {
	var keys []string
	for _, p := range m {
		if !slices.Contains(keys, p.SPKI) {
			keys = append(keys, p.SPKI)
		}
	}
	slices.Sort(keys)
	return strings.Join(keys, ",")
}

// deviceKey asks a local https device for its certificate and returns the device's address and key.
func deviceKey(site string) (string, pin, error) {
	u, err := url.Parse(site)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return "", pin{}, fail("bad_request", "Only https addresses have a certificate.")
	}
	host, port := u.Hostname(), u.Port()
	if !localHost(host) {
		return "", pin{}, fail("not_local", "Sesame only remembers certificates of devices on your own network.")
	}
	origin := "https://" + u.Host
	if port == "" || port == "443" {
		port, origin = "443", "https://"+strings.TrimSuffix(u.Host, ":443")
	}
	conf := &tls.Config{InsecureSkipVerify: true} // the point is to read a certificate that doesn't verify
	if net.ParseIP(host) == nil {
		conf.ServerName = host
	}
	conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 5 * time.Second}, "tcp", net.JoinHostPort(host, port), conf)
	if err != nil {
		return "", pin{}, fail("unreachable", "That device didn't answer.")
	}
	defer conn.Close()
	cert := conn.ConnectionState().PeerCertificates[0]
	sum := sha256.Sum256(cert.RawSubjectPublicKeyInfo)
	return origin, pin{SPKI: base64.StdEncoding.EncodeToString(sum[:]), Name: cert.Subject.CommonName, At: now()}, nil
}

// pin remembers the key a device shows right now. status: new, same or changed.
func (s store) pin(site string) (reply, error) {
	origin, p, err := deviceKey(site)
	if err != nil {
		return nil, err
	}
	status := "new"
	err = changePins(s.dir, func(m map[string]pin) {
		if old, ok := m[origin]; ok {
			status = "changed"
			if old.SPKI == p.SPKI {
				status = "same"
				return
			}
		}
		m[origin] = p
	})
	return reply{"status": status, "site": origin}, err
}

func (s store) unpin(sites []string) (reply, error) {
	return reply{}, changePins(s.dir, func(m map[string]pin) {
		for _, site := range sites {
			delete(m, site)
		}
	})
}

// pins lists what is remembered. active: the Chrome that started this helper was started with exactly this list.
func (s store) pins() (reply, error) {
	m := loadPins(s.dir)
	list := []any{}
	for site, p := range m {
		list = append(list, map[string]any{"site": site, "name": p.Name, "at": p.At, "spki": p.SPKI})
	}
	return reply{"pins": list, "active": len(m) > 0 && chromeHas(s.dir, pinFlag(m)), "canLaunch": canLaunch()}, nil
}
