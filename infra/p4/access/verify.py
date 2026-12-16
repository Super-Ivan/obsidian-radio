"""Run from 07 src. Only generated local data; no access to NAS."""
import base64,hashlib,http.client,ipaddress,json,os,secrets,shutil,ssl,subprocess,time,uuid,tempfile,socket
from pathlib import Path
from datetime import datetime,timedelta,timezone
from cryptography import x509
from cryptography.hazmat.primitives import hashes,serialization as ser
from cryptography.hazmat.primitives.asymmetric import rsa,ed25519
from playwright.sync_api import sync_playwright

base=Path("output/p4e")
candidate=Path("output/p4g")
work=Path(tempfile.mkdtemp(prefix="access-",dir="output")).resolve()
old=work/"p4e"
new=work/"p4g"
private=work/"private"
private.mkdir()
(work/"data/storage").mkdir(parents=True)
shutil.copytree(base,old)
shutil.copytree(candidate,new)
state=work/"data/storage/.p4-access"
state.write_text('{"v":1,"credential":null,"sessions":[]}')
state.chmod(0o600)
for name in ("password","session"):(private/name).write_text(secrets.token_hex(32))
key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
name=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,"localhost")])
now=datetime.now(timezone.utc)
cert=(x509.CertificateBuilder().issuer_name(name).subject_name(name).public_key(key.public_key())
      .serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1))
      .not_valid_after(now+timedelta(hours=1))
      .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),False)
      .sign(key,hashes.SHA256()))
(private/"cert.pem").write_bytes(cert.public_bytes(ser.Encoding.PEM))
(private/"key.pem").write_bytes(key.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption()))
pin=base64.b64encode(hashlib.sha256(key.public_key().public_bytes(ser.Encoding.DER,ser.PublicFormat.SubjectPublicKeyInfo)).digest()).decode()
ctx=ssl.create_default_context(cafile=str(private/"cert.pem"))
origin="https://127.0.0.1:18443"
bridge="/settings/bridge"
cookie=""
def encode(x):return json.dumps(x,ensure_ascii=False,separators=(",",":")).encode()
def call(path,body=None,status=200,headers=None):
    c=http.client.HTTPSConnection("127.0.0.1",18443,context=ctx,timeout=4)
    try:
        c.request("GET" if body is None else "POST",path,None if body is None else encode(body),
            {"Cookie":cookie,"Content-Type":"application/json",**(headers or {})})
        r=c.getresponse()
        assert r.status==status,(path,r.status,status)
        data=r.read()
        if path=="/auth/login" and status==204:return r.getheader("set-cookie").split(";")[0]
        if status==302:assert r.getheader("Location")=="/#settings"
        if path=="/sender/" and status==200:
            assert "frame-ancestors 'none'" in r.getheader("Content-Security-Policy") and "no-store" in r.getheader("Cache-Control")
        return json.loads(data) if data and "json" in r.getheader("Content-Type","") else data
    finally:c.close()
def start(folder):
    with socket.socket() as sock:sock.bind(("127.0.0.1",18443))
    proc=subprocess.Popen(["node",folder/"serve.mjs"],env={**os.environ,"P4_LOCAL_ROOT":str(work),"OBSIDIAN_RADIO_OWNER_ID":"fixture"})
    for _ in range(70):
        try:
            assert proc.poll() is None
            call("/health")
            return proc
        except ConnectionRefusedError:time.sleep(.1)
    proc.terminate()
    raise RuntimeError("fixture unavailable")
device=ed25519.Ed25519PrivateKey.generate()
item=str(uuid.uuid4())
def deliver(rev,withdraw=False,invalid=False):
    event=dict(schema_version=1,event_id=str(uuid.uuid4()),source_id=source,item_id=item,revision=rev,
        operation="withdraw" if withdraw else "upsert",updated_at=datetime.now(timezone.utc).isoformat(timespec="milliseconds"))
    if not withdraw:
        body="虚构的投递记录"
        event["document"]=dict(title="测试",body=body,format="text/plain",extent="full",
           digest=hashlib.sha256(body.encode()).hexdigest(),allow_edit=False,allow_voice=False)
    stamp=str(int(time.time()*1000))
    sig=device.sign(("delivery.v1\n"+stamp+"\n"+hashlib.sha256(encode(event)).hexdigest()).encode())
    return call(bridge+"/v1/events",event,403 if invalid else 200,{"Cookie":"","X-Feed-Time":stamp,
        "X-Feed-Signature":"bad" if invalid else base64.urlsafe_b64encode(sig).decode().rstrip("=")})
