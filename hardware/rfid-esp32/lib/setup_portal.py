# Portal setup alat: ESP32 memancarkan WiFi sendiri (Access Point) + halaman web di 192.168.4.1.
# DNS palsu menjawab semua nama domain ke 192.168.4.1 sehingga HP/laptop menampilkan
# halaman setup otomatis (captive portal), seperti login WiFi hotel.
# Admin cukup memilih WiFi pabrik (2.4 GHz) dan mengisi sandi WiFi.
# Alamat server web dan token alat ditangani terpisah lewat pairing 6 digit (atau opsional di Lanjutan).

import network
import socket
import select
import time
import machine
import ujson
import gc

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
    return bool(data.get("ssid"))


# ------------------------------------------------------------------------------
# Utilitas teks & URL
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
    if isinstance(body, str):
        body = body.encode()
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


def normalize_server_url(raw):
    text = (raw or "").strip().rstrip("/")
    if not text:
        return ""
    lower = text.lower()
    if not (lower.startswith("https://") or lower.startswith("http://")):
        if (
            lower.startswith("localhost")
            or lower.startswith("127.")
            or lower.startswith("192.168.")
            or lower.startswith("10.")
            or lower.startswith("172.")
            or ":" in lower
        ):
            text = "http://" + text
        else:
            text = "https://" + text
    # Simpan hanya origin (skema://host[:port]) bila user tak sengaja menempel path seperti /rfid
    scheme_end = text.find("://")
    slash = text.find("/", scheme_end + 3)
    if slash >= 0:
        text = text[:slash]
    return text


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
    qtype = query[i + 1:i + 3]
    if qtype != b"\x00\x01":
        # Balas 0 record untuk AAAA/HTTPS/lainnya agar Android/iOS tidak bingung dan tetap memakai A (192.168.4.1)
        return query[:2] + b"\x81\x80" + query[4:6] + b"\x00\x00\x00\x00\x00\x00" + query[12:end]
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
    "main{max-width:440px;margin:0 auto;background:#fff;border:1px solid #E2E8F0;border-radius:8px;padding:16px}"
    "h1{font-size:18px;margin:0 0 4px}p{font-size:13px;color:#334155;line-height:1.5;margin:6px 0 12px}"
    "label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}"
    "input,select{width:100%;box-sizing:border-box;min-height:44px;font-size:15px;padding:8px;"
    "border:1px solid #CBD5E1;border-radius:6px;background:#fff;color:#0F172A}"
    ".row{display:flex;gap:8px;align-items:stretch}.row select{flex:1;min-width:0}"
    ".btn-sec{width:auto;min-height:44px;margin-top:0;padding:0 12px;font-size:13px;font-weight:600;"
    "color:#0F172A;background:#F1F5F9;border:1px solid #CBD5E1;border-radius:6px;white-space:nowrap}"
    ".btn-pri{width:100%;min-height:44px;margin-top:16px;font-size:15px;font-weight:600;color:#fff;"
    "background:#1E40AF;border:0;border-radius:6px}"
    ".chk{display:flex;align-items:center;gap:8px;font-weight:400;font-size:13px;margin:8px 0 0}"
    ".chk input{width:18px;height:18px;min-height:0;margin:0}"
    "details{margin-top:14px;border-top:1px solid #E2E8F0;padding-top:10px}"
    "summary{font-size:13px;font-weight:600;color:#334155;cursor:pointer}"
    "a{color:#1E40AF;font-size:13px}.err{color:#991B1B;font-weight:600}"
    ".hint{font-size:12px;color:#475569;margin-top:4px;line-height:1.4}"
)

