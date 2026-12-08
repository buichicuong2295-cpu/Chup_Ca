from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent.parent
ASSET = "Ao_Lang_Nhan_Vat"
PAGES = {
    "/": "Demo_Ao_Lang_2D_3D.html",
    "/Demo_Ao_Lang_2D_3D.html": "Demo_Ao_Lang_2D_3D.html",
    "/Demo_Tuong_Tac_Mat_Nuoc.html": "Demo_Tuong_Tac_Mat_Nuoc.html",
}
FILES = {
    f"/{ASSET}/{name}": f"{ASSET}/{name}"
    for name in [
        "nhan-vat.js", "san-ca.js", "models/actions-manifest.json", "vendor/three.module.js", "vendor/GLTFLoader.js",
        "vendor/BufferGeometryUtils.js",
        *(f"models/{character}.glb" for character in ("nam", "nu", "nu_toc_bui", "ong")),
        *(f"portraits/{character}.png" for character in ("nam", "nu", "ong")),
    ]
}
FILES.update({
    f"/Ao_Lang_PSD/{image.name}": f"Ao_Lang_PSD/{image.name}"
    for image in (ROOT / "Ao_Lang_PSD").glob("*.png")
})
MIMES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".png": "image/png", ".glb": "model/gltf-binary", ".json": "application/json; charset=utf-8",
}


class PreviewHandler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.respond(send_body=False)

    def do_GET(self):
        self.respond(send_body=True)

    def respond(self, send_body):
        route = urlsplit(self.path).path
        path = PAGES.get(route) or FILES.get(route)
        if not path:
            self.send_error(404)
            return
        file = ROOT / path
        if not file.is_file():
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", MIMES[file.suffix])
        self.send_header("Content-Length", str(file.stat().st_size))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if send_body:
            with file.open("rb") as source:
                while chunk := source.read(256 * 1024):
                    self.wfile.write(chunk)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8181), PreviewHandler).serve_forever()
