#!/bin/sh
# Tests, builds and signs a release into the folder that holds the updates branch.
#   ./release.sh <version> <notes> <signing key> <updates folder>
set -eu
[ $# = 4 ] || { echo "usage: release.sh <version> <notes> <signing key> <updates folder>" >&2; exit 2; }
key=$(realpath "$3") out=$(realpath "$4")
cd "$(dirname "$0")"
sed -i -E "s/\"version\": \"[^\"]*\"/\"version\": \"$1\"/" extension/manifest.json
npm test >/tmp/sesame-tests.log 2>&1 || { grep '^not ok' /tmp/sesame-tests.log; exit 1; }
(cd helper && go vet ./... && go test ./...)
helper/build.sh "$1" dist
# The previous program stays, for a PC that still has the old latest.json from a cache.
ls "$out" | grep "^Sesame-.*\.exe$" | sort -V | head -n -1 | while read -r f; do rm -f "$out/$f"; done
(cd helper && go run ./tools/release -key "$key" -version "$1" -notes "$2" "../dist/Sesame Setup.exe" "$out")