SCAN_SCRIPT = (
    "<script>"
    "function togglePw(){var p=document.getElementById('password');if(p)p.type=p.type==='password'?'text':'password';}"
    "function rescanWifi(){"
    "var b=document.getElementById('btn-scan'),s=document.getElementById('ssid'),st=document.getElementById('scan-status');"
    "if(!b||!s)return;var prev=s.value;b.disabled=true;b.textContent='Memindai...';"
    "if(st)st.textContent='Memindai WiFi 2.4 GHz di sekitar alat...';"
    "fetch('/scan.json?_='+Date.now()).then(function(r){return r.json();}).then(function(d){"
    "var nets=(d&&d.networks)||[];var html='<option value=\"\">Pilih WiFi...</option>';"
    "for(var i=0;i<nets.length;i++){var n=nets[i];var sel=(n.ssid===prev)?' selected':'';"
    "var e=n.ssid.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');"
    "html+='<option value=\"'+e+'\"'+sel+'>'+e+' ('+n.rssi+' dBm)</option>';}"
    "s.innerHTML=html;"
    "if(st)st.textContent=nets.length?('Ditemukan '+nets.length+' WiFi 2.4 GHz.'):'Tidak ada WiFi 2.4 GHz ditemukan. Pastikan hotspot 2.4 GHz atau ketik manual.';"
    "}).catch(function(){if(st)st.textContent='Gagal scan. Klik Scan Ulang atau ketik nama WiFi manual.';})"
    ".finally(function(){b.disabled=false;b.textContent='Scan Ulang';});}"
    "</script>"
)


def _page(title, inner):
    return (
        "<!DOCTYPE html><html lang=\"id\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
        "<title>" + _esc(title) + "</title><style>" + STYLE + "</style></head><body><main>"
        + inner + "</main></body></html>"
    )


def _form_page(settings, networks, device_id, default_server="", error=""):
    current_ssid = settings.get("ssid", "")
    scanned_ssids = [s for s, _ in networks]
    manual_prefill = current_ssid if (current_ssid and current_ssid not in scanned_ssids) else ""
    options = ["<option value=\"\">Pilih WiFi...</option>"]
    for ssid, rssi in networks:
        sel = " selected" if ssid == current_ssid else ""
        options.append(
            "<option value=\"%s\"%s>%s (%d dBm)</option>" % (_esc(ssid), sel, _esc(ssid), rssi)
        )
    server_val = settings.get("server") or default_server or ""
    token_hint = "Kosongkan bila tidak diganti (berakhiran %s)." % _esc(
        settings.get("token", "")[-4:]
    ) if settings.get("token") else "Tidak perlu diisi. Otomatis terisi lewat kode 6 digit di menu RFID."
    pass_hint = "Kosongkan bila WiFi sama dan sandi tidak berubah." if current_ssid else ""
    scan_note = "Ditemukan %d WiFi 2.4 GHz." % len(networks) if networks else "Belum ada WiFi ditemukan."

    inner = (
        "<h1>Hubungkan WiFi Alat RFID</h1>"
        "<p>" + _esc(device_id) + ". Pilih WiFi pabrik atau hotspot HP (2.4 GHz) lalu masukkan sandinya.</p>"
        + ("<p class=\"err\">" + _esc(error) + "</p>" if error else "")
        + "<form method=\"post\" action=\"/save\">"
        "<label for=\"ssid\">Nama WiFi (2.4 GHz)</label>"
        "<div class=\"row\">"
        "<select id=\"ssid\" name=\"ssid\">" + "".join(options) + "</select>"
        "<button type=\"button\" id=\"btn-scan\" class=\"btn-sec\" onclick=\"rescanWifi()\">Scan Ulang</button>"
        "</div>"
        "<div id=\"scan-status\" class=\"hint\">" + scan_note + "</div>"
        "<noscript><div class=\"hint\"><a href=\"/scan\">Cari ulang WiFi</a></div></noscript>"
        "<div class=\"hint\">ESP32 hanya mendukung <b>2.4 GHz</b> (hotspot HP 5 GHz tidak akan terdeteksi maupun tersambung).</div>"
        "<label for=\"ssid_manual\">Atau ketik nama WiFi manual</label>"
        "<input id=\"ssid_manual\" name=\"ssid_manual\" value=\"" + _esc(manual_prefill)
        + "\" placeholder=\"Isi jika nama WiFi tidak ada di daftar\" autocomplete=\"off\" autocapitalize=\"none\">"
        "<label for=\"password\">Sandi WiFi</label>"
        "<input id=\"password\" name=\"password\" type=\"password\" autocomplete=\"off\">"
        "<label class=\"chk\"><input type=\"checkbox\" onchange=\"togglePw()\"> Tampilkan sandi</label>"
        + ("<div class=\"hint\">" + pass_hint + "</div>" if pass_hint else "")
        + "<details><summary>Pengaturan Lanjutan (Opsional)</summary>"
        "<label for=\"server\">Alamat Server Web</label>"
        "<input id=\"server\" name=\"server\" value=\"" + _esc(server_val)
        + "\" placeholder=\"https://nama-app.vercel.app\" autocomplete=\"off\" autocapitalize=\"none\">"
        "<div class=\"hint\">Kosongkan bila belum tahu; bisa dikirim dari menu Stasiun RFID setelah tersambung WiFi.</div>"
        "<label for=\"token\">Token Alat (Opsional)</label>"
        "<input id=\"token\" name=\"token\" autocomplete=\"off\" autocapitalize=\"none\" spellcheck=\"false\">"
        "<div class=\"hint\">" + token_hint + "</div>"
        "</details>"
        "<button type=\"submit\" class=\"btn-pri\">Simpan dan Hubungkan WiFi</button></form>"
        + SCAN_SCRIPT
    )
    return _page("Hubungkan WiFi Alat RFID", inner)


