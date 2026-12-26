// Release signs a built Sesame Setup.exe and writes the two files the updater looks for.
//
//	go run ./tools/release -new-key <file>                                  makes a signing key, prints the public half
//	go run ./tools/release -key <file> -version 1.2.0 -notes "..." <exe> <outdir>
package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
)

func main() {
	log.SetFlags(0)
	fresh := flag.String("new-key", "", "")
	keyFile := flag.String("key", "", "")
	version := flag.String("version", "", "")
	notes := flag.String("notes", "", "")
	flag.Parse()
	check := func(err error) {
		if err != nil {
			log.Fatal(err)
		}
	}
	if *fresh != "" {
		pub, priv, err := ed25519.GenerateKey(nil)
		check(err)
		f, err := os.OpenFile(*fresh, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		check(err)
		_, err = f.WriteString(base64.StdEncoding.EncodeToString(priv.Seed()) + "\n")
		check(err)
		check(f.Close())
		fmt.Println(base64.StdEncoding.EncodeToString(pub))
		return
	}
	if flag.NArg() != 2 || *version == "" {
		log.Fatal("usage: release -key <file> -version <x.y.z> -notes <text> <exe> <outdir>")
	}
	b, err := os.ReadFile(*keyFile)
	check(err)
	seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(b)))
	check(err)
	if len(seed) != ed25519.SeedSize {
		log.Fatal("that is not a signing key")
	}
	program, err := os.ReadFile(flag.Arg(0))
	check(err)
	sum := sha256.Sum256(program)
	name := "Sesame-" + *version + ".exe"
	payload, err := json.Marshal(map[string]any{"version": *version, "file": name, "size": len(program), "sha256": hex.EncodeToString(sum[:]), "notes": *notes})
	check(err)
	env, err := json.Marshal(map[string]any{"payload": payload, "sig": ed25519.Sign(ed25519.NewKeyFromSeed(seed), append([]byte("sesame-update-1\n"), payload...))})
	check(err)
	check(os.MkdirAll(flag.Arg(1), 0o755))
	check(os.WriteFile(filepath.Join(flag.Arg(1), name), program, 0o644))
	check(os.WriteFile(filepath.Join(flag.Arg(1), "latest.json"), env, 0o644))
	fmt.Println("signed", name)
}
