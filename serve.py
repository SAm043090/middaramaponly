#!/usr/bin/env python3
"""Zero-dependency local HTTP server for Middara AI Simulator (Windows / macOS / Linux)."""
import functools
import http.server
import mimetypes
import os
import socketserver
import sys
import webbrowser

DEFAULT_PORT = 8765
DIRECTORY = os.path.dirname(os.path.abspath(__file__))

# Windows registries sometimes map .js to text/plain, which makes browsers refuse ES modules.
mimetypes.add_type('application/javascript', '.js')
mimetypes.add_type('application/json', '.json')
mimetypes.add_type('text/css', '.css')
mimetypes.add_type('image/webp', '.webp')
mimetypes.add_type('image/svg+xml', '.svg')


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        path = self.path.split('?', 1)[0].lower()
        if path.endswith(('.html', '.js', '.css', '.json', '/')):
            self.send_header('Cache-Control', 'no-store, must-revalidate')
        super().end_headers()

    def log_message(self, format, *args):
        pass  # keep the console quiet


def parse_port():
    for i, arg in enumerate(sys.argv):
        if arg == '--port' and i + 1 < len(sys.argv):
            return int(sys.argv[i + 1])
    return DEFAULT_PORT


def main():
    handler = functools.partial(NoCacheHandler, directory=DIRECTORY)
    socketserver.TCPServer.allow_reuse_address = True
    start_port = parse_port()
    httpd = None
    port = start_port
    for candidate in range(start_port, start_port + 10):
        try:
            httpd = socketserver.TCPServer(('127.0.0.1', candidate), handler)
            port = candidate
            break
        except OSError:
            continue
    if httpd is None:
        print(f'Could not open any port from {start_port} to {start_port + 9}. Close other programs and try again.')
        sys.exit(1)

    url = f'http://127.0.0.1:{port}/index.html'
    print(f'Middara AI Simulator running at {url}')
    print('Keep this window open while playing. Press Ctrl+C (or close the window) to stop.')
    if '--no-browser' not in sys.argv:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')
    finally:
        httpd.server_close()


if __name__ == '__main__':
    main()
