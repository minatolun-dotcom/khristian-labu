#!/usr/bin/env python3
"""Local dev server: public web files only, never cached by the browser.

Unlike `python -m http.server`, every response carries `Cache-Control: no-store`,
so edits to index.html / app.js / styles.css / songs.json / sw.js show up on a plain reload.

    python3 scripts/serve_dev.py [port]          # http://localhost:8080 (localhost only)
    python3 scripts/serve_dev.py [port] --lan    # same Wi-Fi phone testing (public web files only)

Only the public web-app files and assets/ are served. Dotfiles, secrets,
keystores, workers/, backups/, scripts/, android/ and security-audit/ return 404.
"""
import os
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, 'web')
WEB_REAL = os.path.realpath(WEB)
ASSETS_REAL = os.path.realpath(os.path.join(ROOT, 'assets'))

PUBLIC_FILES = {
    'index.html', 'app.js', 'cloud-sync.js', 'updater.js', 'admin-review.js', 'account-sync.js', 'share.js', 'styles.css',
    'presentation.css', 'presentation-core.js', 'presentation.js',
    'presenter.html', 'presenter.js', 'projection.html', 'projection.js',
    'studio.js', 'logo.png', 'favicon.png', 'icon-192.png', 'icon-512.png',
    'manifest.webmanifest', 'sw.js', 'songs.json', 'songs.json.gzip',
    'groups.json', 'chords.json', 'chord-suggestions.json', 'version.json',
}

# The app registers sw.js on every host. In dev that worker would serve cached
# shell/corpus and hide our edits, so serve a network-only worker instead: it clears
# all Cache Storage on activation and never answers a fetch from cache.
DEV_SW = """
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.map(k => caches.delete(k)));
  await self.clients.claim();
})()));
// no fetch handler: the network stays authoritative during local development
""".lstrip()


def is_public_path(raw_path):
    path = urlsplit(raw_path).path
    if not path.startswith('/'):
        return False
    try:
        decoded = unquote(path)
    except Exception:
        return False
    if '\x00' in decoded or '\\' in decoded:
        return False
    parts = [part for part in decoded.split('/') if part]
    if any(part in ('.', '..') or part.startswith('.') for part in parts):
        return False
    if not parts:
        return True  # / serves index.html
    rel = '/'.join(parts)
    if rel in PUBLIC_FILES:
        candidate = os.path.realpath(os.path.join(WEB, *parts))
        return candidate.startswith(WEB_REAL + os.sep) and os.path.isfile(candidate)
    if rel.startswith('assets/'):
        candidate = os.path.realpath(os.path.join(ROOT, *parts))
        return candidate.startswith(ASSETS_REAL + os.sep) and os.path.isfile(candidate)
    return False


class NoStoreHandler(SimpleHTTPRequestHandler):
    # python's mime table lacks these, and .gzip must not be served as an archive.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        '.avif': 'image/avif',
        '.gzip': 'application/gzip',
        '.json': 'application/json',
        '.webmanifest': 'application/manifest+json',
        '.woff2': 'font/woff2',
        '.js': 'text/javascript',
    }

    def _serve_dev_sw(self, head_only=False):
        body = DEV_SW.encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/javascript')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def do_GET(self):
        if urlsplit(self.path).path == '/sw.js':
            return self._serve_dev_sw()
        if not is_public_path(self.path):
            self.send_error(404, 'Not Found')
            return
        super().do_GET()

    def do_HEAD(self):
        if urlsplit(self.path).path == '/sw.js':
            return self._serve_dev_sw(head_only=True)
        if not is_public_path(self.path):
            self.send_error(404, 'Not Found')
            return
        super().do_HEAD()

    def translate_path(self, path):
        p = urlsplit(path).path
        rel = unquote(p).lstrip('/')
        if not rel:
            rel = 'index.html'
        if rel.startswith('assets/'):
            return os.path.join(ROOT, *rel.split('/'))
        return os.path.join(WEB, *rel.split('/'))

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()


def lan_ips():
    """Best-effort local IPv4 addresses so a phone on the same Wi-Fi can connect."""
    ips = set()
    try:
        import socket
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('192.168.1.1', 80))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        import subprocess
        out = subprocess.run(['hostname', '-I'], capture_output=True, text=True, timeout=2).stdout
        for ip in out.split():
            if '.' in ip:
                ips.add(ip)
    except Exception:
        pass
    return sorted(ips)


def parse_args(argv):
    lan = False
    rest = []
    for arg in argv:
        if arg == '--lan':
            lan = True
        elif arg in ('0.0.0.0', 'lan'):
            lan = True
        elif arg in ('127.0.0.1', 'localhost'):
            continue
        else:
            rest.append(arg)
    if len(rest) > 1:
        raise SystemExit('usage: python3 scripts/serve_dev.py [port] [--lan]')
    port = int(rest[0]) if rest else 8080
    return port, ('0.0.0.0' if lan else '127.0.0.1')


def main():
    port, host = parse_args(sys.argv[1:])
    handler = partial(NoStoreHandler, directory=WEB)
    with ThreadingHTTPServer((host, port), handler) as httpd:
        print(f'serving public web files from {ROOT} at http://localhost:{port} (no-store)', flush=True)
        if host == '0.0.0.0':
            print('  LAN mode: only public web files are served (secrets and backups return 404)', flush=True)
            for ip in lan_ips():
                print(f'  phone (same Wi-Fi): http://{ip}:{port}', flush=True)
        httpd.serve_forever()


if __name__ == '__main__':
    main()
