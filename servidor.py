#!/usr/bin/env python3
"""Servidor local para Escáner PDF (necesario para que funcionen OCR y workers)."""
import http.server, socketserver, webbrowser, os, sys, threading

os.chdir(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8790

class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache'); super().end_headers()
    def log_message(self, *a): pass

socketserver.TCPServer.allow_reuse_address = True
socketserver.TCPServer.request_queue_size = 64  # la página pide varios archivos a la vez
with socketserver.ThreadingTCPServer(('127.0.0.1', PORT), H) as s:
    url = f'http://localhost:{PORT}/'
    print(f'Escáner PDF corriendo en {url}  (Ctrl+C para salir)')
    if '--no-open' not in sys.argv:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try: s.serve_forever()
    except KeyboardInterrupt: pass
