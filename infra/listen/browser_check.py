"""Disposable loopback TLS proxy and isolated Chromium profile. No Hub or NAS needed."""
import base64, hashlib, http.client, http.server, ssl, subprocess, tempfile, threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization as ser
from cryptography.hazmat.primitives.asymmetric import rsa
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parent
captures = Path("output/playwright")
captures.mkdir(parents=True,exist_ok=True)
class Gateway(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def serve(self):
        if self.path=="/reader/":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"Reader")
            return
        if self.path=="/favicon.ico":
            self.send_response(204);self.end_headers();return
        assert self.path.startswith("/radio/"), self.path
        c=http.client.HTTPConnection("127.0.0.1",upstream,timeout=4)
        try:
            body=self.rfile.read(int(self.headers.get("Content-Length","0")))
            c.request(self.command,self.path,body,dict(self.headers))
            r=c.getresponse()
            self.send_response(r.status)
            for k,v in r.getheaders():
                if k.lower() not in {"transfer-encoding","connection","date","keep-alive"}:self.send_header(k,v)
            self.end_headers()
            self.wfile.write(r.read())
        except (BrokenPipeError,ConnectionResetError,ssl.SSLEOFError):pass
        finally:c.close()
    do_GET=do_HEAD=do_POST=do_DELETE=serve

with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
    d=Path(folder)
    private=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    name=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,"hub.example.com")])
    now=datetime.now(timezone.utc)
    cert=(x509.CertificateBuilder().issuer_name(name).subject_name(name).public_key(private.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=5))
        .not_valid_after(now+timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("hub.example.com")]),False)
        .sign(private,hashes.SHA256()))
    pin=base64.b64encode(hashlib.sha256(private.public_key().public_bytes(ser.Encoding.DER,ser.PublicFormat.SubjectPublicKeyInfo)).digest()).decode()
    (d/"cert").write_bytes(cert.public_bytes(ser.Encoding.PEM))
    (d/"key").write_bytes(private.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption()))
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),Gateway) as proxy:
        tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(d/"cert",d/"key")
        proxy.socket=tls.wrap_socket(proxy.socket,server_side=True)
        threading.Thread(target=proxy.serve_forever,daemon=True).start()
        origin="https://hub.example.com:"+str(proxy.server_port)
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            upstream=sock.getsockname()[1]
        def grant(action):
            return subprocess.check_output(["node",root/"grant.mjs",action,d/"access.sha256"]).decode().strip()
        key=grant("init")
        server=subprocess.Popen(["node",root/"server.mjs",origin,str(upstream),d/"access.sha256"],stdout=subprocess.PIPE)
        try:
            assert b"ready" in server.stdout.readline()
            b=pw.chromium.launch(channel="chrome",args=["--no-proxy-server","--host-resolver-rules=MAP hub.example.com 127.0.0.1, MAP * ~NOTFOUND","--ignore-certificate-errors-spki-list="+pin])
            ctx=b.new_context(viewport={"width":360,"height":780},service_workers="block")
            ctx.route("**/*",lambda r:r.continue_() if r.request.url.startswith(origin+"/") else r.abort())
            page=ctx.new_page()
            page.set_default_timeout(6000)
            errors=[]
            page.on("pageerror",lambda e:errors.append(e.name))
            page.goto(origin+"/radio/")
            field=page.locator("#key")
            def login(code):
                field.fill(code)
                page.get_by_text("收听",exact=True).click()
            def wait_for_audio(condition):
                for _ in range(70):
                    if page.locator("audio").evaluate("e=>"+condition):return
                    page.wait_for_timeout(80)
                raise AssertionError(condition)
            login("invalid")
            page.get_by_text("播放口令无效",exact=False).wait_for()
            login(key)
            page.locator("#tracks button").nth(1).click()
            wait_for_audio("e.currentTime>0.3")
            page.get_by_text("暂停",exact=True).click()
            page.locator("#next10").click()
            page.locator("#seek").press("ArrowRight")
            wait_for_audio("e.currentTime>10")
            page.reload()
            wait_for_audio("e.currentTime>10")
            assert page.locator("h1:visible").inner_text()=="哪些笔记应该留在本地"
            assert page.evaluate("document.body.scrollWidth")<=360
            page.screenshot(path=captures/"listen-phone.png",full_page=True)
            page.set_viewport_size({"width":1280,"height":800})
            page.screenshot(path=captures/"listen-wide.png",full_page=True)
            page.locator("header a").click()
            expect(page).to_have_url(origin+"/reader/")
            page.go_back()
            page.locator("#prev").click()
            wait_for_audio("!e.paused")
            page.locator("#next").click()
            wait_for_audio("e.currentTime>10")
            page.once("dialog",lambda dialog:dialog.accept())
            page.locator("#forget").click()
            wait_for_audio("e.paused&&e.currentTime<0.1")
            page.locator("#exit").click()
            page.get_by_text("已退出播放。",exact=True).wait_for()
            page.reload()
            field.wait_for()
            login(key)
            page.locator("#play").click()
            wait_for_audio("!e.paused")
            grant("revoke")
            field.wait_for(timeout=16000)
            assert page.locator("audio").evaluate("e=>e.paused&&!e.hasAttribute('src')")
            assert not errors,errors
            print("HTTPS prefix / 360px / play / seek / resume / reader / logout / revoke & stop: OK")
            b.close()
        finally:
            server.terminate()
            server.wait(timeout=8)
            proxy.shutdown()
