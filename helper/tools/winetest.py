#!/usr/bin/env python3
"""Runs two builds of the real Windows exe under wine: install, host mode, update while running, uninstall.

  python3 tools/winetest.py "<v1>/Sesame Setup.exe" 1.0.0 "<v2>/Sesame Setup.exe" 1.1.0
Needs wine64 and an X display (Xvfb :77 is assumed when DISPLAY is unset).
"""
import glob, json, os, struct, subprocess, sys, tempfile, time

v1, ver1, v2, ver2 = sys.argv[1:]
prefix = tempfile.mkdtemp(prefix="sesame-wine-")
# A clean environment: wine 9 crashes on some of the long proxy variables CI machines set.
env = dict(HOME=os.environ["HOME"], PATH=os.environ["PATH"], WINEPREFIX=prefix, WINEDEBUG="-all",
           WINEDLLOVERRIDES="mscoree=;mshtml=", DISPLAY=os.environ.get("DISPLAY", ":77"))
WINE = "/usr/lib/wine/wine64"


def wine(*a, **k):
    return subprocess.run([WINE, *a], env=env, capture_output=True, timeout=120, **k)


def check(what, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + what, detail if not ok else "")
    if not ok:
        check.failed = True


check.failed = False


class Host:
    def __init__(self, exe):
        self.p = subprocess.Popen([WINE, exe, "chrome-extension://abc/", "--parent-window=0"], env=env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def __call__(self, op, **a):
        b = json.dumps(dict(a, id=1, op=op)).encode()
        self.p.stdin.write(struct.pack("<I", len(b)) + b)
        self.p.stdin.flush()
        n, = struct.unpack("<I", self.p.stdout.read(4))
        return json.loads(self.p.stdout.read(n))

    def close(self):
        self.p.stdin.close()
        return self.p.wait(30)


def reg(key, name=None):
    r = wine("reg", "query", key, *(["/v", name] if name else ["/ve"]))
    return r.stdout.decode(errors="replace") if r.returncode == 0 else None


wine("wineboot", "-i")
r = wine(v1, "--quiet")
check("quiet install exits 0", r.returncode == 0, r.stderr[-300:])
d = glob.glob(prefix + "/drive_c/users/*/AppData/Local/Sesame")[0]
win = "C:" + d.split("drive_c")[1].replace("/", "\\")
exe = win + "\\sesame.exe"
ext = d + "/extension"
listing = lambda: sorted(os.listdir(d))
check("files in place", {"sesame.exe", "extension", "com.sesame.helper.json"} <= set(listing()), listing())
m = json.load(open(d + "/com.sesame.helper.json"))
want = "chrome-extension://" + open(ext + "/EXTENSION_ID").read().strip() + "/"
check("host manifest", m["path"] == exe and m["allowed_origins"] == [want] and m["type"] == "stdio", m)
HOSTS = [r"HKCU\Software\Google\Chrome\NativeMessagingHosts\com.sesame.helper",
         r"HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.sesame.helper"]
UN = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Sesame"
for k in HOSTS:
    check("registered " + k.split("\\")[2], win + "\\com.sesame.helper.json" in (reg(k) or ""), reg(k))
check("Apps & Features entry", '"%s" --uninstall' % exe in (reg(UN, "UninstallString") or "") and ver1 in (reg(UN, "DisplayVersion") or ""))

h = Host(exe)
r = h("hello")
check("hello over pipes", r.get("version") == ver1 and r.get("installed") == ver1 and r.get("platform") == "windows", r)
r = h("put", item=dict(sites=["http://10.1.1.5"], username="admin", password="pässwörd-1", totp="GEZDGNBV"))
check("put", r["ok"], r)
i = r["item"]["id"]
check("list", len(h("list")["items"]) == 1)
check("host exits cleanly on EOF", h.close() == 0)
check("vault is not plain text", b"admin" not in open(d + "/vault.dat", "rb").read())
h = Host(exe)
r = h("secret", itemId=i, site="https://10.1.1.5")
check("secret after restart (DPAPI)", r.get("password") == "pässwörd-1", r.get("error"))
check("wrong site refused", h("secret", itemId=i, site="https://evil")["error"] == "wrong_site")
other = Host(exe)
check("two helpers at once", other("put", item=dict(sites=["http://b"], password="x"))["ok"] and len(h("list")["items"]) == 2)
other.close()
r = h("backup", passphrase="correct horse")
check("backup lands in Downloads", r["ok"] and "\\Downloads\\Sesame backup " in r["path"], r)

b = json.dumps(dict(id=1, op="hello")).encode()  # older Chrome versions start hosts through cmd.exe with redirection
open(prefix + "/drive_c/in.bin", "wb").write(struct.pack("<I", len(b)) + b)
open(prefix + "/drive_c/t.bat", "w").write('@"%s" chrome-extension://abc/ --parent-window=0 < C:\\in.bin > C:\\out.bin\r\n' % exe)
wine("cmd", "/d", "/c", "C:\\t.bat")
time.sleep(1)
check("host through cmd.exe redirection", b'"ok":true' in open(prefix + "/drive_c/out.bin", "rb").read())

r = wine(v2, "--quiet")
check("update while a helper runs", r.returncode == 0, r.stderr[-300:])
r = h("hello")
check("old helper still answers and sees the new files", r["version"] == ver1 and r["installed"] == ver2, r)
olds = lambda: [f for f in listing() if ".old-" in f or f.endswith((".new", ".tmp"))]
print("      moved aside:", olds())
h.close()
h = Host(exe)
r = h("hello")
check("new helper, same logins", r["version"] == ver2 and r["count"] == 2, r)
check("old exe cleaned up", olds() == [], olds())
check("extension replaced cleanly", os.path.exists(ext + "/new.js") and not os.path.exists(ext + "/only-in-v1.js"), os.listdir(ext))
check("Apps & Features version", ver2 in (reg(UN, "DisplayVersion") or ""))

r = wine(exe, "--uninstall", "--quiet")
check("quiet uninstall exits 0", r.returncode == 0, r.stderr[-300:])
time.sleep(6)
check("only the vault is left", set(listing()) == {"vault.dat", "vault.bak"}, listing())
check("registry cleaned", all(reg(k) is None for k in HOSTS) and reg(UN, "DisplayName") is None)
check("running helper was stopped", h.p.wait(10) is not None)
wine(v2, "--quiet")
h = Host(exe)
check("reinstall finds the kept logins", h("reveal", itemId=i).get("password") == "pässwörd-1")
h.close()
print("prefix:", prefix)
sys.exit(check.failed)
