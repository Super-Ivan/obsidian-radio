"""Radio P4 quiescent snapshot. Always run as the owning NAS user."""
from pathlib import Path
import sqlite3, tarfile, hashlib, tempfile, shutil, time, os, json

os.umask(0o077)
home=Path.home()/"radio-p4"
assert Path.cwd().resolve()==home and (home/"current").resolve().parent==home/"releases"
if json.loads((home/"state/last.json").read_text())["pending"]:
    raise SystemExit("Postpone backup until the outbox drains")
name="p4-"+time.strftime("%Y%m%dT%H%M%SZ",time.gmtime())
target=home/"backups"/(name+".tar.gz")
dbs=["data/radio.sqlite","state/inbox/bridge.sqlite","state/public/bridge.sqlite"]
with tempfile.TemporaryDirectory(dir=home/"backups") as tmp:
    root=Path(tmp)
    for file in dbs:
        dest=root/file
        dest.parent.mkdir(parents=True,exist_ok=True)
        src=sqlite3.connect("file:"+file+"?mode=ro",uri=True)
        out=sqlite3.connect(dest)
        src.backup(out)
        src.close()
        out.close()
    with tarfile.open(target,"x:gz") as tar:
        for file in dbs: tar.add(root/file,arcname=file)
        for p in ["private","samples","export","compose.yaml","current","snapshot.py","rollback.sh",str(Path("current").readlink())]:
            tar.add(p,arcname=p)
        tar.add("data/storage",arcname="data/storage")
    with tarfile.open(target,"r:gz") as tar:
        for file in dbs:
            recovered=root/"restored.db"
            with tar.extractfile(file) as data,recovered.open("wb") as out:
                shutil.copyfileobj(data,out)
            db=sqlite3.connect(recovered)
            assert db.execute("pragma integrity_check").fetchone()==("ok",)
            if file.startswith("data/"):
                assert db.execute("select count(*) from jobs").fetchone()==(0,)
                print("verified jobs=0")
            db.close()
            print(file,"restored integrity ok")
digest=hashlib.sha256(target.read_bytes()).hexdigest()
Path(str(target)+".sha256").write_text(digest+"  "+str(target.relative_to(home))+"\n")
print(target.name,digest)
