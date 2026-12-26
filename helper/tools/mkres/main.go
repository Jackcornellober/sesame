// mkres writes the Windows resources (icon, version, manifest) as an object file that `go build` links in by itself.
//
//	go run ./tools/mkres <version> <folder with 16.png 32.png 48.png 128.png> <out.syso>
package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf16"
)

const manifest = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="Sesame" version="%s" processorArchitecture="amd64"/>
  <dependency><dependentAssembly>
    <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="amd64" publicKeyToken="6595b64144ccf1df" language="*"/>
  </dependentAssembly></dependency>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges>
    <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
  </requestedPrivileges></security></trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application>
    <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
  </application></compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
    <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
    <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2, PerMonitor</dpiAwareness>
    <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
  </windowsSettings></application>
</assembly>
`

const (
	rtIcon      = 3
	rtGroupIcon = 14
	rtVersion   = 16
	rtManifest  = 24
	enUS        = 0x409
)

type resource struct {
	kind, id uint32
	data     []byte
}

func le(v ...any) []byte {
	var b bytes.Buffer
	for _, x := range v {
		if err := binary.Write(&b, binary.LittleEndian, x); err != nil {
			panic(err)
		}
	}
	return b.Bytes()
}

func pad(b []byte, n int) []byte {
	for len(b)%n != 0 {
		b = append(b, 0)
	}
	return b
}

func wide(s string) []byte { return le(utf16.Encode([]rune(s + "\x00"))) }

// node is one block of a VERSIONINFO tree. Text values count their length in characters, binary ones in bytes.
func node(key string, value []byte, text bool, children ...[]byte) []byte {
	b := pad(append(make([]byte, 6), wide(key)...), 4)
	b = append(b, value...)
	for _, c := range children {
		b = append(pad(b, 4), c...)
	}
	n, kind := len(value), uint16(0)
	if text {
		n, kind = n/2, 1
	}
	copy(b, le(uint16(len(b)), uint16(n), kind))
	return b
}

func versionInfo(v string, n [3]uint16) []byte {
	hi, lo := uint32(n[0])<<16|uint32(n[1]), uint32(n[2])<<16
	fixed := le(uint32(0xFEEF04BD), uint32(0x10000), hi, lo, hi, lo, uint32(0x3F), uint32(0), uint32(0x40004), uint32(1), uint32(0), uint32(0), uint32(0))
	var strs [][]byte
	for _, kv := range [][2]string{
		{"CompanyName", "Sesame"}, {"FileDescription", "Sesame"}, {"FileVersion", v}, {"InternalName", "sesame"},
		{"OriginalFilename", "sesame.exe"}, {"ProductName", "Sesame"}, {"ProductVersion", v},
	} {
		strs = append(strs, node(kv[0], wide(kv[1]), true))
	}
	return node("VS_VERSION_INFO", fixed, false,
		node("StringFileInfo", nil, true, node("040904B0", nil, true, strs...)),
		node("VarFileInfo", nil, true, node("Translation", le(uint16(enUS), uint16(1200)), false)))
}

func icons(dir string) []resource {
	var out []resource
	var entries []byte
	for _, size := range []int{16, 32, 48, 128} {
		b, err := os.ReadFile(filepath.Join(dir, strconv.Itoa(size)+".png"))
		if err != nil {
			continue
		}
		id := len(out) + 1
		out = append(out, resource{rtIcon, uint32(id), b})
		entries = append(entries, le(uint8(size), uint8(size), uint8(0), uint8(0), uint16(1), uint16(32), uint32(len(b)), uint16(id))...)
	}
	if out == nil {
		fmt.Fprintln(os.Stderr, "mkres: no icons in", dir)
		return nil
	}
	return append(out, resource{rtGroupIcon, 1, append(le(uint16(0), uint16(1), uint16(len(out))), entries...)})
}

// section lays out the three-level directory (type, id, language), then the data entries, then the data.
// It returns the offsets of the addresses the linker has to fix up. res must be sorted by kind, then id.
func section(res []resource) (b []byte, relocs []uint32) {
	var kinds []uint32
	count := map[uint32]int{}
	for _, r := range res {
		if count[r.kind] == 0 {
			kinds = append(kinds, r.kind)
		}
		count[r.kind]++
	}
	dir := func(n int) []byte { return le(uint32(0), uint32(0), uint32(0), uint16(0), uint16(n)) }
	idDirs := 16 + 8*len(kinds)
	langDirs := idDirs + 16*len(kinds) + 8*len(res)
	entries := langDirs + 24*len(res)
	data := entries + 16*len(res)

	b = dir(len(kinds))
	at := idDirs
	for _, k := range kinds {
		b = append(b, le(k, uint32(at)|1<<31)...)
		at += 16 + 8*count[k]
	}
	prev := uint32(0)
	for i, r := range res {
		if r.kind != prev {
			b = append(b, dir(count[r.kind])...)
			prev = r.kind
		}
		b = append(b, le(r.id, uint32(langDirs+24*i)|1<<31)...)
	}
	for i := range res {
		b = append(append(b, dir(1)...), le(uint32(enUS), uint32(entries+16*i))...)
	}
	at = data
	for _, r := range res {
		relocs = append(relocs, uint32(len(b)))
		b = append(b, le(uint32(at), uint32(len(r.data)), uint32(0), uint32(0))...)
		at += (len(r.data) + 7) &^ 7
	}
	for _, r := range res {
		b = pad(append(b, r.data...), 8)
	}
	return
}

func object(res []resource) []byte {
	sec, relocs := section(res)
	const start = 20 + 40
	name := [8]byte{'.', 'r', 's', 'r', 'c'}
	symbols := start + len(sec) + 10*len(relocs)
	b := le(uint16(0x8664), uint16(1), uint32(0), uint32(symbols), uint32(1), uint16(0), uint16(0))
	b = append(b, le(name, uint32(0), uint32(0), uint32(len(sec)), uint32(start), uint32(start+len(sec)), uint32(0), uint16(len(relocs)), uint16(0), uint32(0x40000040))...)
	b = append(b, sec...)
	for _, r := range relocs {
		b = append(b, le(r, uint32(0), uint16(3))...) // IMAGE_REL_AMD64_ADDR32NB
	}
	b = append(b, le(name, uint32(0), int16(1), uint16(0), uint8(3), uint8(0))...) // a static symbol for the section
	return append(b, le(uint32(4))...)                                             // empty string table
}

func main() {
	if len(os.Args) != 4 {
		fmt.Fprintln(os.Stderr, "usage: mkres <version> <icon folder> <out.syso>")
		os.Exit(2)
	}
	v := os.Args[1]
	var n [3]uint16
	parts := strings.Split(v, ".")
	for i, p := range parts {
		x, err := strconv.ParseUint(p, 10, 16)
		if err != nil || len(parts) != 3 {
			fmt.Fprintln(os.Stderr, "mkres: the version must look like 1.2.3")
			os.Exit(2)
		}
		n[i] = uint16(x)
	}
	res := append(icons(os.Args[2]),
		resource{rtVersion, 1, versionInfo(v, n)},
		resource{rtManifest, 1, fmt.Appendf(nil, manifest, v+".0")})
	if err := os.WriteFile(os.Args[3], object(res), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "mkres:", err)
		os.Exit(1)
	}
}