def _saved_page(ssid, has_server, has_token):
    if has_server and has_token:
        next_step = (
            "Sambungkan kembali perangkat ini ke internet, lalu buka menu Stasiun RFID di web. "
            "Status alat akan berubah menjadi Online."
        )
    elif has_server:
        next_step = (
            "Setelah tersambung ke WiFi, layar LCD alat akan menampilkan <b>Kode 6 Digit</b>. "
            "Sambungkan HP/laptop kembali ke internet, buka menu <b>Stasiun RFID</b> di web, lalu masukkan kode tersebut."
        )
    else:
        next_step = (
            "Setelah tersambung ke WiFi, layar LCD alat akan menampilkan <b>Alamat IP</b> alat. "
            "Sambungkan HP/laptop kembali ke WiFi yang sama, buka menu <b>Stasiun RFID</b> di web, "
            "lalu kirim alamat server ke IP tersebut."
        )
    return _page(
        "WiFi Tersimpan",
        "<h1>WiFi Tersimpan</h1><p>Alat menyala ulang lalu tersambung ke WiFi <b>" + _esc(ssid)
        + "</b>. WiFi setup ini akan hilang.</p><p>" + next_step + "</p>"
        "<p>Bila LCD menampilkan WiFi Gagal, alat membuka WiFi setup ini lagi.</p>",
    )


# ------------------------------------------------------------------------------
# HTTP server
# ------------------------------------------------------------------------------
def _send(conn, status, body="", content_type="text/html; charset=utf-8", location=None):
    conn.settimeout(4)
    data = body.encode() if isinstance(body, str) else body
    head = "HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nCache-Control: no-store\r\nConnection: close\r\n" % (
        status, content_type, len(data))
    if location:
        head += "Location: " + location + "\r\n"
    conn.write((head + "\r\n").encode())
    for offset in range(0, len(data), 1024):
        conn.write(data[offset:offset + 1024])


def _read_request(conn):
    conn.settimeout(0.5)
    raw = b""
    try:
        while b"\r\n\r\n" not in raw and len(raw) < 4096:
            chunk = conn.recv(512)
            if not chunk:
                break
            raw += chunk
            if len(raw) >= 4 and not (
                raw.startswith(b"GET ")
                or raw.startswith(b"POST")
                or raw.startswith(b"HEAD")
                or raw.startswith(b"OPTI")
            ):
                return None, None, "", b""
    except OSError:
        if not raw:
            return None, None, "", b""
    split = raw.find(b"\r\n\r\n")
    if split < 0:
        return None, None, "", b""
    head = raw[:split]
    body = raw[split + 4:]
    parts = head.split(b"\r\n", 1)[0].split(b" ")
    if len(parts) < 2:
        return None, None, "", b""
    length = 0
    for line in head.split(b"\r\n")[1:]:
        if line.lower().startswith(b"content-length:"):
            try:
                length = int(line[15:].strip())
            except ValueError:
                length = 0
    length = min(length, 2048)
    conn.settimeout(2)
    while len(body) < length:
        chunk = conn.recv(512)
        if not chunk:
            break
        body += chunk
    raw_path = parts[1].decode()
    q = raw_path.find("?")
    if q >= 0:
        return parts[0].decode(), raw_path[:q], raw_path[q + 1:], body
    return parts[0].decode(), raw_path, "", body


