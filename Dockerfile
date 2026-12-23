# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: iso-downloader (No /dev/kvm required)
# Downloads & verifies genuine Windows 10 / Windows 7 ISOs via dockurr/windows
# mirrors using pure HTTP/TLS curl + 7z verification.
#
# Usage (optional prefetch during build):
#   docker build --target iso-downloader --build-arg DOWNLOAD_WIN7=true -t moon-iso .
#   docker compose --profile iso run --rm iso-downloader windows-10
# ==============================================================================
FROM debian:bookworm-slim AS iso-downloader

ARG DEBIAN_FRONTEND=noninteractive
ARG DOWNLOAD_WIN10=false
ARG DOWNLOAD_WIN7=false

RUN apt-get update -o Acquire::Retries=3 && apt-get install -y --no-install-recommends -o Acquire::Retries=3 \
    ca-certificates \
    curl \
    p7zip-full \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN mkdir -p /app/data/iso

COPY <<'EOF' /usr/local/bin/download-windows-iso.sh
#!/usr/bin/env bash
set -euo pipefail

OS_ID="${1:-}"
ISO_DIR="${ISO_DIR:-/app/data/iso}"
mkdir -p "$ISO_DIR"

download_with_fallback() {
  local dest="$1"
  shift
  local tmp="${dest}.downloading"
  for url in "$@"; do
    echo "[Dockerfile-ISO] Attempting download (resumable, no /dev/kvm needed): $url -> $dest"
    if curl -fL -sS -C - --connect-timeout 15 --speed-time 45 --speed-limit 1024 \
         --retry 3 --retry-delay 3 \
         -A "Mozilla/5.0 (X11; Linux x86_64) dockurr-windows/1.0" \
         -o "$tmp" "$url"; then
      if [ -s "$tmp" ] && 7z l -ba "$tmp" 2>/dev/null | grep -qiE "install\.(wim|esd|swm)"; then
        mv "$tmp" "$dest"
        echo "[Dockerfile-ISO] Verified genuine Windows ISO: $dest"
        return 0
      fi
      echo "[Dockerfile-ISO] Downloaded file failed Windows ISO payload check, trying next mirror..."
      rm -f "$tmp"
    else
      echo "[Dockerfile-ISO] Mirror failed or interrupted: $url"
    fi
  done
  return 1
}

case "$OS_ID" in
  windows-10|10)
    download_with_fallback "${ISO_DIR}/windows-10-x64.iso" \
      "https://archive.org/download/en-us_windows_10_enterprise_ltsc_2021_x64_dvd_d289cf96_202302/en-us_windows_10_enterprise_ltsc_2021_x64_dvd_d289cf96.iso" \
      "https://archive.org/download/windows-10-business-editions-version-22h2-updated-oct-2025-en-us/en-us_windows_10_business_editions_version_22h2_updated_oct_2025_x64_dvd_d2eef4b0.iso" \
      "https://dl.bobpony.com/windows/10/en-us_windows_10_22h2_x64.iso"
    ;;
  windows-7|7u)
    download_with_fallback "${ISO_DIR}/windows-7-sp1-x64.iso" \
      "https://files.dog/MSDN/Windows%207/en_windows_7_ultimate_with_sp1_x64_dvd_u_677332.iso" \
      "https://archive.org/download/win7-ult-sp1-english/Win7_Ult_SP1_English_x64.iso"
    ;;
  *)
    echo "Usage: download-windows-iso.sh <windows-10|windows-7>"
    exit 1
    ;;
esac
EOF
RUN chmod +x /usr/local/bin/download-windows-iso.sh

RUN if [ "$DOWNLOAD_WIN10" = "true" ]; then /usr/local/bin/download-windows-iso.sh windows-10; fi && \
    if [ "$DOWNLOAD_WIN7" = "true" ]; then /usr/local/bin/download-windows-iso.sh windows-7; fi

CMD ["bash", "-c", "echo 'Use: download-windows-iso.sh windows-10 | windows-7'"]

# ==============================================================================
# Stage 2: runtime (Moon Studio Cloud Windows — TCG / KVM=N compatible)
# Runs without requiring /dev/kvm: auto-downloads ISOs via dockurr/windows
# mirrors and executes QEMU x86_64 + OVMF + swtpm + XFCE4/xrdp.
# ==============================================================================
FROM node:22-bookworm-slim AS runtime

ARG DEBIAN_FRONTEND=noninteractive

ENV PORT=3000 \
    KVM=N \
    ACCEL=tcg

