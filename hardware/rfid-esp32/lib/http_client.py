# Klien HTTP/HTTPS minimal untuk MicroPython ESP32.
# Dibuat sendiri (bukan urequests) karena:
#  - urequests menolak respons "Transfer-Encoding: chunked" yang bisa dikirim Vercel;
#  - butuh timeout socket yang pasti agar alat tidak membeku saat jaringan putus.
# ESP32 tidak membawa bundle sertifikat CA, jadi sertifikat server tidak diverifikasi;
# koneksi tetap terenkripsi TLS dan server tetap mewajibkan token alat.

import socket

MAX_RESPONSE = 16384


def _parse_url(url):
    if url.startswith("https://"):
        tls, rest, port = True, url[8:], 443
    elif url.startswith("http://"):
        tls, rest, port = False, url[7:], 80
    else:
        raise ValueError("URL harus http:// atau https://")
    slash = rest.find("/")
    if slash >= 0:
        host, path = rest[:slash], rest[slash:]
    else:
        host, path = rest, "/"
    colon = host.find(":")
    if colon >= 0:
        port = int(host[colon + 1:])
        host = host[:colon]
    return tls, host, port, path


def _wrap_tls(sock, host):
    try:
        import ssl
    except ImportError:
        import ussl as ssl
    if hasattr(ssl, "SSLContext"):
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.verify_mode = ssl.CERT_NONE
        return ctx.wrap_socket(sock, server_hostname=host)
    return ssl.wrap_socket(sock, server_hostname=host)


def _dechunk(data):
    out = b""
    while data:
        i = data.find(b"\r\n")
        if i < 0:
            break
        size = int(data[:i].split(b";")[0].decode(), 16)
        if size == 0:
            break
        out += data[i + 2:i + 2 + size]
        data = data[i + 4 + size:]
    return out


def request(method, url, body=None, headers=None, timeout=8):
    """Mengembalikan (status_code, body_bytes). Melempar OSError bila jaringan gagal."""
    tls, host, port, path = _parse_url(url)
    addr = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0][-1]
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    raw = b""
    try:
        sock.connect(addr)
        if tls:
            sock = _wrap_tls(sock, host)
        data = body.encode() if isinstance(body, str) else (body or b"")
        lines = [
            "%s %s HTTP/1.1" % (method, path),
            "Host: " + host,
            "Connection: close",
            "User-Agent: ypti-rfid-esp32",
            "Content-Length: %d" % len(data),
        ]
        if headers:
            for key in headers:
                lines.append("%s: %s" % (key, headers[key]))
        sock.write(("\r\n".join(lines) + "\r\n\r\n").encode())
        if data:
            sock.write(data)
        while len(raw) < MAX_RESPONSE:
            chunk = sock.read(512)
            if not chunk:
                break
            raw += chunk
    finally:
        try:
            sock.close()
        except Exception:
            pass

    split = raw.find(b"\r\n\r\n")
    if split < 0:
        raise OSError("Respons server tidak lengkap")
    head = raw[:split]
    payload = raw[split + 4:]
    status = int(head.split(b"\r\n", 1)[0].split(b" ")[1])
    if b"transfer-encoding: chunked" in head.lower():
        payload = _dechunk(payload)
    return status, payload
