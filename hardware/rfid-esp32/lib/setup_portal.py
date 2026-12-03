# Portal setup alat: ESP32 memancarkan WiFi sendiri (Access Point) + halaman web di 192.168.4.1.
# DNS palsu menjawab semua nama domain ke 192.168.4.1 sehingga HP/laptop menampilkan
# halaman setup otomatis (captive portal), seperti login WiFi hotel.
# Admin memilih WiFi pabrik, mengisi sandi, alamat server web, dan token alat, lalu Simpan.

import network
import socket
import select
import time
import machine
import ujson

AP_IP = "192.168.4.1"
SETTINGS_FILE = "/settings.json"


# ------------------------------------------------------------------------------
# Penyimpanan pengaturan
# ------------------------------------------------------------------------------
def load_settings():
    try:
        with open(SETTINGS_FILE) as f:
            data = ujson.load(f)
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def save_settings(data):
    with open(SETTINGS_FILE, "w") as f:
        ujson.dump(data, f)


def settings_ready(data):
    return bool(data.get("ssid") and data.get("server") and data.get("token"))


# ------------------------------------------------------------------------------
# Utilitas teks
# ------------------------------------------------------------------------------
def _unquote(raw):
    raw = raw.replace(b"+", b" ")
    out = bytearray()
    i = 0
    n = len(raw)
    while i < n:
        c = raw[i]
        if c == 0x25 and i + 2 < n:
            try:
                out.append(int(raw[i + 1:i + 3].decode(), 16))
                i += 3
                continue
            except ValueError:
                pass
        out.append(c)
        i += 1
    return bytes(out).decode()


def _parse_form(body):
    form = {}
    for pair in body.split(b"&"):
        if not pair:
            continue
        eq = pair.find(b"=")
        if eq < 0:
            form[_unquote(pair)] = ""
        else:
            form[_unquote(pair[:eq])] = _unquote(pair[eq + 1:])
    return form


def _esc(text):
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _is_hex32(text):
    if len(text) != 32:
        return False
    for ch in text:
        if ch not in "0123456789abcdef":
            return False
    return True


# ------------------------------------------------------------------------------
# DNS captive
# ------------------------------------------------------------------------------
def _dns_reply(query, ip_bytes):
    if len(query) < 12:
        return None
    i = 12
    while i < len(query) and query[i] != 0:
        i += query[i] + 1
    end = i + 5  # byte nol + QTYPE(2) + QCLASS(2)
    if end > len(query):
        return None
    return (
        query[:2] + b"\x81\x80" + query[4:6] + query[4:6] + b"\x00\x00\x00\x00"
        + query[12:end]
        + b"\xc0\x0c\x00\x01\x00\x01\x00\x00\x00\x3c\x00\x04" + ip_bytes
    )


# ------------------------------------------------------------------------------
# Halaman HTML
# ------------------------------------------------------------------------------
STYLE = (
    "body{font-family:sans-serif;background:#F8FAFC;color:#0F172A;margin:0;padding:16px}"
    "main{max-width:420px;margin:0 auto;background:#fff;border:1px solid #E2E8F0;border-radius:8px;padding:16px}"
    "h1{font-size:18px;margin:0 0 4px}p{font-size:13px;color:#334155;line-height:1.5}"
    "label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}"
    "input,select{width:100%;box-sizing:border-box;min-height:44px;font-size:15px;padding:8px;"
    "border:1px solid #CBD5E1;border-radius:6px;background:#fff}"
    "button{width:100%;min-height:44px;margin-top:16px;font-size:15px;font-weight:600;color:#fff;"
    "background:#1E40AF;border:0;border-radius:6px}"
    "a{color:#1E40AF;font-size:13px}.err{color:#991B1B;font-weight:600}.hint{font-size:12px;color:#475569}"
)


def _page(title, inner):
    return (
        "<!DOCTYPE html><html lang=\"id\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
        "<title>" + _esc(title) + "</title><style>" + STYLE + "</style></head><body><main>"
        + inner + "</main></body></html>"
    )


