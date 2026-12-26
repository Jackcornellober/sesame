#!/usr/bin/env python3
"""Under wine: installs one build, then has its running helper install a signed newer one, as the extension does.

  python3 tools/updatetest.py "<old>/Sesame Setup.exe" <updates folder> <new version>
"""
import base64, glob, json, os, struct, subprocess, sys, tempfile

old, updates, want = sys.argv[1:]
prefix = tempfile.mkdtemp(prefix="sesame-wine-")
env = dict(HOME=os.environ["HOME"], PATH=os.environ["PATH"], WINEPREFIX=prefix, WINEDEBUG="-all",
           WINEDLLOVERRIDES="mscoree=;mshtml=", DISPLAY=os.environ.get("DISPLAY", ":77"))
WINE = "/usr/lib/wine/wine64"
subprocess.run([WINE, "wineboot", "-i"], env=env, capture_output=True, timeout=100)
subprocess.run([WINE, old, "--quiet"], env=env, check=True, timeout=100)
d = glob.glob(prefix + "/drive_c/users/*/AppData/Local/Sesame")[0]
exe = "C:" + d.split("drive_c")[1].replace("/", "\\") + "\\sesame.exe"


def host():
    p = subprocess.Popen([WINE, exe, "chrome-extension://abc/", "--parent-window=0"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def ask(op, **a):
        b = json.dumps(dict(a, id=1, op=op)).encode()
        p.stdin.write(struct.pack("<I", len(b)) + b)
        p.stdin.flush()
        n, = struct.unpack("<I", p.stdout.read(4))
        return json.loads(p.stdout.read(n))
    return p, ask


bad = False


def check(what, ok, detail=""):
    global bad
    bad |= not ok
    print("ok   " if ok else "FAIL ", what, "" if ok else detail)


p, ask = host()
item = ask("put", item=dict(name="Phone", username="admin", password="pw one", sites=["http://10.1.1.1"]))["item"]
note = open(updates + "/latest.json").read()
name = json.loads(base64.b64decode(json.loads(note)["payload"]))["file"]
program = open(updates + "/" + name, "rb").read()
r = ask("update", release=note, data=base64.b64encode(program[:-1] + b"x").decode())
check("a changed program is refused", r.get("error") == "bad_update", r)
r = ask("update", release=note, data=base64.b64encode(program).decode())
check("the signed one installs while the helper runs", r.get("version") == want, r)
check("hello reports the new version on disk", ask("hello")["installed"] == want)
p.stdin.close(), p.wait(30)
check("sesame.exe is the new program", open(d + "/sesame.exe", "rb").read() == program)
p, ask = host()
check("the new helper runs", ask("hello")["version"] == want)
check("saved logins are still there", ask("secret", itemId=item["id"], site="http://10.1.1.1").get("password") == "pw one")
p.stdin.close(), p.wait(30)
check("nothing left behind", not glob.glob(d + "/sesame-update.exe") and not glob.glob(d + "/*.old-*"), os.listdir(d))
sys.exit(bad)