RUN apt-get update -o Acquire::Retries=3 && apt-get install -y --no-install-recommends -o Acquire::Retries=3 \
    ca-certificates \
    curl \
    genisoimage \
    ovmf \
    p7zip-full \
    procps \
    qemu-system-x86 \
    qemu-utils \
    swtpm \
    swtpm-tools \
    tigervnc-standalone-server \
    xauth \
    x11-xserver-utils \
    tango-icon-theme \
    xterm \
    xrdp \
    xfce4 \
    xfce4-appfinder \
    xfce4-terminal \
    xfce4-taskmanager \
    xfce4-screenshooter \
    xfce4-settings \
    xfce4-power-manager \
    xfce4-notifyd \
    xfce4-pulseaudio-plugin \
    chromium \
    mousepad \
    ristretto \
    engrampa \
    galculator \
    wine \
    wine64 \
    icoutils \
    cabextract \
    gvfs \
    lxpolkit \
    polkitd \
    upower \
    sudo \
    libnotify-bin \
    shared-mime-info \
    exo-utils \
    xdg-user-dirs \
    alsa-utils \
    pulseaudio \
    pulseaudio-utils \
    pavucontrol \
    libasound2-plugins \
    htop \
    git \
    python3 \
    wget \
    unzip \
    xdg-utils \
    desktop-file-utils \
    fonts-wine \
    fonts-liberation \
    fonts-dejavu-core \
    fonts-noto-color-emoji \
    libgl1 \
    libgl1-mesa-dri \
    libgnutls30 \
    libosmesa6 \
    libvulkan1 \
    mesa-vulkan-drivers \
    ffmpeg \
    dbus-x11 \
    flatpak \
    bubblewrap \
    xdg-desktop-portal \
    zenity \
    tumbler \
    gimp \
    libreoffice \
    inkscape \
    audacity \
    qbittorrent \
    filezilla \
    evince \
    vlc \
    telegram-desktop \
    minetest \
    supertuxkart \
    prboom-plus \
    freedoom \
    papirus-icon-theme \
    adwaita-icon-theme \
    fonts-noto-core \
    fonts-roboto \
    tmux \
    vim \
    nano \
    jq \
    ripgrep \
    neofetch \
    unrar-free \
    zip \
    net-tools \
    dnsutils \
    iputils-ping \
    traceroute \
    whois \
    xfce4-goodies \
  && if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
       dpkg --add-architecture i386 \
       && apt-get update -o Acquire::Retries=3 \
       && apt-get install -y --no-install-recommends -o Acquire::Retries=3 \
            wine32:i386 \
            wine32-preloader:i386 \
            wine64-preloader \
            libgl1:i386 \
            libgl1-mesa-dri:i386 \
            libgnutls30:i386 \
            libldap-2.5-0:i386 \
            libosmesa6:i386 \
            libvulkan1:i386 \
            mesa-vulkan-drivers:i386 \
            libxcomposite1:i386 \
            libxcursor1:i386 \
            libxfixes3:i386 \
            libxi6:i386 \
            libxinerama1:i386 \
            libxrandr2:i386 \
            libxrender1:i386 \
            libxxf86vm1:i386 \
            libasound2-plugins:i386 \
            libpulse0:i386 \
            libsdl2-2.0-0:i386 \
            libdbus-1-3:i386 \
            libkrb5-3:i386 \
            libgssapi-krb5-2:i386 \
            libcups2:i386 \
            libodbc2:i386 \
            gstreamer1.0-plugins-base:i386 \
            gstreamer1.0-plugins-good:i386; \
     fi \
  && rm -rf /var/lib/apt/lists/*

COPY <<'EOF' /usr/local/bin/wine-launcher
#!/bin/sh
# MOON_WINE_LAUNCHER_V7: 32/64-bit Wine Windows 10 runner (.exe/.msi/.lnk, direct Wine only)
# MOON_WINE_LAUNCHER_V8: Detect deprecated RobloxPlayerLauncher.exe (S3 403 Forbidden) and guide to RobloxPlayerInstaller.exe / Studio
# MOON_WINE_LAUNCHER_V9: Disable core dumps, load per-VM proxy env, and preflight Roblox CDN reachability/TLS before launch
# MOON_WINE_LAUNCHER_V10: Auto-failover VM proxy for Roblox CDN on TLS/network error without asking to disable proxyon
# MOON_WINE_LAUNCHER_V11: Parse Windows .lnk MS-SHLLINK directly to resolve drive_c exe/args/workdir + no short curl timeouts for slow proxies
# MOON_WINE_LAUNCHER_V12: Provide PE32+ bcryptprimitives.dll forwarder (ProcessPrng -> advapi32.SystemFunction036) for Wine 8.0 + sync WinINet proxy + ensure AppSettings.xml
ulimit -c 0 2>/dev/null || true
TARGET="$1"
[ -z "$TARGET" ] && exit 1
shift
if [ -z "$MOON_VM_PROXY_URL" ] && [ -f "${HOME}/.moon-net.env" ]; then
  . "${HOME}/.moon-net.env"
fi
export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:-mscoree,mshtml,winemenubuilder.exe=;bcryptprimitives=n,b}"
export WINEDEBUG="${WINEDEBUG:--all}"
export WINEPREFIX="${WINEPREFIX:-${HOME}/.wine}"
mkdir -p "$WINEPREFIX"
if [ ! -f "$WINEPREFIX/.moon-win10-v4" ]; then
  TMP_REG=$(mktemp /tmp/moon-win10-XXXXXX.reg)
  cat <<'REG' > "$TMP_REG"
Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\Wine]
"Version"="win10"

[HKEY_CURRENT_USER\Software\Wine\Direct3D]
"renderer"="gl"
"csmt"=dword:00000001

[HKEY_CURRENT_USER\Software\Wine\DllOverrides]
"bcryptprimitives"="native,builtin"

[HKEY_CURRENT_USER\Software\Wine\Drivers]
"Audio"="pulse,alsa"

[HKEY_CURRENT_USER\Software\Wine\X11 Driver]
"Decorated"="Y"
"Managed"="Y"
"GrabFullscreen"="N"
"UseXVidMode"="N"

[HKEY_CURRENT_USER\Software\Wine\WineDbg]
"ShowCrashDialog"=dword:00000000

[HKEY_CURRENT_USER\Control Panel\Desktop]
"FontSmoothing"="2"
"FontSmoothingType"=dword:00000002

[HKEY_LOCAL_MACHINE\Software\Microsoft\Windows NT\CurrentVersion]
"ProductName"="Windows 10 Pro"
"CurrentVersion"="10.0"
"CurrentBuild"="19045"
"CurrentBuildNumber"="19045"
"CSDVersion"=""
"CurrentMajorVersionNumber"=dword:0000000a
"CurrentMinorVersionNumber"=dword:00000000

[HKEY_LOCAL_MACHINE\Software\Microsoft\Windows NT\CurrentVersion\AeDebug]
"Auto"="0"
"Debugger"=""
REG
  if command -v wineboot >/dev/null 2>&1; then
    wineboot -u >/dev/null 2>&1 || true
  fi
  wine reg import "$TMP_REG" >/dev/null 2>&1 || true
  rm -f "$TMP_REG"
  if [ -z "$DISPLAY" ] && command -v wineserver >/dev/null 2>&1; then
    wineserver -w >/dev/null 2>&1 || true
  fi
  touch "$WINEPREFIX/.moon-win10-v1" "$WINEPREFIX/.moon-win10-v2" "$WINEPREFIX/.moon-win10-v3" "$WINEPREFIX/.moon-win10-v4"
fi
_ensure_bcryptprimitives() {
  if [ -f /usr/lib/x86_64-linux-gnu/wine/x86_64-windows/bcryptprimitives.dll ]; then
    return 0
  fi
  _SYS32="$WINEPREFIX/drive_c/windows/system32"
  mkdir -p "$_SYS32" 2>/dev/null || true
  if [ ! -f "$_SYS32/bcryptprimitives.dll" ] && command -v python3 >/dev/null 2>&1; then
    python3 - "$_SYS32/bcryptprimitives.dll" <<'PY' >/dev/null 2>&1 || true
import struct, sys
FILE_ALIGN, SECT_ALIGN, IMAGE_BASE = 0x200, 0x1000, 0x180000000
text = b'\xB8\x01\x00\x00\x00\xC3'
text_pad = text + b'\x00' * (FILE_ALIGN - len(text))
rva, dll_off, exp_off, fwd_off = 0x2000, 0x34, 0x50, 0x60
dll_n, exp_n, fwd_s = b'bcryptprimitives.dll\x00', b'ProcessPrng\x00', b'advapi32.SystemFunction036\x00'
exp_sz = fwd_off + len(fwd_s)
rdata = bytearray(FILE_ALIGN)
rdata[:40] = struct.pack('<IIHHIIIIIII', 0, 0, 0, 0, rva + dll_off, 1, 1, 1, rva + 0x28, rva + 0x2C, rva + 0x30)
struct.pack_into('<I', rdata, 0x28, rva + fwd_off)
struct.pack_into('<I', rdata, 0x2C, rva + exp_off)
struct.pack_into('<H', rdata, 0x30, 0)
rdata[dll_off:dll_off+len(dll_n)] = dll_n
rdata[exp_off:exp_off+len(exp_n)] = exp_n
rdata[fwd_off:fwd_off+len(fwd_s)] = fwd_s
hdr = bytearray(FILE_ALIGN)
hdr[0:2] = b'MZ'
struct.pack_into('<I', hdr, 0x3C, 0x40)
hdr[0x40:0x44] = b'PE\x00\x00'
struct.pack_into('<HHIIIHH', hdr, 0x44, 0x8664, 2, 0, 0, 0, 240, 0x2022)
opt = 0x58
struct.pack_into('<HBBIIIIIQIIHHHHHHIIIIHHQQQQII', hdr, opt,
    0x20B, 14, 0, FILE_ALIGN, FILE_ALIGN, 0, 0x1000, 0x1000, IMAGE_BASE,
    SECT_ALIGN, FILE_ALIGN, 6, 0, 0, 0, 6, 0, 0, 0x3000, FILE_ALIGN, 0, 2, 0x0160,
    0x100000, 0x1000, 0x100000, 0x1000, 0, 16)
struct.pack_into('<II', hdr, opt + 112, rva, exp_sz)
sh = opt + 240
hdr[sh:sh+8] = b'.text\x00\x00\x00'
struct.pack_into('<IIIIIIHHI', hdr, sh + 8, len(text), 0x1000, FILE_ALIGN, 0x200, 0, 0, 0, 0, 0x60000020)
sh2 = sh + 40
hdr[sh2:sh2+8] = b'.rdata\x00\x00'
struct.pack_into('<IIIIIIHHI', hdr, sh2 + 8, exp_sz, 0x2000, FILE_ALIGN, 0x400, 0, 0, 0, 0, 0x40000040)
with open(sys.argv[1], 'wb') as f:
    f.write(hdr); f.write(text_pad); f.write(rdata)
PY
  fi
}
_sync_wine_proxy() {
  _RAW_PROXY="${MOON_VM_PROXY_URL:-${HTTPS_PROXY:-${https_proxy:-${HTTP_PROXY:-${http_proxy:-}}}}}"
  [ -z "$_RAW_PROXY" ] && return 0
  _HOSTPORT="$(printf '%s' "$_RAW_PROXY" | sed -E 's#^[a-zA-Z0-9+.-]+://##; s#/.*$##')"
  [ -z "$_HOSTPORT" ] && return 0
  _PROXY_REG=$(mktemp /tmp/moon-proxy-XXXXXX.reg 2>/dev/null || echo "/tmp/moon-proxy-$$.reg")
  cat <<REG > "$_PROXY_REG"
Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings]
"ProxyEnable"=dword:00000001
"ProxyServer"="$_HOSTPORT"
"ProxyOverride"="localhost;127.0.0.1;<local>"
REG
  wine reg import "$_PROXY_REG" >/dev/null 2>&1 || true
  rm -f "$_PROXY_REG"
}
_ensure_studio_support() {
  _EXE_PATH="$1"
  _ensure_bcryptprimitives
  if [ -n "$_EXE_PATH" ] && [ -f "$_EXE_PATH" ]; then
    _EXE_DIR="$(dirname "$_EXE_PATH")"
    if [ -f "$WINEPREFIX/drive_c/windows/system32/bcryptprimitives.dll" ] && [ ! -f "$_EXE_DIR/bcryptprimitives.dll" ]; then
      cp -f "$WINEPREFIX/drive_c/windows/system32/bcryptprimitives.dll" "$_EXE_DIR/bcryptprimitives.dll" 2>/dev/null || true
    fi
    case "$(basename "$_EXE_PATH")" in
      [Rr][Oo][Bb][Ll][Oo][Xx][Ss][Tt][Uu][Dd][Ii][Oo][Bb][Ee][Tt][Aa].[Ee][Xx][Ee])
        if [ ! -f "$_EXE_DIR/AppSettings.xml" ]; then
          _RBX_BASE="http://www."roblox".com"
          printf '<?xml version="1.0" encoding="UTF-8"?>\n<Settings>\n\t<ContentFolder>content</ContentFolder>\n\t<BaseUrl>%s</BaseUrl>\n</Settings>\n' "$_RBX_BASE" > "$_EXE_DIR/AppSettings.xml" 2>/dev/null || true
        fi
        ;;
    esac
  fi
}
_ensure_bcryptprimitives
_sync_wine_proxy
_show_err() {
  _TITLE="$1"
  _TEXT="$2"
  if command -v zenity >/dev/null 2>&1; then
    zenity --error --title="$_TITLE" --text="$_TEXT" 2>/dev/null || true
  elif command -v xmessage >/dev/null 2>&1; then
    printf '%s\n' "$_TEXT" | xmessage -center -file - >/dev/null 2>&1 || true
  else
    printf '%s\n' "$_TEXT" >&2
  fi
}
_resolve_lnk() {
  _LNK="$1"
  command -v python3 >/dev/null 2>&1 || return 1
  python3 - "$_LNK" "$WINEPREFIX" <<'PY'
import os, re, struct, sys

lnk_path, prefix = sys.argv[1], sys.argv[2]
drive_c = os.path.join(prefix, 'drive_c')
try:
    with open(lnk_path, 'rb') as f:
        data = f.read()
except Exception:
    sys.exit(1)

if len(data) < 0x4C or struct.unpack_from('<I', data, 0)[0] != 0x4C:
    sys.exit(1)

flags = struct.unpack_from('<I', data, 0x14)[0]
is_unicode = bool(flags & 0x80)
pos = 0x4C

def read_cstr(buf, off):
    end = buf.find(b'\x00', off)
    if end == -1:
        end = len(buf)
    return buf[off:end].decode('latin-1', errors='replace')

def read_wstr(buf, off):
    out = bytearray()
    i = off
    while i + 1 < len(buf):
        ch = buf[i:i+2]
        if ch == b'\x00\x00':
            break
        out.extend(ch)
        i += 2
    return out.decode('utf-16le', errors='replace')

def read_sdata(buf, off):
    if off + 2 > len(buf):
        return '', off
    cnt = struct.unpack_from('<H', buf, off)[0]
    off += 2
    if is_unicode:
        byte_len = cnt * 2
        s = buf[off:off+byte_len].decode('utf-16le', errors='replace')
    else:
        byte_len = cnt
        s = buf[off:off+byte_len].decode('latin-1', errors='replace')
    return s, off + byte_len

if flags & 0x01:
    if pos + 2 > len(data):
        sys.exit(1)
    id_len = struct.unpack_from('<H', data, pos)[0]
    pos += 2 + id_len

local_path = ''
if flags & 0x02:
    if pos + 4 <= len(data):
        info_size = struct.unpack_from('<I', data, pos)[0]
        info_end = min(len(data), pos + info_size)
        if info_size >= 0x1C and pos + 0x1C <= len(data):
            hdr_size = struct.unpack_from('<I', data, pos + 4)[0]
            info_flags = struct.unpack_from('<I', data, pos + 8)[0]
            if info_flags & 0x01:
                lb_off = struct.unpack_from('<I', data, pos + 16)[0]
                cs_off = struct.unpack_from('<I', data, pos + 24)[0]
                base = ''
                suffix = ''
                if hdr_size >= 0x24 and pos + 0x24 <= len(data):
                    lb_off_u = struct.unpack_from('<I', data, pos + 28)[0]
                    cs_off_u = struct.unpack_from('<I', data, pos + 32)[0]
                    if lb_off_u:
                        base = read_wstr(data, pos + lb_off_u)
                    if cs_off_u:
                        suffix = read_wstr(data, pos + cs_off_u)
                if not base and lb_off:
                    base = read_cstr(data, pos + lb_off)
                if not suffix and cs_off:
                    suffix = read_cstr(data, pos + cs_off)
                local_path = base + suffix
        pos = info_end

if flags & 0x04:
    _, pos = read_sdata(data, pos)
rel_path = ''
if flags & 0x08:
    rel_path, pos = read_sdata(data, pos)
work_dir = ''
if flags & 0x10:
    work_dir, pos = read_sdata(data, pos)
args = ''
if flags & 0x20:
    args, pos = read_sdata(data, pos)
if flags & 0x40:
    _, pos = read_sdata(data, pos)

env_path = ''
while pos + 8 <= len(data):
    bsize = struct.unpack_from('<I', data, pos)[0]
    if bsize < 4:
        break
    bsig = struct.unpack_from('<I', data, pos + 4)[0]
    if bsig == 0xA0000001 and bsize >= 0x314 and pos + 0x314 <= len(data):
        u_raw = data[pos + 8 + 260:pos + 8 + 260 + 520]
        env_path = u_raw.split(b'\x00\x00', 1)[0].decode('utf-16le', errors='replace')
        if not env_path:
            a_raw = data[pos + 8:pos + 8 + 260]
            env_path = a_raw.split(b'\x00', 1)[0].decode('latin-1', errors='replace')
        break
    pos += bsize

candidate = local_path or env_path or rel_path
if not candidate:
    sys.exit(1)

def expand_win_path(p):
    p = p.strip().strip('"')
    user = os.environ.get('USER') or os.path.basename(os.environ.get('HOME', 'root')) or 'root'
    repls = {
        'LOCALAPPDATA': f'C:\\users\\{user}\\AppData\\Local',
        'APPDATA': f'C:\\users\\{user}\\AppData\\Roaming',
        'USERPROFILE': f'C:\\users\\{user}',
        'PROGRAMFILES': 'C:\\Program Files',
        'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
        'WINDIR': 'C:\\windows',
        'SYSTEMROOT': 'C:\\windows',
    }
    return re.sub(r'%([^%]+)%', lambda m: repls.get(m.group(1).upper(), m.group(0)), p)

def resolve_ci(win_p):
    win_p = expand_win_path(win_p)
    if win_p.startswith('/'):
        return win_p if os.path.exists(win_p) else ''
    m = re.match(r'^([a-zA-Z]):[\\/](.*)$', win_p)
    if not m:
        return ''
    drive, rest = m.group(1).lower(), m.group(2)
    base = drive_c if drive == 'c' else os.path.join(prefix, 'dosdevices', f'{drive}:')
    if not os.path.isdir(base):
        return ''
    cur = base
    for seg in [s for s in re.split(r'[\\/]+', rest) if s]:
        exact = os.path.join(cur, seg)
        if os.path.exists(exact):
            cur = exact
            continue
        low = seg.lower()
        found = None
        try:
            for item in os.listdir(cur):
                if item.lower() == low:
                    found = os.path.join(cur, item)
                    break
        except Exception:
            return ''
        if not found:
            return ''
        cur = found
    return cur

resolved_exe = resolve_ci(candidate)
if not resolved_exe and env_path and env_path != candidate:
    resolved_exe = resolve_ci(env_path)
if not resolved_exe and rel_path:
    joined = os.path.normpath(os.path.join(os.path.dirname(lnk_path), rel_path.replace('\\', '/')))
    if os.path.exists(joined):
        resolved_exe = joined
if not resolved_exe or not os.path.isfile(resolved_exe):
    sys.exit(1)

resolved_wd = resolve_ci(work_dir) if work_dir else ''
if not resolved_wd or not os.path.isdir(resolved_wd):
    resolved_wd = os.path.dirname(resolved_exe)

print(resolved_exe)
print(resolved_wd)
print(args)
PY
}
_find_roblox_exe() {
  _NAME="$1"
  find "$WINEPREFIX/drive_c" -maxdepth 7 -type f -iname "$_NAME" -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2-
}
_check_roblox_cdn() {
  _VARIANT="$1"
  _URL="https://clientsettingscdn.roblox.com/v2/client-version/${_VARIANT}"
  case " ${HTTPS_PROXY:-} ${https_proxy:-} ${HTTP_PROXY:-} ${http_proxy:-} ${ALL_PROXY:-} ${all_proxy:-} " in
    *" https://"*)
      _show_err "Roblox — Proxy không hỗ trợ HTTPS scheme" "Biến proxy đang dùng tiền tố https:// mà libcurl trong bộ cài Roblox không hỗ trợ. Hãy dùng proxy bridge http://127.0.0.1:<port>."
      return 1
      ;;
  esac
  if ! command -v curl >/dev/null 2>&1; then
    return 0
  fi
  _ERR="$(curl -fsS --connect-timeout 30 --max-time 0 --retry 2 --retry-delay 2 -o /dev/null "$_URL" 2>&1)"
  _CRC=$?
  if [ "$_CRC" -ne 0 ]; then
    _VM_SEG=""
    case "$HOME" in
      */data/homes/*) _VM_SEG="$(basename "$HOME")" ;;
    esac
    _API_PORT="${PORT:-3000}"
    if [ -n "$_VM_SEG" ]; then
      curl -fsS --connect-timeout 20 --max-time 0 -X POST "http://127.0.0.1:${_API_PORT}/api/v1/vms/${_VM_SEG}/network/ensure-roblox" >/dev/null 2>&1 || true
      if [ -f "${HOME}/.moon-net.env" ]; then
        . "${HOME}/.moon-net.env"
      fi
      _ERR="$(curl -fsS --connect-timeout 30 --max-time 0 --retry 2 --retry-delay 2 -o /dev/null "$_URL" 2>&1)"
      _CRC=$?
    fi
  fi
  if [ "$_CRC" -ne 0 ]; then
    _PROXY_INFO="${MOON_VM_PROXY_URL:-${HTTPS_PROXY:-${https_proxy:-direct}}}"
    _DETAIL="$(printf '%s' "$_ERR" | head -c 220 | tr '\n' ' ')"
    _MSG="$(printf 'Không thể kết nối tới clientsettingscdn.roblox.com (%s, mã lỗi curl: %s) sau khi đã tự động xoay proxy sạch.\n\nĐường mạng đang dùng: %s\nChi tiết: %s\n\nVui lòng bấm "Đổi IP / Cổng" hoặc "Đồng bộ ProxyScrape" trên Moon Studio rồi mở lại.' "$_VARIANT" "$_CRC" "$_PROXY_INFO" "$_DETAIL")"
    _show_err "Roblox — Lỗi mạng / Proxy" "$_MSG"
    return 1
  fi
  return 0
}
case "$TARGET" in
  *.msi|*.MSI)
    exec wine msiexec /i "$TARGET" "$@"
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx][Pp][Ll][Aa][Yy][Ee][Rr][Ll][Aa][Uu][Nn][Cc][Hh][Ee][Rr].[Ee][Xx][Ee])
    _MSG="$(printf 'Tệp RobloxPlayerLauncher.exe đã ngừng hoạt động (bị lỗi 403 Forbidden từ máy chủ S3 cũ của Roblox).\n\nHãy gỡ và tải lại từ Kho Ứng Dụng để sử dụng RobloxPlayerInstaller.exe mới nhất, hoặc dùng RobloxStudioInstaller.exe (Roblox Studio chạy được qua Wine OpenGL).')"
    _show_err "Roblox Launcher đã cũ" "$_MSG"
    exit 1
    ;;
  *.lnk|*.LNK)
    _BASE="$(basename "$TARGET")"
    _RES_EXE=""
    _RES_WD=""
    _RES_ARGS=""
    _PARSED="$(_resolve_lnk "$TARGET" 2>/dev/null || true)"
    if [ -n "$_PARSED" ]; then
      _RES_EXE="$(printf '%s\n' "$_PARSED" | sed -n '1p')"
      _RES_WD="$(printf '%s\n' "$_PARSED" | sed -n '2p')"
      _RES_ARGS="$(printf '%s\n' "$_PARSED" | sed -n '3p')"
    fi
    if [ -z "$_RES_EXE" ] || [ ! -f "$_RES_EXE" ]; then
      case "$_BASE" in
        *[Rr][Oo][Bb][Ll][Oo][Xx]*[Ss][Tt][Uu][Dd][Ii][Oo]*)
          _RES_EXE="$(_find_roblox_exe "RobloxStudioBeta.exe")"
          ;;
        *[Rr][Oo][Bb][Ll][Oo][Xx]*[Pp][Ll][Aa][Yy][Ee][Rr]*)
          _RES_EXE="$(_find_roblox_exe "RobloxPlayerBeta.exe")"
          ;;
      esac
      [ -n "$_RES_EXE" ] && _RES_WD="$(dirname "$_RES_EXE")"
    fi
    if [ -n "$_RES_EXE" ] && [ -f "$_RES_EXE" ]; then
      _ensure_studio_support "$_RES_EXE"
      [ -n "$_RES_WD" ] && [ -d "$_RES_WD" ] && cd "$_RES_WD" 2>/dev/null || true
      _LOG="/tmp/moon-wine-lnk.log"
      if [ -n "$_RES_ARGS" ]; then
        wine "$_RES_EXE" $_RES_ARGS "$@" >"$_LOG" 2>&1
      else
        wine "$_RES_EXE" "$@" >"$_LOG" 2>&1
      fi
      _RC=$?
    else
      _LOG="/tmp/moon-wine-lnk.log"
      wine start /unix "$TARGET" "$@" >"$_LOG" 2>&1
      _RC=$?
    fi
    if [ "$_RC" -ne 0 ] || grep -qiE "wine is not supported|hyperion|byfron|HttpQueryInfo.*Forbidden|s3\.amazonaws\.com/setup\.roblox" "$_LOG" 2>/dev/null; then
      _SNIP="$(head -c 260 "$_LOG" 2>/dev/null | tr '\n' ' ')"
      if grep -qiE "HttpQueryInfo.*Forbidden|s3\.amazonaws\.com/setup\.roblox" "$_LOG" 2>/dev/null; then
        _MSG="$(printf 'Shortcut "%s" gọi bộ cài Roblox cũ (bị lỗi 403 Forbidden từ máy chủ S3 cũ).\n\nChi tiết: %s\n\nCách khắc phục: tải RobloxPlayerInstaller.exe mới nhất hoặc dùng RobloxStudioInstaller.exe (Wine OpenGL) từ Kho Ứng Dụng.' "$_BASE" "$_SNIP")"
        _show_err "Roblox — Bộ cài cũ (403)" "$_MSG"
      else
        case "$_BASE" in
          *[Rr][Oo][Bb][Ll][Oo][Xx]*[Pp][Ll][Aa][Yy][Ee][Rr]*)
            _MSG="$(printf 'Không thể chạy "%s" qua Wine Linux (mã thoát: %s).\n\nRoblox Player gốc (.exe) tích hợp chống gian lận Hyperion/Byfron nên bị Roblox chặn trực tiếp trên Wine.\n\nChi tiết: %s\n\nPhương án thay thế thực tế:\n- Roblox Studio: không bị Hyperion chặn, có thể chạy qua Wine / Vinegar.\n- Linux thật (có systemd + Flatpak): dùng Sober (org.vinegarhq.Sober).\n- Hoặc chạy trên Windows 10 gốc.' "$_BASE" "$_RC" "$_SNIP")"
            _show_err "Roblox Player trên Wine" "$_MSG"
            ;;
          *)
            _MSG="$(printf 'Không thể mở shortcut "%s" bằng Wine (mã thoát: %s).\n\nĐích: %s\nChi tiết: %s' "$_BASE" "$_RC" "${_RES_EXE:-start /unix}" "$_SNIP")"
            _show_err "Wine Shortcut" "$_MSG"
            ;;
        esac
      fi
      [ "$_RC" -ne 0 ] && exit "$_RC"
      exit 1
    fi
    exit 0
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx][Ss][Tt][Uu][Dd][Ii][Oo][Ii][Nn][Ss][Tt][Aa][Ll][Ll][Ee][Rr].[Ee][Xx][Ee])
    _check_roblox_cdn "WindowsStudio64" || exit 1
    exec wine "$TARGET" "$@"
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx][Pp][Ll][Aa][Yy][Ee][Rr][Ii][Nn][Ss][Tt][Aa][Ll][Ll][Ee][Rr].[Ee][Xx][Ee])
    _check_roblox_cdn "WindowsPlayer" || exit 1
    exec wine "$TARGET" "$@"
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx][Ss][Tt][Uu][Dd][Ii][Oo][Bb][Ee][Tt][Aa].[Ee][Xx][Ee])
    _ensure_studio_support "$TARGET"
    exec wine "$TARGET" "$@"
    ;;
  *)
    _ensure_studio_support "$TARGET"
    exec wine "$TARGET" "$@"
    ;;
esac
EOF

COPY <<'EOF' /usr/share/applications/wine-exe-runner.desktop
[Desktop Entry]
Type=Application
Name=Run Windows Application / Shortcut (Wine)
Comment=Launch Windows .exe, .msi, or .lnk shortcut with Wine
Exec=/usr/local/bin/wine-launcher %f
Icon=wine
Terminal=false
NoDisplay=false
MimeType=application/x-ms-dos-executable;application/x-msi;application/vnd.microsoft.portable-executable;application/x-msdownload;application/x-ms-shortcut;application/x-ms-lnk;application/x-wine-extension-lnk;
Categories=System;Utility;
EOF

COPY <<'EOF' /usr/share/mime/packages/moon-ms-shortcut.xml
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-ms-shortcut">
    <comment>Windows Shortcut</comment>
    <alias type="application/x-ms-lnk"/>
    <alias type="application/x-wine-extension-lnk"/>
    <glob pattern="*.lnk"/>
    <glob pattern="*.LNK"/>
    <magic priority="60">
      <match type="little32" value="0x0000004c" offset="0">
        <match type="little32" value="0x00021401" offset="4"/>
      </match>
    </magic>
    <icon name="application-x-ms-shortcut"/>
    <generic-icon name="application-x-executable"/>
  </mime-type>
</mime-info>
EOF

COPY <<'EOF' /usr/local/bin/sober-roblox
#!/bin/sh
# MOON_SOBER_V2: Launch official org.vinegarhq.Sober via Flatpak with VM proxy support and zero curl/flatpak timeout
if [ -z "$MOON_VM_PROXY_URL" ] && [ -f "${HOME}/.moon-net.env" ]; then
  . "${HOME}/.moon-net.env"
fi
_show_err() {
  _TITLE="$1"
  _TEXT="$2"
  if command -v zenity >/dev/null 2>&1; then
    zenity --error --title="$_TITLE" --text="$_TEXT" 2>/dev/null || true
  elif command -v xmessage >/dev/null 2>&1; then
    printf '%s\n' "$_TEXT" | xmessage -center -file - >/dev/null 2>&1 || true
  else
    printf '%s\n' "$_TEXT" >&2
  fi
}
KERNEL="$(uname -r 2>/dev/null || echo unknown)"
case "$KERNEL" in
  *gvisor*|*GVISOR*)
    _show_err "Sober (Roblox Android)" "Không thể chạy Sober (org.vinegarhq.Sober) trên nhân $KERNEL.\n\nSober bắt buộc Linux kernel >= 5.11 thật + Flatpak (bubblewrap) + GPU Vulkan/OpenGL ES 3.0 (/dev/dri). Máy chủ/container gVisor này không có kernel >= 5.11 và không có GPU (/dev/dri).\n\nTrên VPS KVM/máy Linux thật (kernel >= 5.11 + GPU), nút Sober sẽ tự cài và chạy trực tiếp."
    exit 1
    ;;
esac
flatpak remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo >/dev/null 2>&1 || true
if ! flatpak info org.vinegarhq.Sober >/dev/null 2>&1; then
  if command -v zenity >/dev/null 2>&1 && [ -n "$DISPLAY" ]; then
    (flatpak install --noninteractive -y flathub org.vinegarhq.Sober 2>&1) | zenity --progress --pulsate --auto-close --no-cancel --title="Sober (Roblox Android)" --text="Đang cài org.vinegarhq.Sober từ Flathub qua mạng/proxy (không giới hạn timeout, vui lòng chờ)..." 2>/dev/null
    _FRC=$?
  else
    flatpak install --noninteractive -y flathub org.vinegarhq.Sober
    _FRC=$?
  fi
  if [ "$_FRC" -ne 0 ] && ! flatpak info org.vinegarhq.Sober >/dev/null 2>&1; then
    _show_err "Sober (Roblox Android)" "Không thể cài org.vinegarhq.Sober từ Flathub trên môi trường này (kernel: $KERNEL)."
    exit 1
  fi
fi
exec flatpak run org.vinegarhq.Sober "$@"
EOF

COPY <<'EOF' /usr/local/bin/moon-lnk-thumbnailer
#!/bin/sh
# MOON_LNK_THUMB_V1: Render real Roblox/Studio or extracted .exe icons for Windows .lnk shortcuts in XFCE/Thunar
INPUT="$1"
OUTPUT="$2"
[ -z "$INPUT" ] || [ -z "$OUTPUT" ] && exit 1
BASE="$(basename "$INPUT")"
case "$BASE" in
  *[Rr][Oo][Bb][Ll][Oo][Xx]*[Ss][Tt][Uu][Dd][Ii][Oo]*)
    if [ -f /usr/share/icons/hicolor/256x256/apps/roblox-studio.png ]; then
      cp -f /usr/share/icons/hicolor/256x256/apps/roblox-studio.png "$OUTPUT" && exit 0
    fi
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx]*[Pp][Ll][Aa][Yy][Ee][Rr]*)
    if [ -f /usr/share/icons/hicolor/256x256/apps/roblox.png ]; then
      cp -f /usr/share/icons/hicolor/256x256/apps/roblox.png "$OUTPUT" && exit 0
    fi
    ;;
esac
if command -v wrestool >/dev/null 2>&1 && command -v icotool >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  TMPD="$(mktemp -d /tmp/moon-lnk-thumb-XXXXXX 2>/dev/null || echo /tmp/moon-lnk-thumb-$$)"
  mkdir -p "$TMPD"
  EXE="$(python3 - "$INPUT" "${WINEPREFIX:-${HOME}/.wine}" <<'PY' 2>/dev/null || true
import os, re, struct, sys
lnk_path, prefix = sys.argv[1], sys.argv[2]
data = open(lnk_path, 'rb').read()
if len(data) < 0x4C or struct.unpack_from('<I', data, 0)[0] != 0x4C:
    sys.exit(1)
flags = struct.unpack_from('<I', data, 0x14)[0]
pos = 0x4C
if flags & 0x01:
    pos += 2 + struct.unpack_from('<H', data, pos)[0]
if flags & 0x02:
    info_size = struct.unpack_from('<I', data, pos)[0]
    info_flags = struct.unpack_from('<I', data, pos + 8)[0]
    if info_flags & 0x01:
        lb = struct.unpack_from('<I', data, pos + 16)[0]
        raw = data[pos + lb:].split(b'\x00', 1)[0].decode('latin-1', errors='replace')
        m = re.match(r'^([a-zA-Z]):[\\/](.*)$', raw)
        if m:
            cur = os.path.join(prefix, 'drive_c') if m.group(1).lower() == 'c' else os.path.join(prefix, 'dosdevices', f'{m.group(1).lower()}:')
            for seg in [s for s in re.split(r'[\\/]+', m.group(2)) if s]:
                hits = [x for x in os.listdir(cur) if x.lower() == seg.lower()] if os.path.isdir(cur) else []
                if not hits: break
                cur = os.path.join(cur, hits[0])
            if os.path.isfile(cur):
                print(cur)
PY
)"
  if [ -n "$EXE" ] && [ -f "$EXE" ]; then
    wrestool -x -t 14 "$EXE" -o "$TMPD/" >/dev/null 2>&1 || true
    for f in "$TMPD"/*.ico; do [ -f "$f" ] && icotool -x "$f" -o "$TMPD/" >/dev/null 2>&1 || true; done
    BEST="$(ls "$TMPD"/*256x256*.png "$TMPD"/*128x128*.png "$TMPD"/*48x48*.png "$TMPD"/*.png 2>/dev/null | head -n 1)"
    if [ -n "$BEST" ] && [ -f "$BEST" ]; then
      cp -f "$BEST" "$OUTPUT" && rm -rf "$TMPD" && exit 0
    fi
  fi
  rm -rf "$TMPD"
fi
exit 1
EOF

COPY <<'EOF' /usr/share/thumbnailers/moon-lnk.thumbnailer
[Thumbnailer Entry]
TryExec=/usr/local/bin/moon-lnk-thumbnailer
Exec=/usr/local/bin/moon-lnk-thumbnailer %i %o
MimeType=application/x-ms-shortcut;application/x-ms-lnk;application/x-wine-extension-lnk;
EOF

RUN chmod 755 /usr/local/bin/wine-launcher /usr/local/bin/sober-roblox /usr/local/bin/moon-lnk-thumbnailer \
  && chmod 644 /usr/share/mime/packages/moon-ms-shortcut.xml /usr/share/thumbnailers/moon-lnk.thumbnailer \
  && mkdir -p /usr/share/icons/hicolor/scalable/mimetypes /usr/share/icons/hicolor/256x256/apps /usr/share/icons/hicolor/48x48/apps \
  && ln -sf /usr/share/icons/hicolor/scalable/apps/wine.svg /usr/share/icons/hicolor/scalable/mimetypes/application-x-ms-shortcut.svg \
  && (flatpak remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo || true) \
  && (sed -i 's/application\/x-ms-dos-executable;//g' /usr/share/applications/engrampa.desktop || true) \
  && (update-mime-database /usr/share/mime || true) \
  && (update-desktop-database /usr/share/applications || true) \
  && (gtk-update-icon-cache -f -t /usr/share/icons/hicolor || true)

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
COPY --from=iso-downloader /usr/local/bin/download-windows-iso.sh /usr/local/bin/download-windows-iso.sh
COPY --from=iso-downloader /app/data/iso /app/data/iso

RUN cp -f public/assets/icons/roblox.png /usr/share/icons/hicolor/256x256/apps/roblox.png \
  && cp -f public/assets/icons/roblox-48.png /usr/share/icons/hicolor/48x48/apps/roblox.png \
  && cp -f public/assets/icons/roblox-studio.png /usr/share/icons/hicolor/256x256/apps/roblox-studio.png \
  && cp -f public/assets/icons/roblox-studio-48.png /usr/share/icons/hicolor/48x48/apps/roblox-studio.png \
  && (gtk-update-icon-cache -f -t /usr/share/icons/hicolor || true) \
  && npm run build \
  && npm prune --omit=dev \
  && npm cache clean --force \
  && mkdir -p /app/data/disks /app/data/tpm /app/data/provisioning /app/data/iso /app/data/homes /app/data/logs /tmp/uploads

ENV NODE_ENV=production

EXPOSE 3000 3389

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

CMD ["./node_modules/.bin/tsx", "server.ts"]
