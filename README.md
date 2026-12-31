# Sesame

Signs in to websites and devices for you and for Claude in Chrome. A login is saved once, from a normal sign-in. After that its login page shows a "Sign in with Sesame?" card, and one click does the rest. Settings can drop the question, so pages sign in by themselves.

- `extension/` the Chrome extension, no build step
- `helper/` the Windows program that keeps the passwords (DPAPI) and installs everything
- `docs/PROTOCOL.md` how they talk
- `test/` browser tests against fake sites, including Yealink and Brother simulators

```
node --test test/*.test.mjs test/sites/*.test.mjs test/sites/devices/*.test.mjs   # needs Playwright, Chrome and Go
(cd helper && go test ./...)
node test/shots.mjs /tmp/shots                          # screenshots
helper/build.sh 1.0.0 dist                              # dist/Sesame Setup.exe
```

## Updates
Sesame looks at the `updates` branch every three hours, or ten minutes after a check that failed, through GitHub's API and, when that fails, the raw file server: `latest.json` (signed) and the program it names. The extension downloads, the
helper checks the Ed25519 signature, size, hash and that the version is newer, then installs. Chrome reloads the extension at a quiet moment.

```
./release.sh 1.2.0 "What changed, in one line" <signing key> <folder with the updates branch>
```
The signing key is not in this repository. Without it nobody, including someone with write access here, can ship an update.

The extension's signing key is not needed: the id comes from `key` in the manifest and is also in `extension/EXTENSION_ID`.

## Behaviour worth knowing
- A password typed into a saved local device's settings, such as a scanner's folder account, is offered as a key. Keys fill password boxes on settings pages of saved sites.
- A password goes only to the exact address it was saved for (http may become https on the same host), and only from a frame on the same host as the tab.
- After one refusal it stops, because phones and scanners lock after a few tries. A new password or a click on "Try again" resumes.
- It acts only when the page calls itself a login. Otherwise it asks. Settings, sign-up and change-password pages are left alone.
- The password is in the login box from the moment it is filled until the page moves on, 2.5 seconds at most.
- Certificate warnings on local devices: when you sign in to an https device on your network, the helper connects to it once and remembers the fingerprint of its key. The "Chrome with Sesame" shortcut starts Chrome with `--ignore-certificate-errors-spki-list` for exactly those keys, so the warning is skipped for them and for nothing else. A device whose key changes warns again. Public sites are never remembered. Chrome shows a bar about the flag when it starts, and has to be restarted to pick up a new device. Chrome started any other way warns as before.
- CAPTCHAs, codes sent to a phone, and certificate warnings of devices Sesame doesn't know still need a person.