def _set_country_id():
    try:
        network.country("ID")
    except Exception:
        pass


def _scan_networks(sta, allow_reset=True):
    _set_country_id()
    found = {}
    attempts = 2 if allow_reset else 1
    for attempt in range(attempts):
        try:
            sta.active(True)
            try:
                sta.disconnect()
            except Exception:
                pass
            if attempt > 0 and allow_reset:
                # Hanya reset STA sebelum AP aktif agar koneksi klien setup tidak terputus
                sta.active(False)
                time.sleep_ms(150)
                sta.active(True)
            for net in sta.scan():
                raw_ssid = net[0]
                if isinstance(raw_ssid, bytes):
                    try:
                        ssid = raw_ssid.decode("utf-8")
                    except Exception:
                        ssid = ""
                else:
                    ssid = str(raw_ssid or "")
                rssi = net[3]
                if ssid and (ssid not in found or rssi > found[ssid]):
                    found[ssid] = rssi
            if found:
                break
        except Exception as e:
            print("[SETUP] Scan WiFi gagal:", e)
    nets = [(k, found[k]) for k in found]
    nets.sort(key=lambda x: -x[1])
    return nets[:20]


def run(config, show, reason="", initial_error=""):
    """Menjalankan portal setup AP sampai admin menyimpan pengaturan. Selalu berakhir dengan machine.reset()."""
    gc.collect()
    settings = load_settings()
    default_server = (getattr(config, "DEFAULT_SERVER_URL", "") or "").strip().rstrip("/")
    _set_country_id()

    sta = network.WLAN(network.STA_IF)
    sta.active(True)
    try:
        sta.disconnect()
    except Exception:
        pass
    show("Cari WiFi...", "Mohon tunggu")
    networks = _scan_networks(sta, allow_reset=False)
    try:
        sta.active(False)
        time.sleep_ms(100)
    except Exception:
        pass

    gc.collect()
    ap = network.WLAN(network.AP_IF)
    try:
        ap.active(False)
        time.sleep_ms(100)
    except Exception:
        pass
    ap.active(True)
    time.sleep_ms(250)
    try:
        ap.config(essid=config.SETUP_AP_SSID, password=config.SETUP_AP_PASSWORD,
                  authmode=network.AUTH_WPA_WPA2_PSK, channel=1)
    except Exception:
        try:
            ap.config(essid=config.SETUP_AP_SSID, password=config.SETUP_AP_PASSWORD, authmode=3)
        except Exception:
            try:
                ap.config(ssid=config.SETUP_AP_SSID, password=config.SETUP_AP_PASSWORD)
            except Exception:
                ap.config(essid=config.SETUP_AP_SSID, password=config.SETUP_AP_PASSWORD)
    time.sleep_ms(200)
    try:
        ap.ifconfig((AP_IP, "255.255.255.0", AP_IP, AP_IP))
    except Exception:
        pass
    time.sleep_ms(200)
    ip = ap.ifconfig()[0] or AP_IP
    ip_bytes = bytes(int(x) for x in ip.split("."))
    print("[SETUP] WiFi setup aktif:", config.SETUP_AP_SSID, ip, "active=", ap.active(), reason)
    show("WiFi Setup:", config.SETUP_AP_SSID)

    dns = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    dns.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    dns.bind(("0.0.0.0", 53))

    web = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    web.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    web.bind(("0.0.0.0", 80))
    web.listen(5)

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
    for _ in range(60):
        if btn_reset.value() != 0:
            break
        time.sleep_ms(50)

    while True:
        now = time.ticks_ms()
        if time.ticks_diff(now, last_hint) > 2500:
            last_hint = now
            line1, line2 = hints[hint_idx % len(hints)]
            hint_idx += 1
            show(line1, line2)

        if settings_ready(settings) and time.ticks_diff(now, started) > config.SETUP_TIMEOUT_S * 1000:
            show("Setup ditutup", "Restart...")
            time.sleep(1)
            machine.reset()

        if btn_reset.value() == 0 and settings_ready(settings):
            show("Keluar Setup", "Restart...")
            time.sleep(1)
            machine.reset()

        for sock, _ in poller.poll(50):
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
                method, path, _, body = _read_request(conn)
                if not method:
                    continue
                if method == "POST" and path == "/save":
                    started = time.ticks_ms()
                    form = _parse_form(body)
                    ssid = (form.get("ssid_manual") or form.get("ssid") or "").strip()
                    password = form.get("password", "")
                    server_in = form.get("server", "").strip()
                    token_in = form.get("token", "").strip().lower()

                    if not password and ssid == settings.get("ssid"):
                        password = settings.get("password", "")

                    prev_server = (settings.get("server") or default_server).strip().rstrip("/")
                    server = normalize_server_url(server_in) if server_in else prev_server
                    if token_in:
                        token = token_in
                    elif server == prev_server and settings.get("token"):
                        token = settings["token"]
                    else:
                        token = ""

                    error = ""
                    if not ssid:
                        error = "Pilih atau ketik nama WiFi pabrik / hotspot."
                    elif token and not _is_hex32(token):
                        error = "Token alat harus 32 karakter (0-9, a-f), atau kosongkan saja untuk pairing otomatis."

                    if error:
                        _send(conn, "200 OK", _form_page(settings, networks, config.DEVICE_ID, default_server, error))
                        continue

                    settings = {"ssid": ssid, "password": password, "server": server, "token": token}
                    save_settings(settings)
                    _send(conn, "200 OK", _saved_page(ssid, bool(server), bool(token)))
                    conn.close()
                    conn = None
                    show("WiFi Tersimpan", "Restart...")
                    time.sleep(2)
                    machine.reset()
                elif path == "/scan.json":
                    started = time.ticks_ms()
                    show("Cari WiFi...", "Mohon tunggu")
                    networks = _scan_networks(sta, allow_reset=False)
                    payload = ujson.dumps({"networks": [{"ssid": s, "rssi": r} for s, r in networks]})
                    _send(conn, "200 OK", payload, "application/json")
                elif path == "/scan":
                    started = time.ticks_ms()
                    show("Cari WiFi...", "Mohon tunggu")
                    networks = _scan_networks(sta, allow_reset=False)
                    _send(conn, "302 Found", location="http://%s/" % ip)
                elif path == "/favicon.ico":
                    _send(conn, "204 No Content", "", "image/x-icon")
                elif path in ("/", "/index.html", "/redirect", "/hotspot-detect.html", "/library/test/success.html"):
                    started = time.ticks_ms()
                    _send(conn, "200 OK", _form_page(settings, networks, config.DEVICE_ID, default_server, initial_error))
                else:
                    fallback = _page(
                        "Buka Setup WiFi",
                        "<h1>Setup WiFi Alat RFID</h1><p>Jika halaman tidak berpindah otomatis, tekan tautan di bawah ini:</p>"
                        "<p><a href=\"http://%s/\">http://%s/</a></p>"
                        "<script>location.replace('http://%s/');</script>" % (ip, ip, ip),
                    )
                    _send(conn, "302 Found", fallback, location="http://%s/" % ip)
            except Exception as e:
                print("[SETUP] HTTP:", e)
            finally:
                if conn:
                    try:
                        conn.close()
                    except Exception:
                        pass


