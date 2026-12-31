#!/usr/bin/env python3
"""Under wine: the device keys, the "Chrome with Sesame" shortcut, and starting and restarting a stand-in Chrome.

  python3 tools/pintest.py "<build>/Sesame Setup.exe" <fakechrome.exe>
"""
import base64, glob, hashlib, http.server, json, os, shutil, ssl, struct, subprocess, sys, tempfile, threading, time

setup, fake = sys.argv[1:]
prefix = tempfile.mkdtemp(prefix="sesame-wine-")
env = dict(HOME=os.environ["HOME"], PATH=os.environ["PATH"], WINEPREFIX=prefix, WINEDEBUG="-all",
           WINEDLLOVERRIDES="mscoree=;mshtml=", DISPLAY=os.environ.get("DISPLAY", ":77"))
WINE = "/usr/lib/wine/wine64"


def run(*a, data=b""):
    """Output goes to a file: under wine a pipe would stay open for as long as any program started from here runs."""
    with tempfile.TemporaryFile() as out:
        p = subprocess.run([WINE, *a], env=env, input=data, stdout=out, stderr=subprocess.DEVNULL, timeout=100)
        out.seek(0)
        p.stdout = out.read()
    return p


bad = False


def check(what, ok, detail=""):
    global bad
    bad |= not ok
    print("ok   " if ok else "FAIL ", what, "" if ok else detail)


def device():
    """A local https server with its own unsigned certificate. Returns its address and the key Chrome would want."""
    d = tempfile.mkdtemp()
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=BRN0000.local",
                    "-keyout", d + "/k.pem", "-out", d + "/c.pem"], capture_output=True, check=True)
    der = subprocess.run("openssl x509 -in %s/c.pem -pubkey -noout | openssl pkey -pubin -outform der" % d, shell=True, capture_output=True, check=True).stdout
    srv = http.server.HTTPServer(("127.0.0.1", 0), http.server.BaseHTTPRequestHandler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(d + "/c.pem", d + "/k.pem")
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return "https://127.0.0.1:%d" % srv.server_port, base64.b64encode(hashlib.sha256(der).digest()).decode()


run("wineboot", "-i")
home = glob.glob(prefix + "/drive_c/users/*")[0]
os.makedirs(prefix + "/drive_c/fake")
shutil.copy(fake, prefix + "/drive_c/fake/chrome.exe")
run("reg", "add", r"HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe", "/ve", "/d", r"C:\fake\chrome.exe", "/f")
check("setup", run(setup, "--quiet").returncode == 0)
d = glob.glob(home + "/AppData/Local/Sesame")[0]
exe = "C:" + d.split("drive_c")[1].replace("/", "\\") + "\\sesame.exe"
links = glob.glob(home + "/**/Chrome with Sesame.lnk", recursive=True)
raw = open(links[0], "rb").read() if links else b""
text = raw.decode("latin-1") + raw.decode("utf-16-le", "ignore") + raw[1:].decode("utf-16-le", "ignore")
check("shortcut on the desktop and in the Start menu", len(links) == 2 and any("Desktop" in l for l in links), links)
check("it starts sesame.exe --chrome with Chrome's icon", "sesame.exe" in text and "--chrome" in text and "chrome.exe" in text, text[:300])


def frame(op, **a):
    b = json.dumps(dict(a, id=1, op=op)).encode()
    return struct.pack("<I", len(b)) + b


def ask(op, **a):
    p = run(exe, "chrome-extension://abc/", "--parent-window=0", data=frame(op, **a))
    return json.loads(p.stdout[4:])


def starts():
    out = {}
    for f in glob.glob(prefix + "/drive_c/fake/started-*.json"):
        out[f] = json.load(open(f))
    return out


def wait(what, fn, seconds=25):
    end = time.time() + seconds
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.3)
    check(what, False, "timed out")


one, key1 = device()
r = ask("pin", site=one)
check("a device's key is remembered", r.get("status") == "new" and r.get("site") == one, r)
check("it is the key Chrome wants", [p["spki"] for p in ask("pins")["pins"]] == [key1])
check("a public site is refused", ask("pin", site="https://example.com").get("error") == "not_local")
p = ask("pins")
check("Chrome can be started, and isn't using the keys yet", p["canLaunch"] is True and p["active"] is False, p)

# The shortcut, with no Chrome running: Chrome starts with the key. Its helper then finds the keys in use.
open(prefix + "/drive_c/fake/host.txt", "w").write(exe)
open(prefix + "/drive_c/fake/request.bin", "wb").write(frame("pins"))
check("the shortcut's command exits 0", run(exe, "--chrome", "https://10.1.1.1/").returncode == 0)
first = wait("Chrome to start", lambda: list(starts().values()))
args = first[0] if first else []
check("Chrome gets the key list, the profile folder and the address", "--ignore-certificate-errors-spki-list=" + key1 in args and any(a.startswith("--user-data-dir=") and a.endswith(r"Google\Chrome\User Data") for a in args) and args[-1] == "https://10.1.1.1/", args)
reply = wait("the helper inside Chrome to answer", lambda: os.path.getsize(prefix + "/drive_c/fake/reply.bin") > 4 and json.loads(open(prefix + "/drive_c/fake/reply.bin", "rb").read()[4:]))
check("a helper started by that Chrome sees the keys in use", bool(reply) and reply.get("active") is True, reply)
check("a helper started elsewhere does not", ask("pins")["active"] is False)
os.remove(prefix + "/drive_c/fake/host.txt")

# A second device: the running Chrome doesn't know its key, so a restart is needed and brings the tabs back.
two, key2 = device()
check("second device", ask("pin", site=two).get("status") == "new")
before = set(starts())
check("restart asked from inside Chrome is handed off", ask("chrome").get("ok") is True)
new = wait("Chrome to come back", lambda: [v for k, v in starts().items() if k not in before], 40)
args = new[0] if new else []
flag = next((a for a in args if a.startswith("--ignore-certificate-errors-spki-list=")), "")
check("the new Chrome has both keys and restores the session", sorted(flag.split("=", 1)[-1].split(",")) == sorted([key1, key2]) and "--restore-last-session" in args, args)
tasks = run("tasklist").stdout.decode(errors="replace").lower().count("chrome.exe")
check("the old Chrome is gone", tasks == 1, tasks)
before = set(starts())
check("with the right Chrome running, the shortcut just opens a window", run(exe, "--chrome").returncode == 0)
new = wait("the window", lambda: [v for k, v in starts().items() if k not in before])
check("no flags the second time", new == [[]], new)

check("uninstall", run(exe, "--uninstall", "--quiet").returncode == 0)
time.sleep(1)
check("shortcuts removed", not glob.glob(home + "/**/Chrome with Sesame.lnk", recursive=True))
run("taskkill", "/f", "/im", "chrome.exe")
sys.exit(bad)
