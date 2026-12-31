# Sesame: how the parts fit

Sesame is a personal password manager for one Windows PC. A Chrome MV3 extension saves a login once and signs in
whenever that site's login page appears. Passwords are kept by a small native helper, tied to the Windows login.

- `extension/`  plain JS (ES modules), no build step. Fixed extension id (manifest key).
- `helper/`     Go, one exe, `Sesame Setup.exe`. Double-clicked: installs. Started by Chrome: native messaging host.
- `test/`       node:test + Playwright against fake sites.

## Native messaging
(`id` is always the message number; a login is named by `itemId`.)
Host name `com.sesame.helper`. Standard Chrome framing (4-byte little-endian length + UTF-8 JSON, both ways).
One long-lived process per Chrome profile (`connectNative`). Exits on stdin EOF.
Request `{id, op, ...}`. Reply `{id, ok:true, ...}` or `{id, ok:false, error:"<code>", message:"<plain sentence>"}`.
Replies may be at most 1 MB (Chrome's limit).
Error codes: `bad_request`, `not_found`, `wrong_site`, `vault_unreadable`, `io`, `bad_passphrase`, `unknown_op`.

### Item (as sent to the extension; never contains secrets)
```
{ id, type:"site"|"key", name, kind, username, sites:[origin...], formTo:[origin...], auto:bool, primary:bool,
  note, created, updated, lastUsed, uses, hasPassword:bool, hasTotp:bool }
```
Times are ms since epoch. `sites` are exact origins, normalised like `new URL(x).origin` (`https://10.1.1.5`, `http://phone:8080`).
`type:"key"` is a password with no login page of its own (a service account typed into device settings).

### Ops
- `hello` -> `{version, installed, platform, count, problem?}`. Answers even if the vault is unreadable (`problem` says so). `installed` = version of the extension files on disk (read from the
  installed extension's manifest.json, "" if none), so the extension can reload itself after an update.
- `list` -> `{items}`
- `put {item:{...fields, password?, totp?}}` -> `{item}`. No `id` = new (type default site, auto default true). With `id`,
  only the fields present change. Absent `password`/`totp` keeps the stored one; `totp:""` removes it. `totp` accepts a base32 secret (spaces/dashes/case
  tolerated) or an `otpauth://totp/` URI (honour algorithm, digits, period). Invalid -> bad_request.
  At most one item per (site, primary=true): setting primary clears it on others sharing a site.
- `delete {ids}` -> `{deleted}`
- `secret {itemId, site}` -> `{username, password}`. Only if `site` is one of the item's `sites`. For `type:"key"`, only if `site`
  belongs to some `type:"site"` item. Otherwise `wrong_site`. An item saved for `http://h` (port 80) also matches `https://h` (443), never the reverse.
- `totp {itemId, site}` -> `{code, remaining}` same site rule. remaining = seconds left.
- `reveal {itemId}` -> `{password}` for the owner's own Show/Copy button.
- `match {site, username, password}` -> `{status:"new"|"known"|"changed", itemId?}` compares without sending passwords back.
  Username compare is case-insensitive and trimmed. Empty username: matches the site's only item if there is exactly one.
- `used {itemId, at}` -> `{item}` sets lastUsed, uses+1.
- `import {items:[{name,site,username,password,note?,kind?}]}` -> `{added, updated, skipped}`. Same site+username: update if the password differs, skip if same. One vault write in all.
- `backup {passphrase}` -> `{path}` writes `Sesame backup YYYY-MM-DD.sesame` to the user's Downloads (add " (2)" if taken). scrypt + AES-256-GCM. min 8 chars.
- `update {release, data}` -> `{version}`. `release` = text of latest.json (`{payload, sig}`), `data` = base64 of the program. Installs only if signed, whole and newer; else `bad_update`.
- `pin {site}` -> `{status:"new"|"same"|"changed", site}`. https and local hosts only (private addresses, names without a dot, .local and the like), else `not_local`. The helper opens a TLS connection to the device and stores the base64 SHA-256 of its certificate's public key in `pins.json`.
- `unpin {sites}` -> `{}`. `pins` -> `{pins:[{site,name,at,spki}], active, canLaunch}`. `active` = this Chrome was started by the helper with the current list.
- `chrome` -> `{}` restarts Chrome with the list (a detached `sesame.exe --chrome --restart`).
- `sesame.exe --chrome [addresses]` is what the shortcut runs: starts Chrome with `--ignore-certificate-errors-spki-list=<pins>` and `--user-data-dir=<the usual folder>`, or offers a restart when Chrome is running without the list.
- `restore {data, passphrase}` data = base64 file -> `{added, updated, skipped}` merge by id, then by site+username; newer `updated` wins.

### Storage
`%LOCALAPPDATA%\Sesame\vault.dat`: whole JSON vault encrypted with DPAPI (CurrentUser, no UI). Atomic replace, previous kept as
`vault.bak`. Several Chrome profiles may run several helpers: file lock around read-modify-write, always re-read under the lock. An unreadable vault is never
overwritten (`vault_unreadable`). On non-Windows (tests only): dir from `SESAME_HOME`, AES-GCM with a key file beside it.

### Setup (exe run without Chrome's arguments)
Copies itself to `%LOCALAPPDATA%\Sesame\sesame.exe`, unpacks the embedded extension to `%LOCALAPPDATA%\Sesame\extension` (replace cleanly), writes the host manifest JSON,
registers `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.sesame.helper` (Edge too: `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\...`), and an entry in
Apps & Features (HKCU Uninstall) that runs `sesame.exe --uninstall`. No admin rights. Running it again updates, even while Chrome has the old helper open (rename the
running exe aside, clean it up later). Then opens the guide page. The vault survives updates; uninstall asks whether to delete saved logins (default No).
