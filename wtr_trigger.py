from http.server import BaseHTTPRequestHandler, HTTPServer
import subprocess

HOST = "127.0.0.1"
PORT = 8765
AHK = r"C:\Users\oktay\Documents\Scripts\wtr_f14.ahk"

class Handler(BaseHTTPRequestHandler):
    def send_cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_cors()
        self.end_headers()

    def do_GET(self):
        if self.path == "/trigger":
            print("WTR trigger received")
            subprocess.Popen(["cmd", "/c", "start", "", AHK], shell=False)

            self.send_response(200)
            self.send_cors()
            self.end_headers()
            self.wfile.write(b"OK")
        else:
            self.send_response(404)
            self.send_cors()
            self.end_headers()

    def log_message(self, format, *args):
        pass

print(f"WTR listener running on http://{HOST}:{PORT}")
HTTPServer((HOST, PORT), Handler).serve_forever()