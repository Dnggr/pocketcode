"""What the editor server refuses. Run: python3 -m unittest discover -s tests

Every refused request is otherwise valid, and sits next to a control that is allowed, so a test
cannot pass because the request was wrong for some other reason."""
import http.client
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(REPO, "lite", "server.py")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def load_server_module():
    """lite/server.py imported as a module, the way PocketLearn's check-labs.py does."""
    spec = importlib.util.spec_from_file_location("pocketcode_server_under_test", SERVER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Server:
    """lite/server.py in a subprocess on a temp projects folder, a temp state folder and free ports."""

    def __init__(self, state=None):
        self.top = tempfile.mkdtemp(prefix="pc-sec-")
        self.root = os.path.join(self.top, "projects")
        self.state = state or os.path.join(self.top, "state")
        self.outside = os.path.join(self.top, "outside")
        os.makedirs(self.root)
        os.makedirs(self.outside)
        self.port, self.preview_port = free_port(), free_port()
        command = ["python3", SERVER, "--port", str(self.port), "--preview-port", str(self.preview_port),
                   "--root", self.root, "--samples", os.path.join(self.top, "no-samples"), "--state-dir", self.state]
        self.proc = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                if self.request("GET", "/healthz", headers={})[0] == 200:
                    break
            except OSError:
                time.sleep(0.1)
        else:
            self.close()
            raise AssertionError("server did not start")
        self.token = self.read_token()

    def read_token(self):
        try:
            with open(os.path.join(self.state, "token"), encoding="utf-8") as handle:
                return handle.read().strip()
        except OSError:
            return ""

    def headers(self, **extra):
        """What the editor page sends: the custom header, and the token when the server has one."""
        headers = {"X-PocketCode": "1"}
        if self.token:
            headers["X-PocketCode-Token"] = self.token
        headers.update(extra)
        return {k: v for k, v in headers.items() if v is not None}

    def request(self, method, path, body=None, headers=None, port=None, host=None):
        connection = http.client.HTTPConnection("127.0.0.1", port or self.port, timeout=15)
        try:
            data = None if body is None else json.dumps(body).encode("utf-8")
            connection.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            connection.putheader("Host", host or "127.0.0.1:%d" % (port or self.port))
            all_headers = dict(headers if headers is not None else self.headers())
            if data is not None:
                all_headers["Content-Type"] = "application/json"
                all_headers["Content-Length"] = str(len(data))
            for key, value in all_headers.items():
                connection.putheader(key, value)
            connection.endheaders(data)
            answer = connection.getresponse()
            return answer.status, answer.read(), dict(answer.getheaders())
        finally:
            connection.close()

    def api(self, method, path, body=None, **headers):
        status, raw, _ = self.request(method, path, body, self.headers(**headers))
        try:
            return status, json.loads(raw.decode("utf-8"))
        except ValueError:
            return status, raw

    def close(self):
        self.proc.kill()
        self.proc.wait()
        shutil.rmtree(self.top, ignore_errors=True)


class SecurityTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = Server()

    @classmethod
    def tearDownClass(cls):
        cls.s.close()

    def write(self, relative, text):
        full = os.path.join(self.s.root, relative)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8") as handle:
            handle.write(text)
        return full


class Requests(SecurityTest):
    def test_control_page_and_api_work(self):
        status, body = self.s.api("GET", "/api/info")
        self.assertEqual(status, 200, body)
        self.assertIn("previewPort", body)
        self.assertEqual(self.s.api("POST", "/api/new", {"path": "control-dir", "dir": True})[0], 200)

    def test_bad_host_refused(self):
        for host in ("evil.example", "127.0.0.1.evil.example:%d" % self.s.port, "192.168.1.5:%d" % self.s.port):
            status, _, _ = self.s.request("GET", "/api/info", host=host)
            self.assertEqual(status, 403, host)
            status, _, _ = self.s.request("POST", "/api/new", {"path": "by-bad-host", "dir": True}, host=host)
            self.assertEqual(status, 403, host)
        self.assertFalse(os.path.exists(os.path.join(self.s.root, "by-bad-host")))
        self.assertEqual(self.s.request("GET", "/api/info", host="localhost:%d" % self.s.port)[0], 200)

    def test_foreign_origin_refused(self):
        for origin in ("https://evil.example", "http://127.0.0.1.evil.example:%d" % self.s.port, "null"):
            status, _ = self.s.api("POST", "/api/new", {"path": "by-origin", "dir": True}, Origin=origin)
            self.assertEqual(status, 403, origin)
            self.assertEqual(self.s.api("GET", "/api/info", Origin=origin)[0], 403, origin)
        self.assertFalse(os.path.exists(os.path.join(self.s.root, "by-origin")))
        same = "http://127.0.0.1:%d" % self.s.port
        self.assertEqual(self.s.api("GET", "/api/info", Origin=same)[0], 200)

    def test_preview_port_origin_refused_on_api(self):
        """A page served from the preview port is the user's own code: it must not drive the editor."""
        preview = "http://127.0.0.1:%d" % self.s.preview_port
        status, _ = self.s.api("POST", "/api/console", {"kind": "shell", "command": "touch pwned", "dir": ""}, Origin=preview)
        self.assertEqual(status, 403)
        self.assertEqual(self.s.api("GET", "/api/tree", Origin=preview)[0], 403)
        self.assertEqual(self.s.api("GET", "/api/tree", Origin="http://localhost:%d" % self.s.preview_port)[0], 403)
        time.sleep(0.3)
        self.assertFalse(os.path.exists(os.path.join(self.s.root, "pwned")))

    def test_missing_custom_header_refused(self):
        status, _ = self.s.api("POST", "/api/new", {"path": "no-header", "dir": True}, **{"X-PocketCode": None})
        self.assertEqual(status, 403)
        self.assertEqual(self.s.api("GET", "/api/info", **{"X-PocketCode": None})[0], 403)
        self.assertEqual(self.s.api("GET", "/api/info", **{"X-PocketCode": "0"})[0], 403)
        self.assertFalse(os.path.exists(os.path.join(self.s.root, "no-header")))

    def test_preview_port_refuses_post(self):
        status, _, _ = self.s.request("POST", "/api/new", {"path": "via-preview", "dir": True}, port=self.s.preview_port)
        self.assertEqual(status, 405)
        self.assertFalse(os.path.exists(os.path.join(self.s.root, "via-preview")))


class Key(SecurityTest):
    """The key (token): needed for the editor page, the API and downloads on the editor port."""

    def no_key(self, **extra):
        headers = {"X-PocketCode": "1"}
        headers.update(extra)
        return headers

    def test_token_file_private_and_kept(self):
        path = os.path.join(self.s.state, "token")
        self.assertRegex(self.s.token, r"^[A-Za-z0-9_-]{32,}$")
        self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
        again = Server(state=self.s.state)   # a restart: the same key
        try:
            self.assertEqual(again.token, self.s.token)
            self.assertEqual(again.api("GET", "/api/info")[0], 200)
        finally:
            again.close()

    def test_api_needs_key(self):
        # A cookie, even with the right key, is not accepted any more: see OLD_COOKIE in server.py.
        for headers in (self.no_key(), self.no_key(Cookie="pocketcode_token=" + self.s.token),
                        self.no_key(**{"X-PocketCode-Token": self.s.token[:-1] + ("A" if self.s.token[-1] != "A" else "B")})):
            self.assertEqual(self.s.request("GET", "/api/info", headers=headers)[0], 401)
            self.assertEqual(self.s.request("GET", "/api/tree", headers=headers)[0], 401)
            status, _, _ = self.s.request("POST", "/api/console", {"kind": "shell", "command": "touch nokey", "dir": ""}, headers=headers)
            self.assertEqual(status, 401)
        time.sleep(0.3)
        self.assertFalse(os.path.exists(os.path.join(self.s.root, "nokey")))
        # The same request with the key in the header.
        self.assertEqual(self.s.request("GET", "/api/info", headers=self.no_key(**{"X-PocketCode-Token": self.s.token}))[0], 200)

    def test_key_does_not_replace_other_checks(self):
        self.assertEqual(self.s.api("GET", "/api/info", Origin="http://127.0.0.1:%d" % self.s.preview_port)[0], 403)
        self.assertEqual(self.s.api("GET", "/api/info", **{"X-PocketCode": None})[0], 403)
        self.assertEqual(self.s.request("GET", "/api/info", host="evil.example")[0], 403)

    def test_downloads_need_key(self):
        self.write("inside/data.txt", "DATA\n")
        for path in ("/download/inside/data.txt", "/zip/", "/zip/inside"):
            status, raw, _ = self.s.request("GET", path, headers={})
            self.assertEqual(status, 401, path)
            self.assertNotIn(b"DATA", raw)
            self.assertEqual(self.s.request("GET", path)[0], 200, path)

    def test_download_ticket(self):
        self.write("inside/data.txt", "DATA\n")
        status, answer = self.s.api("POST", "/api/ticket", {"path": "/download/inside/data.txt"})
        self.assertEqual(status, 200, answer)
        status, raw, _ = self.s.request("GET", answer["url"], headers={})   # the phone's browser: no key
        self.assertEqual((status, raw), (200, b"DATA\n"))
        ticket = answer["url"].split("?ticket=")[1]
        self.write("inside/other.txt", "OTHER\n")
        self.assertEqual(self.s.request("GET", "/download/inside/other.txt?ticket=" + ticket, headers={})[0], 401)
        expires, signature = ticket.split(".")
        self.assertEqual(self.s.request("GET", "/download/inside/data.txt?ticket=%s.%s" % (int(expires) + 1, signature), headers={})[0], 401)
        self.assertEqual(self.s.request("GET", "/download/inside/data.txt?ticket=1.%s" % signature, headers={})[0], 401)
        self.assertEqual(self.s.api("POST", "/api/ticket", {"path": "/api/info"})[0], 400)
        status, answer = self.s.api("POST", "/api/ticket", {"path": "/zip/"})
        status, raw, _ = self.s.request("GET", answer["url"], headers={})
        self.assertEqual((status, raw[:2]), (200, b"PK"))

    def test_page_and_sign_in(self):
        # The editor page holds nothing secret; without a key in its storage it goes to /signin.
        status, raw, headers = self.s.request("GET", "/", headers={})
        self.assertEqual(status, 200)
        self.assertIn(b"app.js", raw)
        self.assertEqual(headers["Referrer-Policy"], "no-referrer")
        status, raw, _ = self.s.request("GET", "/signin", headers={})
        self.assertEqual(status, 200)
        self.assertIn(b"pocketcode url", raw)
        # The address with the key: a page that puts the key in the page's own storage and
        # replaces the address. No cookie, no Referer.
        status, raw, headers = self.s.request("GET", "/?token=" + self.s.token, headers={})
        self.assertEqual(status, 200)
        self.assertIn(("localStorage.setItem('pocketcode-key',\"%s\")" % self.s.token).encode(), raw)
        self.assertIn(b"location.replace('/'+location.hash)", raw)
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(headers["Referrer-Policy"], "no-referrer")
        self.assertEqual(headers["Cache-Control"], "no-store")
        status, raw, headers = self.s.request("GET", "/?token=" + "Z" * 43, headers={})
        self.assertEqual((status, headers["Location"]), (302, "/signin?bad-key=1"))
        self.assertNotIn(b"Z" * 43, raw)

    def test_old_cookie_is_expired(self):
        """A key cookie from an older version is never accepted, and any answer expires it."""
        for path in ("/", "/healthz", "/signin", "/static/app.js"):
            status, _, headers = self.s.request("GET", path, headers={"Cookie": "a=b; pocketcode_token=" + self.s.token})
            cookie = headers.get("Set-Cookie", "")
            self.assertTrue(cookie.startswith("pocketcode_token=;"), (path, cookie))
            self.assertIn("Max-Age=0", cookie)
        self.assertNotIn("Set-Cookie", self.s.request("GET", "/", headers={})[2])

    def test_health_needs_no_key(self):
        status, raw, _ = self.s.request("GET", "/healthz", headers={})
        self.assertEqual(status, 200)
        health = json.loads(raw)
        self.assertEqual(health["app"], "pocketcode-lite")
        self.assertEqual(health["pid"], self.s.proc.pid)
        self.assertNotIn(self.s.token, raw.decode())
        self.assertEqual(json.loads(self.s.request("GET", "/auth/status", headers={})[1]), {"ok": False})
        cookie_only = {"Cookie": "pocketcode_token=" + self.s.token}
        self.assertEqual(json.loads(self.s.request("GET", "/auth/status", headers=cookie_only)[1]), {"ok": False})
        self.assertEqual(json.loads(self.s.request("GET", "/auth/status")[1]), {"ok": True})

    def test_app_key(self):
        """The app registers its own key through "pocketcode lite --app-token KEY"; the server
        reads the file again, so it works while the server is already running."""
        import hashlib
        import hmac
        app = "A" * 20 + "pp-key_" + "b" * 20
        challenge = "c" * 32
        status, raw, _ = self.s.request("GET", "/healthz?challenge=" + challenge, headers={})
        self.assertEqual(json.loads(raw)["proofs"], [])
        self.assertEqual(self.s.request("GET", "/api/info", headers=self.no_key(**{"X-PocketCode-Token": app}))[0], 401)
        with open(os.path.join(self.s.state, "app-tokens"), "w") as handle:
            handle.write("old-junk\n" + app + "\n")
        self.assertEqual(self.s.request("GET", "/api/info", headers=self.no_key(**{"X-PocketCode-Token": app}))[0], 200)
        self.assertEqual(self.s.request("GET", "/?token=" + app, headers={})[0], 200)
        raw = self.s.request("GET", "/healthz?challenge=" + challenge, headers={})[1]
        proof = hmac.new(app.encode(), challenge.encode(), hashlib.sha256).hexdigest()
        self.assertEqual(json.loads(raw)["proofs"], [proof])
        os.remove(os.path.join(self.s.state, "app-tokens"))
        self.assertEqual(self.s.request("GET", "/api/info", headers=self.no_key(**{"X-PocketCode-Token": app}))[0], 401)


class Escapes(SecurityTest):
    """../ and symbolic links that point out of the projects folder."""

    def setUp(self):
        self.secret = os.path.join(self.s.outside, "secret.txt")
        with open(self.secret, "w") as handle:
            handle.write("TOP SECRET\n")
        self.link = os.path.join(self.s.root, "link")
        if not os.path.lexists(self.link):
            os.symlink(self.s.outside, self.link)
        self.write("inside/ok.txt", "fine\n")

    def assertSecretUntouched(self):
        with open(self.secret) as handle:
            self.assertEqual(handle.read(), "TOP SECRET\n")

    def test_read(self):
        self.assertEqual(self.s.api("GET", "/api/file?path=inside/ok.txt")[0], 200)
        for path in ("../outside/secret.txt", "inside/../../outside/secret.txt", "link/secret.txt", "/../outside/secret.txt"):
            status, body = self.s.api("GET", "/api/file?path=" + path)
            self.assertIn(status, (403, 404), path)
            self.assertNotIn("TOP SECRET", json.dumps(body), path)
        status, raw, _ = self.s.request("GET", "/download/link/secret.txt")
        self.assertIn(status, (403, 404))
        self.assertNotIn(b"TOP SECRET", raw)
        status, raw, _ = self.s.request("GET", "/download/..%2Foutside%2Fsecret.txt")
        self.assertNotIn(b"TOP SECRET", raw)

    def test_write(self):
        self.assertEqual(self.s.api("POST", "/api/file", {"path": "inside/new.txt", "text": "x"})[0], 200)
        for path in ("../outside/secret.txt", "link/secret.txt", "link/new.txt"):
            status, _ = self.s.api("POST", "/api/file", {"path": path, "text": "overwritten"})
            self.assertEqual(status, 403, path)
        self.assertSecretUntouched()
        self.assertFalse(os.path.exists(os.path.join(self.s.outside, "new.txt")))

    def test_rename(self):
        self.write("inside/move-me.txt", "m\n")
        for source, target in (("inside/move-me.txt", "../outside/moved.txt"), ("inside/move-me.txt", "link/moved.txt"),
                               ("link/secret.txt", "inside/stolen.txt"), ("../outside/secret.txt", "inside/stolen.txt")):
            status, _ = self.s.api("POST", "/api/rename", {"from": source, "to": target})
            self.assertEqual(status, 403, (source, target))
        self.assertFalse(os.path.exists(os.path.join(self.s.outside, "moved.txt")))
        self.assertFalse(os.path.exists(os.path.join(self.s.root, "inside", "stolen.txt")))
        self.assertSecretUntouched()
        self.assertEqual(self.s.api("POST", "/api/rename", {"from": "inside/move-me.txt", "to": "inside/moved.txt"})[0], 200)

    def test_delete(self):
        for path in ("../outside/secret.txt", "link/secret.txt", "inside/../../outside/secret.txt"):
            status, _ = self.s.api("POST", "/api/delete", {"path": path})
            self.assertEqual(status, 403, path)
        self.assertSecretUntouched()

    def test_delete_link_removes_only_the_link(self):
        other = os.path.join(self.s.root, "link2")
        os.symlink(self.s.outside, other)
        self.assertEqual(self.s.api("POST", "/api/delete", {"path": "link2"})[0], 200)
        self.assertFalse(os.path.lexists(other))
        self.assertSecretUntouched()

    def test_zip(self):
        status, raw, _ = self.s.request("GET", "/zip/")
        self.assertEqual(status, 200)
        self.assertEqual(raw[:2], b"PK")
        self.assertNotIn(b"TOP SECRET", raw)
        import io
        import zipfile
        names = zipfile.ZipFile(io.BytesIO(raw)).namelist()
        self.assertFalse([n for n in names if "secret" in n], names)
        for path in ("/zip/link", "/zip/..", "/zip/..%2Foutside"):
            status, raw, _ = self.s.request("GET", path)
            self.assertNotEqual(status, 200, path)
            self.assertNotIn(b"TOP SECRET", raw, path)

    def test_preview_port(self):
        status, raw, _ = self.s.request("GET", "/link/secret.txt", headers={}, port=self.s.preview_port)
        self.assertEqual(status, 403)
        self.assertNotIn(b"TOP SECRET", raw)
        status, raw, _ = self.s.request("GET", "/../outside/secret.txt", headers={}, port=self.s.preview_port)
        self.assertNotIn(b"TOP SECRET", raw)
        self.assertEqual(self.s.request("GET", "/inside/ok.txt", headers={}, port=self.s.preview_port)[0], 200)


class Preview(SecurityTest):
    """The preview port serves the user's web pages to any app on the phone, without the key:
    never hidden files (.env, .git) or databases."""

    def get(self, path):
        return self.s.request("GET", path, headers={}, port=self.s.preview_port)

    def test_hidden_and_databases_refused(self):
        self.write("site/index.html", "<h1>ok</h1>")
        self.write("site/.env", "SECRET=1")
        self.write(".git/config", "SECRET=2")
        self.write("site/.hidden/page.html", "SECRET=3")
        self.write("site/shop.db", "SECRET=4")
        self.write("site/Shop.SQLite", "SECRET=5")
        self.write("site/x.sqlite3", "SECRET=6")
        self.write("site/shop.db-wal", "SECRET=7")
        os.symlink(os.path.join(self.s.root, ".git"), os.path.join(self.s.root, "site", "pub"))
        os.symlink(os.path.join(self.s.root, "site", "shop.db"), os.path.join(self.s.root, "site", "shop.txt"))
        self.assertEqual(self.get("/site/index.html")[0], 200)
        for path in ("/site/.env", "/.git/config", "/site/.hidden/page.html", "/site/%2Eenv", "/site/shop.db", "/site/Shop.SQLite",
                     "/site/x.sqlite3", "/site/shop.db-wal", "/site/pub/config", "/site/shop.txt", "/.git/", "/site/.hidden/"):
            status, raw, _ = self.get(path)
            self.assertIn(status, (403, 404), path)
            self.assertNotIn(b"SECRET", raw, path)
        status, raw, _ = self.get("/site/")
        self.assertEqual(status, 200)   # site/ has index.html
        os.remove(os.path.join(self.s.root, "site", "index.html"))
        status, raw, _ = self.get("/site/")
        self.assertEqual(status, 200)
        for name in (b".env", b".hidden", b"shop.db", b"Shop.SQLite", b"shop.db-wal"):
            self.assertNotIn(name, raw)


class Files(SecurityTest):
    def test_large_download_streams_whole(self):
        data = os.urandom(3 * 1024 * 1024 + 17)
        with open(os.path.join(self.s.root, "big.bin"), "wb") as handle:
            handle.write(data)
        status, raw, headers = self.s.request("GET", "/download/big.bin")
        self.assertEqual(status, 200)
        self.assertEqual(raw, data)
        self.assertEqual(headers["Content-Length"], str(len(data)))
        status, raw, headers = self.s.request("HEAD", "/download/big.bin")
        self.assertEqual((status, raw, headers["Content-Length"]), (200, b"", str(len(data))))

    def test_parts_of_a_file(self):
        """A <video> or <audio> can be moved forward, and a broken-off download goes on."""
        data = bytes(range(256)) * 40
        with open(os.path.join(self.s.root, "clip.mp4"), "wb") as handle:
            handle.write(data)

        def part(value, path="/clip.mp4", port=self.s.preview_port):
            headers = {"Range": value} if port == self.s.preview_port else self.s.headers(Range=value)
            return self.s.request("GET", path, headers=headers, port=port)

        size = len(data)
        for value, first, last in (("bytes=0-", 0, size - 1), ("bytes=100-199", 100, 199), ("bytes=%d-" % (size - 5), size - 5, size - 1),
                                   ("bytes=-7", size - 7, size - 1), ("bytes=10-999999", 10, size - 1)):
            status, raw, headers = part(value)
            self.assertEqual((status, headers["Content-Range"], len(raw)), (206, "bytes %d-%d/%d" % (first, last, size), int(headers["Content-Length"])), value)
            self.assertEqual(raw, data[first:last + 1], value)
        status, raw, headers = part("bytes=%d-" % size)
        self.assertEqual((status, headers["Content-Range"]), (416, "bytes */%d" % size))
        for value in ("bytes=0-1,5-6", "lines=1-2", "bytes=9-3", "bytes=-", "bytes=a-b"):   # the whole file is right then
            status, raw, _ = part(value)
            self.assertEqual((status, raw), (200, data), value)
        self.assertEqual(part("bytes=5-6", "/download/clip.mp4", self.s.port)[:2], (206, data[5:7]))
        self.write("p.html", "<h1>x</h1>")
        self.assertEqual(part("bytes=0-3", "/p.html")[0], 200)   # its reload script makes it another file
        self.assertEqual(self.s.request("HEAD", "/clip.mp4", headers={}, port=self.s.preview_port)[2]["Accept-Ranges"], "bytes")

    def test_downloads_keep_their_name(self):
        name = "café \u65e5\u672c 'x'.txt"
        self.write("d\u00e9/" + name, "x")
        from urllib.parse import quote
        _, _, headers = self.s.request("GET", "/download/" + quote("d\u00e9/" + name))
        self.assertEqual(headers["Content-Disposition"], "attachment; filename=\"caf_ __ _x_.txt\"; filename*=UTF-8''" + quote(name, safe=""))
        status, raw, headers = self.s.request("HEAD", "/zip/" + quote("d\u00e9"))
        self.assertEqual((status, raw), (200, b""))
        self.assertIn("filename*=UTF-8''d%C3%A9.zip", headers["Content-Disposition"])

    def test_missing_preview_page_says_what_was_meant(self):
        self.write("site/About.html", "x")
        status, raw, headers = self.s.request("GET", "/site/about.html", headers={}, port=self.s.preview_port)
        self.assertEqual(status, 404)
        self.assertIn("text/html", headers["Content-Type"])
        self.assertIn(b'<a href="About.html">About.html</a>', raw)
        status, raw, _ = self.s.request("GET", "/site/%3Cscript%3Ex", headers={}, port=self.s.preview_port)
        self.assertEqual(status, 404)
        self.assertNotIn(b"<script>", raw)
        self.write("site/.Env", "secret")
        status, raw, _ = self.s.request("GET", "/site/.env", headers={}, port=self.s.preview_port)
        self.assertEqual(status, 404)
        self.assertNotIn(b".Env", raw)

    def test_import_reloads_an_open_preview(self):
        def version():
            return json.loads(self.s.request("GET", "/__pocketcode/version", headers={}, port=self.s.preview_port)[1])["version"]
        before = version()
        self.assertEqual(self.s.api("POST", "/api/upload", {"path": "pic.png", "data": "eA=="})[0], 200)
        self.assertGreater(version(), before)

    def test_preview_html_gets_reload_script(self):
        self.write("page/index.html", "<h1>Hi</h1>")
        status, raw, headers = self.s.request("GET", "/page/index.html", headers={}, port=self.s.preview_port)
        self.assertEqual(status, 200)
        self.assertTrue(raw.startswith(b"<h1>Hi</h1>"))
        self.assertIn(b"__pocketcode/version", raw)
        self.assertEqual(int(headers["Content-Length"]), len(raw))
        status, raw, headers = self.s.request("HEAD", "/page/index.html", headers={}, port=self.s.preview_port)
        self.assertEqual(raw, b"")


class LabJson(unittest.TestCase):
    """What PocketLearn sends is checked before anything is written or run."""

    @classmethod
    def setUpClass(cls):
        cls.server = load_server_module()

    def good(self):
        return {"id": "t-lab", "title": "T", "course": "python", "file": "main.py", "starter": "",
                "tests": [{"name": "one", "stdin": "", "args": [], "stdout": "x\n"}]}

    def refused(self, lab, lab_id="t-lab"):
        with self.assertRaises(self.server.ApiError):
            self.server.valid_lab(lab, lab_id)

    def test_control(self):
        self.assertEqual(self.server.valid_lab(self.good(), "t-lab")["file"], "main.py")

    def test_malformed(self):
        self.refused("not a lab")
        self.refused([])
        self.refused(None)
        self.refused(self.good(), "other-id")
        for name in ("../evil.py", "a/b.py", ".bashrc", "x.exe", "", None, "a" * 50 + ".py"):
            lab = self.good()
            lab["file"] = name
            self.refused(lab)
        for tests in ([], None, "x", [{"name": "n"}], [{"stdout": "x"}], ["x"],
                      [{"name": "n", "stdout": "x", "args": "not a list"}], [{"name": "n", "stdout": "x", "args": [1]}],
                      [{"name": "n", "contains": "("}], [{"name": "n", "query": "select 1", "rows": "x"}]):
            lab = self.good()
            lab["tests"] = tests
            self.refused(lab)
        lab = self.good()
        lab["tests"] = lab["tests"] * 31
        self.refused(lab)


if __name__ == "__main__":
    unittest.main()