def _form_page(settings, networks, device_id, error=""):
    current_ssid = settings.get("ssid", "")
    options = ["<option value=\"\">Pilih WiFi...</option>"]
    for ssid, rssi in networks:
        sel = " selected" if ssid == current_ssid else ""
        options.append(
            "<option value=\"%s\"%s>%s (%d dBm)</option>" % (_esc(ssid), sel, _esc(ssid), rssi)
        )
    token_hint = "Kosongkan bila tidak diganti (token tersimpan berakhiran %s)." % _esc(
        settings.get("token", "")[-4:]
    ) if settings.get("token") else "Salin dari menu Stasiun RFID di web."
    pass_hint = "Kosongkan bila WiFi sama dan sandi tidak berubah." if current_ssid else ""

    inner = (
        "<h1>Setup Alat RFID</h1><p>" + _esc(device_id) + ". Hubungkan alat ke WiFi pabrik dan server web.</p>"
        + ("<p class=\"err\">" + _esc(error) + "</p>" if error else "")
        + "<form method=\"post\" action=\"/save\">"
        "<label for=\"ssid\">WiFi Pabrik (2.4 GHz)</label>"
        "<select id=\"ssid\" name=\"ssid\">" + "".join(options) + "</select>"
        "<a href=\"/scan\">Cari ulang WiFi</a>"
        "<label for=\"ssid_manual\">Atau ketik nama WiFi</label>"
        "<input id=\"ssid_manual\" name=\"ssid_manual\" autocomplete=\"off\" autocapitalize=\"none\">"
        "<label for=\"password\">Sandi WiFi</label>"
        "<input id=\"password\" name=\"password\" type=\"password\" autocomplete=\"off\">"
        "<div class=\"hint\">" + pass_hint + "</div>"
        "<label for=\"server\">Alamat Server Web</label>"
        "<input id=\"server\" name=\"server\" value=\"" + _esc(settings.get("server", ""))
        + "\" placeholder=\"https://nama-app.vercel.app\" autocomplete=\"off\" autocapitalize=\"none\">"
        "<label for=\"token\">Token Alat</label>"
        "<input id=\"token\" name=\"token\" autocomplete=\"off\" autocapitalize=\"none\" spellcheck=\"false\">"
        "<div class=\"hint\">" + token_hint + "</div>"
        "<button type=\"submit\">Simpan dan Hubungkan</button></form>"
    )
    return _page("Setup Alat RFID", inner)


def _saved_page(ssid):
    return _page(
        "Tersimpan",
        "<h1>Pengaturan Tersimpan</h1><p>Alat menyala ulang lalu tersambung ke WiFi <b>" + _esc(ssid)
        + "</b>. WiFi setup ini akan hilang.</p><p>Sambungkan kembali perangkat ini ke internet, lalu buka "
        "menu Stasiun RFID di web. Status alat harus berubah menjadi Online.</p>"
        "<p>Bila LCD menampilkan WiFi Gagal, alat membuka WiFi setup ini lagi.</p>",
    )


# ------------------------------------------------------------------------------
# HTTP server
# ------------------------------------------------------------------------------
def _send(conn, status, body="", content_type="text/html; charset=utf-8", location=None):
    data = body.encode()
    head = "HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nCache-Control: no-store\r\nConnection: close\r\n" % (
        status, content_type, len(data))
    if location:
        head += "Location: " + location + "\r\n"
    conn.write((head + "\r\n").encode())
    if data:
        conn.write(data)


def _read_request(conn):
    raw = b""
    while b"\r\n\r\n" not in raw and len(raw) < 4096:
        chunk = conn.recv(512)
        if not chunk:
            break
        raw += chunk
    split = raw.find(b"\r\n\r\n")
    if split < 0:
        return None, None, b""
    head = raw[:split]
    body = raw[split + 4:]
    parts = head.split(b"\r\n", 1)[0].split(b" ")
    if len(parts) < 2:
        return None, None, b""
    length = 0
    for line in head.split(b"\r\n")[1:]:
        if line.lower().startswith(b"content-length:"):
            try:
                length = int(line[15:].strip())
            except ValueError:
                length = 0
    length = min(length, 2048)
    while len(body) < length:
        chunk = conn.recv(512)
        if not chunk:
            break
        body += chunk
    path = parts[1].decode()
    q = path.find("?")
    if q >= 0:
        path = path[:q]
    return parts[0].decode(), path, body


def _scan_networks(sta):
    found = {}
    try:
        for net in sta.scan():
            ssid = net[0].decode() if isinstance(net[0], bytes) else net[0]
            if ssid and (ssid not in found or net[3] > found[ssid]):
                found[ssid] = net[3]
    except Exception as e:
        print("[SETUP] Scan WiFi gagal:", e)
    nets = [(k, found[k]) for k in found]
    nets.sort(key=lambda x: -x[1])
    return nets[:20]