def _lan_server_page(device_id, ssid, ip, prefill_server="", error=""):
    inner = (
        "<h1>Hubungkan ke Web Tool Room</h1>"
        "<p>" + _esc(device_id) + " sudah tersambung ke WiFi <b>" + _esc(ssid)
        + "</b> (IP: <code>" + _esc(ip) + "</code>).</p>"
        + ("<p class=\"err\">" + _esc(error) + "</p>" if error else "")
        + "<form method=\"post\" action=\"/save-server\">"
        "<label for=\"server\">Alamat Server Web</label>"
        "<input id=\"server\" name=\"server\" value=\"" + _esc(prefill_server)
        + "\" placeholder=\"https://nama-app.vercel.app\" autocomplete=\"off\" autocapitalize=\"none\">"
        "<div class=\"hint\">Salin alamat web Tool Room (contoh: https://nama-app.vercel.app atau http://192.168.1.10:3000).</div>"
        "<details><summary>Token Manual (Opsional)</summary>"
        "<label for=\"token\">Token Alat</label>"
        "<input id=\"token\" name=\"token\" autocomplete=\"off\" autocapitalize=\"none\" spellcheck=\"false\">"
        "<div class=\"hint\">Biarkan kosong untuk pairing otomatis pakai kode 6 digit.</div>"
        "</details>"
        "<button type=\"submit\" class=\"btn-pri\">Simpan dan Hubungkan</button></form>"
    )
    return _page("Hubungkan Alat ke Server Web", inner)


