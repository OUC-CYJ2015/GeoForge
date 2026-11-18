#!/usr/bin/env python3
"""安全的静态服务器 — 设置正确 MIME 类型以支持 ES Module"""
import os, sys, functools, mimetypes
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

# ES Module 需要 application/javascript
mimetypes.add_type('application/javascript', '.js')
mimetypes.add_type('application/javascript', '.mjs')

class Handler(SimpleHTTPRequestHandler):
    def guess_type(self, path):
        t, _ = mimetypes.guess_type(path)
        return t or 'application/octet-stream'

if __name__ == '__main__':
    dirs = sys.argv[1:]
    if not dirs:
        print('usage: python serve.py <dir>')
        sys.exit(1)
    os.chdir(dirs[0])
    server = ThreadingHTTPServer(('127.0.0.1', 9876), Handler)
    print(f'Serving {dirs[0]} on http://localhost:9876')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