def run(config, show, reason=""):
    """Menjalankan portal setup sampai admin menyimpan pengaturan. Selalu berakhir dengan machine.reset()."""
    settings = load_settings()
    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    try:
        sta.disconnect()
    except Exception:
        pass
    show("Cari WiFi...", "Mohon tunggu")
    networks = _scan_networks(sta)

    ap = network.WLAN(network.AP_IF)
    ap.active(True)
    try:
        ap.config(essid=config.SETUP_AP_SSID, password=config.SETUP_AP_PASSWORD,
                  authmode=network.AUTH_WPA_WPA2_PSK)
    except Exception:
        ap.config(essid=config.SETUP_AP_SSID, password=config.SETUP_AP_PASSWORD, authmode=3)
    time.sleep_ms(300)
    ip = ap.ifconfig()[0] or AP_IP
    ip_bytes = bytes(int(x) for x in ip.split("."))
    print("[SETUP] WiFi setup aktif:", config.SETUP_AP_SSID, ip, reason)
    show("WiFi Setup:", config.SETUP_AP_SSID)

    dns = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    dns.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    dns.bind(("0.0.0.0", 53))

    web = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    web.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    web.bind(("0.0.0.0", 80))
    web.listen(3)

    poller = select.poll()
    poller.register(dns, select.POLLIN)
    poller.register(web, select.POLLIN)

    started = time.ticks_ms()
    last_hint = 0
    hint_idx = 0
    hints = [
        ("WiFi Setup:", config.SETUP_AP_SSID),
        ("Sandi WiFi:", config.SETUP_AP_PASSWORD),
        ("Lalu buka:", ip),
    ]
    if reason:
        hints.insert(0, ("Mode Setup", reason))
    btn_reset = machine.Pin(config.PIN_BTN_RESET, machine.Pin.IN, machine.Pin.PULL_UP)
    # Tunggu tombol dilepas dulu bila portal dibuka dengan menahan tombol
    while btn_reset.value() == 0:
        time.sleep_ms(50)

    while True:
        now = time.ticks_ms()
        if time.ticks_diff(now, last_hint) > 2500:
            last_hint = now
            line1, line2 = hints[hint_idx % len(hints)]
            hint_idx += 1
            show(line1, line2)

        # Sudah pernah disetel: jangan terjebak di mode setup (mis. router pabrik baru menyala)
        if settings_ready(settings) and time.ticks_diff(now, started) > config.SETUP_TIMEOUT_S * 1000:
            show("Setup ditutup", "Restart...")
            time.sleep(1)
            machine.reset()

        # Tekan tombol Reconnect = keluar dari setup dan coba sambung ulang
        if btn_reset.value() == 0 and settings_ready(settings):
            show("Keluar Setup", "Restart...")
            time.sleep(1)
            machine.reset()

        for sock, _ in poller.poll(200):
            if sock is dns:
                try:
                    query, addr = dns.recvfrom(512)
                    reply = _dns_reply(query, ip_bytes)
                    if reply:
                        dns.sendto(reply, addr)
                except Exception as e:
                    print("[SETUP] DNS:", e)
                continue

            conn = None
            try:
                conn, _ = web.accept()
                conn.settimeout(4)
                method, path, body = _read_request(conn)
                if not method:
                    continue
                if method == "POST" and path == "/save":
                    form = _parse_form(body)
                    ssid = (form.get("ssid_manual") or form.get("ssid") or "").strip()
                    password = form.get("password", "")
                    server = form.get("server", "").strip().rstrip("/")
                    token = form.get("token", "").strip().lower()
                    if not token and settings.get("token"):
                        token = settings["token"]
                    if not password and ssid == settings.get("ssid"):
                        password = settings.get("password", "")
                    error = ""
                    if not ssid:
                        error = "Pilih atau ketik nama WiFi pabrik."
                    elif not (server.startswith("https://") or server.startswith("http://")):
                        error = "Alamat server harus diawali https://"
                    elif not _is_hex32(token):
                        error = "Token alat harus 32 karakter (0-9, a-f). Salin dari menu Stasiun RFID."
                    if error:
                        _send(conn, "200 OK", _form_page(settings, networks, config.DEVICE_ID, error))
                        continue
                    settings = {"ssid": ssid, "password": password, "server": server, "token": token}
                    save_settings(settings)
                    _send(conn, "200 OK", _saved_page(ssid))
                    conn.close()
                    conn = None
                    show("Tersimpan", "Restart...")
                    time.sleep(2)
                    machine.reset()
                elif path == "/scan":
                    show("Cari WiFi...", "Mohon tunggu")
                    networks = _scan_networks(sta)
                    _send(conn, "302 Found", location="http://%s/" % ip)
                elif path in ("/", "/index.html"):
                    _send(conn, "200 OK", _form_page(settings, networks, config.DEVICE_ID))
                else:
                    # Cek captive portal Android/iOS/Windows -> arahkan ke halaman setup
                    _send(conn, "302 Found", location="http://%s/" % ip)
            except Exception as e:
                print("[SETUP] HTTP:", e)
            finally:
                if conn:
                    try:
                        conn.close()
                    except Exception:
                        pass
