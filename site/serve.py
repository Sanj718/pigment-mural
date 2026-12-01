#!/usr/bin/env python3
"""Pigment Site: a real web page, shown as a wall of pigment, that you can click, scroll and type in.

Run:   python3 serve.py        then open http://localhost:8765/
Use:   http://localhost:8765/?url=https://example.com

The server keeps one hidden Chrome open and works it by remote control (Chrome DevTools Protocol):
  /open?url=...     go to an address
  /frame?after=N    the newest picture of the page, as soon as there is one newer than N
  /input            clicks, scrolling and keys from the wall, passed on to the page
Only this computer can reach it (it listens on 127.0.0.1). No extra libraries are needed.
"""
import atexit, base64, json, os, socket, struct, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, quote
from urllib.request import urlopen

PORT = 8765                 # the wall
with socket.socket() as _s:  # a free port for the hidden Chrome's remote control, so it never meets another Chrome's
    _s.bind(("127.0.0.1", 0)); DEBUG_PORT = _s.getsockname()[1]
HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
SIZE = (1280, 800)          # the screen the page is shown at

# Links that would open a new tab stay in this one, so the wall can follow them.
STAY_IN_TAB = """
addEventListener('click', e => { const a = e.target.closest && e.target.closest('a[target]'); if (a) a.target = '_self'; }, true);
window.open = url => { if (url) location.href = url; return window; };
"""


class WebSocket:
    """Just enough of a WebSocket client to talk to Chrome."""

    def __init__(self, url):
        parts = urlparse(url)
        self.sock = socket.create_connection((parts.hostname, parts.port))
        self.file = self.sock.makefile("rb")
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET {parts.path} HTTP/1.1\r\nHost: {parts.hostname}:{parts.port}\r\nUpgrade: websocket\r\n"
                           f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        if b"101" not in self.file.readline():
            raise ConnectionError("Chrome refused the remote-control connection")
        while self.file.readline().strip():
            pass
        self.lock = threading.Lock()

    def _frame(self, opcode, payload):
        n, mask = len(payload), os.urandom(4)
        head = bytes([0x80 | opcode]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536
                                         else bytes([0x80 | 127]) + struct.pack(">Q", n))
        with self.lock:
            self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

    def send(self, text):
        self._frame(1, text.encode())

    def recv(self):
        message = b""
        while True:
            a, b = self.file.read(2)
            n = b & 0x7F
            if n == 126:
                n = struct.unpack(">H", self.file.read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self.file.read(8))[0]
            payload = self.file.read(n)
            opcode = a & 0x0F
            if opcode == 8:
                raise ConnectionError("Chrome closed the connection")
            if opcode == 9:
                self._frame(10, payload)
                continue
            if opcode in (0, 1, 2):
                message += payload
                if a & 0x80:
                    return message.decode()


