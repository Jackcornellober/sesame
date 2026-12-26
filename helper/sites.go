package main

import (
	"net"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

// origin turns an address into what `new URL(x).origin` gives in the browser: scheme and host in lower case, default port dropped.
func origin(s string) (string, error) {
	bad := fail("bad_request", "Site addresses must start with http:// or https://, like https://10.1.1.5.")
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || u.Scheme != "http" && u.Scheme != "https" {
		return "", bad
	}
	host, port := strings.ToLower(u.Hostname()), u.Port()
	if strings.Contains(host, ":") {
		a, err := netip.ParseAddr(host)
		if err != nil || a.Zone() != "" {
			return "", bad
		}
		host = a.String()
		if a.Is4In6() { // browsers write these in hex, Go with dots
			b := a.As16()
			host = "::ffff:" + strconv.FormatUint(uint64(b[12])<<8|uint64(b[13]), 16) + ":" + strconv.FormatUint(uint64(b[14])<<8|uint64(b[15]), 16)
		}
	}
	// The browser sends other alphabets already converted (xn--...), so anything else here was typed by hand.
	if host == "" || strings.ContainsFunc(host, func(r rune) bool { return r <= ' ' || r > '~' || strings.ContainsRune(`"%<>\^|`+"`{}", r) }) {
		return "", bad
	}
	if port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil {
			return "", bad
		}
		port = strconv.FormatUint(n, 10)
	}
	if port == "" || u.Scheme == "http" && port == "80" || u.Scheme == "https" && port == "443" {
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		return u.Scheme + "://" + host, nil
	}
	return u.Scheme + "://" + net.JoinHostPort(host, port), nil
}

func origins(in []string) ([]string, error) {
	out := []string{}
	for _, s := range in {
		o, err := origin(s)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(out, o) {
			out = append(out, o)
		}
	}
	return out, nil
}

func hostOf(origin string) string {
	_, host, _ := strings.Cut(origin, "://")
	return host
}

// covers reports whether a login saved for sites may be used on origin o. A login saved for http://h also works once
// the device moves to https://h (default ports only), never the other way round.
func covers(sites []string, o string) bool {
	if slices.Contains(sites, o) {
		return true
	}
	host, https := strings.CutPrefix(o, "https://")
	return https && hasDefaultPort(host) && slices.Contains(sites, "http://"+host)
}

func hasDefaultPort(host string) bool {
	return !strings.Contains(host[strings.LastIndex(host, "]")+1:], ":")
}
