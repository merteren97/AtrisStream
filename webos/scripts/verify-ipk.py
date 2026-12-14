"""Verify the actual package without extracting files or running bundled code."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile

version = json.loads(Path("package.json").read_text())["version"]
app = "com.atrishub.atrisstream.webos"
service = app + ".service"
ipk = Path("build", f"{app}_{version}_all.ipk")
archive = subprocess.check_output(["ar", "p", ipk, "data.tar.gz"])
with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
    def read(folder, name):
        return tar.extractfile(f"usr/palm/{folder}/{name}").read()

    ui = "applications/" + app
    backend = "services/" + service
    meta = json.loads(read(ui, "appinfo.json"))
    pkg = json.loads(read(backend, "package.json"))
    assert meta["id"] == app and pkg["name"] == service
    assert meta["version"] == pkg["version"] == version
    assert pkg["main"] == "index.js"
    assert read(backend, pkg["main"]) == Path(backend, pkg["main"]).read_bytes()
    assert json.loads(read(backend, "services.json"))["id"] == service
    html = read(ui, meta["main"])
    assert html.index(b"./webOSTV.js") < html.index(b'type="module"')
    assert hashlib.sha256(read(ui, "webOSTV.js")).hexdigest() == "2e83e028aef8651ef0b79b25a70c7ebc076a36781486a68623634bc0c2162670"
    assets = [f for f in tar.getnames() if "/assets/" in f and f.endswith(".js")]
    assert assets and all(b"127.0.0.1:8789" not in tar.extractfile(f).read() for f in assets)
print(ipk, ipk.stat().st_size, hashlib.sha256(ipk.read_bytes()).hexdigest())