def run_server_config_lan(config, show, ssid, ip, btn_reset, held_long):
    """Menunggu alamat server diisi lewat jaringan WiFi lokal ketika DEFAULT_SERVER_URL masih kosong.
    Mengembalikan dict settings baru bila disimpan, atau None bila WiFi putus / user buka WiFi setup."""
    settings = load_settings()
    web = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    web.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    web.bind(("0.0.0.0", 80))
    web.listen(5)

    poller = select.poll()
    poller.register(web, select.POLLIN)

    sta = network.WLAN(network.STA_IF)
    last_hint = 0
    hint_idx = 0
    hints = [
        ("WiFi OK!", ip),
        ("Buka di browser:", ip),
    ]

    try:
        while True:
            if not sta.isconnected():
                return None

            if btn_reset.value() == 0:
                if held_long(btn_reset):
                    return "OPEN_WIFI_SETUP"

            now = time.ticks_ms()
            if time.ticks_diff(now, last_hint) > 2500:
                last_hint = now
                l1, l2 = hints[hint_idx % len(hints)]
                hint_idx += 1
                show(l1, l2)

            for _, _ in poller.poll(200):
                conn = None
                try:
                    conn, _ = web.accept()
                    method, path, query_str, body = _read_request(conn)
                    if not method:
                        continue
                    if path == "/favicon.ico":
                        _send(conn, "204 No Content", "", "image/x-icon")
                    elif method == "POST" and path == "/save-server":
                        form = _parse_form(body)
                        server = normalize_server_url(form.get("server", ""))
                        token = form.get("token", "").strip().lower()
                        error = ""
                        if not server:
                            error = "Isi alamat server web (mis. https://nama-app.vercel.app)."
                        elif token and not _is_hex32(token):
                            error = "Token alat harus 32 karakter atau kosongkan untuk pairing otomatis."
                        if error:
                            _send(conn, "200 OK", _lan_server_page(config.DEVICE_ID, ssid, ip, form.get("server", ""), error))
                            continue

                        settings["server"] = server
                        settings["token"] = token
                        save_settings(settings)
                        done_msg = (
                            "<h1>Tersimpan</h1><p>Alat menghubungi server <b>" + _esc(server)
                            + "</b>. Lihat layar LCD alat untuk kode 6 digit lalu masukkan di menu <b>Stasiun RFID</b>.</p>"
                            if not token
                            else "<h1>Tersimpan</h1><p>Alat menghubungkan ke server. Cek status Online di menu Stasiun RFID.</p>"
                        )
                        _send(conn, "200 OK", _page("Tersimpan", done_msg))
                        conn.close()
                        conn = None
                        return settings
                    else:
                        qparams = _parse_form(query_str) if query_str else {}
                        prefill = qparams.get("server") or settings.get("server", "")
                        _send(conn, "200 OK", _lan_server_page(config.DEVICE_ID, ssid, ip, prefill))
                except Exception as e:
                    print("[LAN-CFG] HTTP:", e)
                finally:
                    if conn:
                        try:
                            conn.close()
                        except Exception:
                            pass
    finally:
        try:
            web.close()
        except Exception:
            pass
