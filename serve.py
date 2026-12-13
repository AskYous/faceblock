#!/usr/bin/env python3
"""Dev server for faceblock.

Only exists to serve the static files with the MIME types the browser needs
(`.wasm` must be application/wasm or WebAssembly.instantiateStreaming fails).
Nothing here handles or stores photos.

    python3 serve.py            # http://localhost:8788  (camera works on localhost)
    opentunnel route add 8788   # https://<random>.opentunnel.xyz  (camera works on your phone)
"""
import http.server
import os
import sys

PORT = int(os.environ.get("PORT", "8788"))
ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".mjs": "text/javascript",
        ".js": "text/javascript",
        ".tflite": "application/octet-stream",
        ".webmanifest": "application/manifest+json",
        ".json": "application/json",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main():
    handler = lambda *a, **kw: Handler(*a, directory=ROOT, **kw)  # noqa: E731
    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler) as httpd:
        print(f"faceblock on http://localhost:{PORT}  (root {ROOT})", file=sys.stderr)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
