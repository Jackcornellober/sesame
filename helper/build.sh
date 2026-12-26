#!/bin/sh
# Builds "Sesame Setup.exe" with the extension inside.   ./build.sh <version> <outdir>
# SESAME_EXT points at another extension folder (used by tests).
set -eu
[ $# = 2 ] || { echo "usage: build.sh <version> <outdir>" >&2; exit 2; }
version=$1
mkdir -p "$2"
out=$(cd "$2" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
ext=$(cd "${SESAME_EXT:-$here/../extension}" && pwd)
cd "$here"

grep -Eq '^[a-p]{32}$' "$ext/EXTENSION_ID" || { echo "$ext/EXTENSION_ID must hold the 32-letter extension id" >&2; exit 1; }

rm -rf embed/extension
cp -R "$ext" embed/extension
# The packed extension always carries the version being built, so the two can't disagree.
sed -E "s/\"version\"[[:space:]]*:[[:space:]]*\"[^\"]*\"/\"version\": \"$version\"/" "$ext/manifest.json" > embed/extension/manifest.json
grep -q "\"version\": \"$version\"" embed/extension/manifest.json || { echo "manifest.json has no version" >&2; exit 1; }

go run ./tools/mkres "$version" embed/extension/icons resource_windows_amd64.syso
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-H windowsgui -s -w -X main.version=$version" -o "$out/Sesame Setup.exe" .
ls -l "$out/Sesame Setup.exe"