class Page:
    """The hidden Chrome tab: takes commands, keeps the newest picture of the page."""

    def __init__(self):
        self.profile = tempfile.mkdtemp(prefix="pigment-site-")
        self.chrome = subprocess.Popen(
            [CHROME, "--headless=new", "--hide-scrollbars", "--no-first-run", "--disable-extensions", "--mute-audio",
             f"--remote-debugging-port={DEBUG_PORT}", f"--user-data-dir={self.profile}",
             f"--window-size={SIZE[0]},{SIZE[1]}", "about:blank"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        atexit.register(self.chrome.terminate)
        target = None
        for _ in range(50):                                 # wait for Chrome to come up
            try:
                tabs = json.load(urlopen(f"http://127.0.0.1:{DEBUG_PORT}/json", timeout=1))
                target = next(t for t in tabs if t["type"] == "page")
                break
            except Exception:
                time.sleep(0.2)
        if not target:
            sys.exit("Chrome did not start")
        self.ws = WebSocket(target["webSocketDebuggerUrl"])
        self.next_id = 0
        self.id_lock = threading.Lock()
        self.fresh = threading.Condition()
        self.picture, self.count, self.url, self.main_frame, self.last_data = b"", 0, "about:blank", None, ""
        threading.Thread(target=self.listen, daemon=True).start()
        self.do("Page.enable")
        self.do("Emulation.setDeviceMetricsOverride", width=SIZE[0], height=SIZE[1], deviceScaleFactor=1, mobile=False)
        self.do("Page.addScriptToEvaluateOnNewDocument", source=STAY_IN_TAB)
        self.do("Page.startScreencast", format="jpeg", quality=85, maxWidth=SIZE[0], maxHeight=SIZE[1], everyNthFrame=1)

    def do(self, method, **params):
        with self.id_lock:
            self.next_id += 1
            self.ws.send(json.dumps({"id": self.next_id, "method": method, "params": params}))

    def listen(self):
        while True:
            try:
                event = json.loads(self.ws.recv())
            except Exception:
                os._exit(1)                                 # Chrome is gone; nothing left to show
            method, params = event.get("method"), event.get("params", {})
            if method == "Page.screencastFrame":
                self.do("Page.screencastFrameAck", sessionId=params["sessionId"])
                if params["data"] != self.last_data:        # Chrome repeats the same picture many times a second
                    self.last_data = params["data"]
                    with self.fresh:
                        self.picture, self.count = base64.b64decode(params["data"]), self.count + 1
                        self.fresh.notify_all()
            elif method == "Page.frameNavigated" and "parentId" not in params["frame"]:
                self.main_frame, self.url = params["frame"]["id"], params["frame"]["url"]
            elif method == "Page.navigatedWithinDocument" and params.get("frameId") == self.main_frame:
                self.url = params["url"]
            elif method == "Page.javascriptDialogOpening":  # an alert would freeze the page
                self.do("Page.handleJavaScriptDialog", accept=True)

    def wait_for_picture(self, after, seconds=20):
        with self.fresh:
            self.fresh.wait_for(lambda: self.count > after, timeout=seconds)
            return (self.picture, self.count, self.url) if self.count > after else None

    def handle(self, e):
        kind = e.get("t")
        if kind == "mouse":
            self.do("Input.dispatchMouseEvent", type=e["k"], x=e["x"], y=e["y"],
                    button="none" if e["k"] == "mouseMoved" and not e.get("down") else "left",
                    buttons=1 if e.get("down") else 0, clickCount=0 if e["k"] == "mouseMoved" else e.get("clicks", 1))
        elif kind == "wheel":
            self.do("Input.dispatchMouseEvent", type="mouseWheel", x=e["x"], y=e["y"], deltaX=e["dx"], deltaY=e["dy"])
        elif kind == "key":
            self.do("Input.dispatchKeyEvent", type=e["k"], key=e["key"], code=e["code"], text=e.get("text", ""),
                    windowsVirtualKeyCode=e.get("vk", 0), nativeVirtualKeyCode=e.get("vk", 0), modifiers=e.get("mod", 0))
        elif kind == "back":
            self.do("Runtime.evaluate", expression="history.back()")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def send(self, code, kind="text/plain", body=b"", extra=()):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in extra:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parts = urlparse(self.path)
        query = parse_qs(parts.query)
        if parts.path in ("/", "/index.html"):
            with open(os.path.join(HERE, "index.html"), "rb") as f:
                return self.send(200, "text/html; charset=utf-8", f.read())
        if parts.path == "/pigment-wall.js":                    # the wall itself, shared with the mural one folder up
            with open(os.path.join(HERE, "..", "pigment-wall.js"), "rb") as f:
                return self.send(200, "text/javascript; charset=utf-8", f.read())
        if parts.path == "/open":
            url = query.get("url", [""])[0]
            if urlparse(url).scheme not in ("http", "https"):
                return self.send(400, body=b"The address must start with http:// or https://")
            page.do("Page.navigate", url=url)
            return self.send(204)
        if parts.path == "/frame":
            got = page.wait_for_picture(int(query.get("after", ["0"])[0]))
            if not got:
                return self.send(204)
            picture, count, url = got
            return self.send(200, "image/jpeg", picture, [("X-Frame", str(count)), ("X-Url", quote(url, safe=":/?#[]@!$&'()*+,;=%-._~"))])
        self.send(404, body=b"Not found")

    def do_POST(self):
        if urlparse(self.path).path != "/input":
            return self.send(404, body=b"Not found")
        try:
            for event in json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)))):
                page.handle(event)
        except Exception as error:
            return self.send(400, body=str(error).encode())
        self.send(204)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    if not os.path.exists(CHROME):
        sys.exit("Google Chrome was not found at " + CHROME)
    page = Page()
    print(f"Pigment Site: http://localhost:{PORT}/   (Ctrl+C to stop)")
    try:
        ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
    except KeyboardInterrupt:
        pass