def browser():
    with sync_playwright() as pw:
        def open_profile():
            c=pw.chromium.launch_persistent_context(str(work/"profile"),channel="chrome",headless=True,viewport={"width":360,"height":800},service_workers="block",args=["--ignore-certificate-errors-spki-list="+pin])
            c.route("**/*",lambda r:r.continue_() if r.request.url.startswith(origin+"/") else r.abort())
            t=c.new_page()
            t.set_default_timeout(5000)
            t.goto(origin+"/#settings")
            return c,t
        c,t=open_profile()
        assert t.get_by_role("checkbox").is_checked()
        t.locator("input[type=password]").fill(initial)
        t.locator("button[type=submit]").click()
        t.get_by_text("退出此浏览器",exact=True).wait_for()
        c.close()
        c,t=open_profile()
        t.get_by_text("修改电台口令",exact=True).click()
        assert t.locator("body").evaluate("e=>e.scrollWidth")<=360
        for field,value in [("current",initial),("next",changed),("again",changed)]:
            t.locator('input[name="'+field+'"]').fill(value)
        t.once("dialog",lambda d:d.accept())
        t.get_by_text("保存并重新登录",exact=True).click()
        t.get_by_text("登录收听",exact=True).wait_for()
        t.get_by_role("checkbox").uncheck()
        t.locator("input[type=password]").fill(changed)
        t.locator("button[type=submit]").click()
        t.get_by_text("退出此浏览器",exact=True).wait_for()
        assert c.cookies()[0]["expires"]==-1
        t.get_by_text("退出此浏览器",exact=True).click()
        t.get_by_text("登录收听",exact=True).wait_for()
        c.close()
initial=(private/"password").read_text()
changed=secrets.token_hex(3)
same={"Origin":origin}
for i,folder in enumerate([old,new,new,new]):
    proc=start(folder)
    try:
        if i==0:
            cookie=call("/auth/login",{"password":initial},204)
            fp=call("/settings/certificate")
            pair=call(bridge,{"action":"invite","name":"虚构设备"})["pair"]
            pub=base64.b64encode(device.public_key().public_bytes(ser.Encoding.DER,ser.PublicFormat.SubjectPublicKeyInfo)).decode()
            source=call(bridge+"/v1/pair",{"pair":pair,"publicKey":pub},headers={"Cookie":""})["source_id"]
            assert deliver(1)["status"]=="accepted"
            before=call(bridge)
        elif i==1:
            call("/auth/session",status=401)
            call("/settings/certificate",status=401)
            call("/sender/",status=302)
            call("/auth/login",{"password":initial},403,{"Origin":"https://other.invalid"})
            cookie=call("/auth/login",{"password":initial},204)
            assert call(bridge)==before and call("/settings/certificate")==fp
            assert b"ui.js" in call("/sender/")
            call("/auth/password",{"password":initial,"next":changed},403)
            call("/auth/password",{"password":"wrong","next":changed},400,same)
            call("/auth/password",{"password":initial,"next":changed[:-1]},400,same)
            call("/auth/logout",{},204,same)
            call("/auth/session",status=401)
            cookie=call("/auth/login",{"password":initial,"remember":True},204)
            print("P4e shared cookie rejected; scripts, sender, certificate, history, origin, password checks, logout OK")
        elif i==2:
            assert call(bridge)==before
            other=call("/auth/login",{"password":initial,"remember":True},204,{"Cookie":""})
            call("/auth/revoke-all",{},204,same)
            call("/auth/session",status=401)
            call("/auth/session",status=401,headers={"Cookie":other})
            cookie=call("/auth/login",{"password":initial},204)
            browser()
            call("/auth/session",status=401)
            print("restart, revoke all, browser reopen, six-character change, temporary login and logout OK")
        else:
            call("/auth/login",{"password":initial},401)
            cookie=call("/auth/login",{"password":changed},204)
            assert call(bridge)==before and call("/settings/certificate")==fp
            assert deliver(2,True)["status"]=="accepted"
            assert call("/health")["queue"]=={"queued":0,"running":0}
            print("restart after change, old login rejected, signed withdrawal and zero jobs OK")
    finally:proc.terminate();proc.wait(timeout=8)
