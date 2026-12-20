import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

export interface WineExecutionConfig {
  available: boolean;
  binary: string | null;
  wineLoader?: string;
  wineServer?: string;
  supports32BitHostElf: boolean;
  isGvisor: boolean;
  mode: 'wine32-64' | 'wine64-only' | 'unavailable';
}

export function isGvisorKernel(kernelRelease = os.release(), procVersion?: string): boolean {
  if (/gvisor/i.test(kernelRelease)) {
    return true;
  }
  try {
    const versionText =
      procVersion !== undefined
        ? procVersion
        : fs.existsSync('/proc/version')
        ? fs.readFileSync('/proc/version', 'utf8')
        : '';
    return /gvisor/i.test(versionText);
  } catch {
    return false;
  }
}

export function canExecuteLinux32BitElf(options?: {
  probeBinary?: string;
  kernelRelease?: string;
  procVersion?: string;
}): boolean {
  const probeBin = options?.probeBinary ?? '/usr/lib/wine/wine';
  if (fs.existsSync(probeBin)) {
    try {
      const res = spawnSync(probeBin, ['--version'], {
        stdio: 'ignore',
        timeout: 2000,
      });
      if (res.error && (res.error as NodeJS.ErrnoException).code === 'ENOEXEC') {
        return false;
      }
      if (res.status === 0) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return !isGvisorKernel(options?.kernelRelease, options?.procVersion);
}

export function resolveWineExecutionConfig(options?: {
  existsFn?: (p: string) => boolean;
  supports32BitHostElf?: boolean;
  gvisor?: boolean;
}): WineExecutionConfig {
  const exists = options?.existsFn ?? ((p: string) => fs.existsSync(p));
  const isGvisor = options?.gvisor ?? isGvisorKernel();
  const supports32BitHostElf = options?.supports32BitHostElf ?? canExecuteLinux32BitElf();

  const hasWineWrapper = exists('/usr/bin/wine');
  const hasWine32Bin = exists('/usr/lib/wine/wine');
  const hasWine64Bin = exists('/usr/lib/wine/wine64');
  const hasWine64Cmd = exists('/usr/bin/wine64');
  const hasWineserver64 = exists('/usr/lib/wine/wineserver64');
  const hasWineserver = exists('/usr/bin/wineserver');

  if (supports32BitHostElf && hasWineWrapper && (hasWine32Bin || !hasWine64Bin)) {
    return {
      available: true,
      binary: '/usr/bin/wine',
      wineLoader: hasWine32Bin ? '/usr/lib/wine/wine' : hasWine64Bin ? '/usr/lib/wine/wine64' : undefined,
      wineServer: hasWineserver ? '/usr/bin/wineserver' : undefined,
      supports32BitHostElf: true,
      isGvisor,
      mode: 'wine32-64',
    };
  }

  // On 64-bit-only kernels (e.g. gVisor 4.19.0-gvisor), never invoke 32-bit ELF /usr/lib/wine/wine
  if (hasWine64Bin) {
    return {
      available: true,
      binary: '/usr/lib/wine/wine64',
      wineLoader: '/usr/lib/wine/wine64',
      wineServer: hasWineserver64 ? '/usr/lib/wine/wineserver64' : hasWineserver ? '/usr/bin/wineserver' : undefined,
      supports32BitHostElf: false,
      isGvisor,
      mode: 'wine64-only',
    };
  }

  if (hasWine64Cmd) {
    return {
      available: true,
      binary: '/usr/bin/wine64',
      wineLoader: '/usr/bin/wine64',
      wineServer: hasWineserver ? '/usr/bin/wineserver' : undefined,
      supports32BitHostElf: false,
      isGvisor,
      mode: 'wine64-only',
    };
  }

  if (hasWineWrapper && !hasWine32Bin) {
    return {
      available: true,
      binary: '/usr/bin/wine',
      wineServer: hasWineserver ? '/usr/bin/wineserver' : undefined,
      supports32BitHostElf: false,
      isGvisor,
      mode: 'wine64-only',
    };
  }

  return {
    available: false,
    binary: null,
    supports32BitHostElf,
    isGvisor,
    mode: 'unavailable',
  };
}

export function sanitizeWineVmId(vmId?: string): string {
  const cleaned = String(vmId || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'vm-moon-win-01';
}

export function resolveWinePrefixForVm(vmId?: string, homeDir?: string): string {
  if (vmId) {
    return `/var/tmp/moon-wine/${sanitizeWineVmId(vmId)}`;
  }
  if (homeDir) {
    const normalized = homeDir.replace(/\/+$/, '');
    if (normalized === '/home/Administrator') {
      return '/home/Administrator/.wine';
    }
    if (normalized.includes('/data/homes/')) {
      const seg = normalized.split('/data/homes/')[1]?.split('/')[0];
      if (seg) {
        return `/var/tmp/moon-wine/${sanitizeWineVmId(seg)}`;
      }
    }
    if (!normalized.startsWith('/app/')) {
      return `${normalized}/.wine`;
    }
    return `/var/tmp/moon-wine/${sanitizeWineVmId(normalized.split('/').pop() || 'host')}`;
  }
  return '/home/Administrator/.wine';
}

export function buildWineEnvVars(
  baseEnv: NodeJS.ProcessEnv,
  config: WineExecutionConfig
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv };
  if (config.wineLoader) {
    next.WINELOADER = config.wineLoader;
  }
  if (config.wineServer) {
    next.WINESERVER = config.wineServer;
  }
  return next;
}

export function buildWineLauncherScript(): string {
  return `#!/bin/sh
# MOON_WINE_LAUNCHER_V3
# MOON_WINE_LAUNCHER_V4: Safe 32/64-bit Wine loader selector + PulseAudio discovery + external /var/tmp prefix
# MOON_WINE_LAUNCHER_V5: Disable WineDbg / AeDebug crash popups on helper subprocess exceptions
# MOON_WINE_LAUNCHER_V6: Support Windows .lnk shortcut files via wine start /unix
# MOON_WINE_LAUNCHER_V7: Run .lnk/.exe directly via Wine with accurate error reporting (no web redirect)
# MOON_WINE_LAUNCHER_V8: Detect deprecated RobloxPlayerLauncher.exe (S3 403 Forbidden) and guide to RobloxPlayerInstaller.exe / Studio
# MOON_WINE_LAUNCHER_V9: Disable core dumps, load per-VM proxy env, and preflight Roblox CDN reachability/TLS before launch
# MOON_WINE_LAUNCHER_V10: Auto-failover VM proxy for Roblox CDN on TLS/network error without asking to disable proxyon
# MOON_WINE_LAUNCHER_V11: Parse Windows .lnk MS-SHLLINK directly to resolve drive_c exe/args/workdir + no short curl timeouts for slow proxies
# MOON_WINE_LAUNCHER_V12: Provide PE32+ bcryptprimitives.dll forwarder (ProcessPrng -> advapi32.SystemFunction036) for Wine 8.0 + sync WinINet proxy + ensure AppSettings.xml
ulimit -c 0 2>/dev/null || true
TARGET="$1"
[ -z "$TARGET" ] && exit 1
shift

if [ -z "$MOON_VM_PROXY_URL" ] && [ -f "\${HOME}/.moon-net.env" ]; then
  . "\${HOME}/.moon-net.env"
fi

export WINEDLLOVERRIDES="\${WINEDLLOVERRIDES:-mscoree,mshtml,winemenubuilder.exe=;bcryptprimitives=n,b}"
export WINEDEBUG="\${WINEDEBUG:--all}"

if [ -z "$PULSE_SERVER" ]; then
  if [ -n "$XDG_RUNTIME_DIR" ] && [ -S "$XDG_RUNTIME_DIR/pulse/native" ]; then
    export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
    export PULSE_RUNTIME_PATH="$XDG_RUNTIME_DIR/pulse"
  else
    for _sock in /tmp/moon-pulse-*/native; do
      if [ -S "$_sock" ]; then
        export PULSE_SERVER="unix:$_sock"
        export PULSE_RUNTIME_PATH="$(dirname "$_sock")"
        break
      fi
    done
  fi
fi

if [ -z "$WINEPREFIX" ]; then
  case "$HOME" in
    */data/homes/*)
      _VM_SEG=$(basename "$HOME")
      export WINEPREFIX="/var/tmp/moon-wine/\${_VM_SEG:-vm-moon-win-01}"
      ;;
    *)
      export WINEPREFIX="\${HOME}/.wine"
      ;;
  esac
fi
mkdir -p "$WINEPREFIX"

WINE_BIN=""
if [ -x /usr/lib/wine/wine ] && /usr/lib/wine/wine --version >/dev/null 2>&1; then
  WINE_BIN="/usr/bin/wine"
elif [ -x /usr/lib/wine/wine64 ]; then
  WINE_BIN="/usr/lib/wine/wine64"
  export WINELOADER="/usr/lib/wine/wine64"
  if [ -x /usr/lib/wine/wineserver64 ]; then
    export WINESERVER="/usr/lib/wine/wineserver64"
  fi
elif [ -x /usr/bin/wine64 ]; then
  WINE_BIN="/usr/bin/wine64"
  export WINELOADER="/usr/bin/wine64"
elif [ -x /usr/bin/wine ]; then
  WINE_BIN="/usr/bin/wine"
else
  echo "Wine binary not found on host." >&2
  exit 127
fi

if [ ! -f "$WINEPREFIX/.moon-win10-v4" ]; then
  TMP_REG=$(mktemp /tmp/moon-win10-XXXXXX.reg 2>/dev/null || echo "/tmp/moon-win10-$$.reg")
  cat <<'REG' > "$TMP_REG"
Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\\Software\\Wine]
"Version"="win10"

[HKEY_CURRENT_USER\\Software\\Wine\\Direct3D]
"renderer"="gl"
"csmt"=dword:00000001

[HKEY_CURRENT_USER\\Software\\Wine\\DllOverrides]
"bcryptprimitives"="native,builtin"

[HKEY_CURRENT_USER\\Software\\Wine\\Drivers]
"Audio"="pulse,alsa"

[HKEY_CURRENT_USER\\Software\\Wine\\X11 Driver]
"Decorated"="Y"
"Managed"="Y"
"GrabFullscreen"="N"
"UseXVidMode"="N"

[HKEY_CURRENT_USER\\Software\\Wine\\WineDbg]
"ShowCrashDialog"=dword:00000000

[HKEY_CURRENT_USER\\Control Panel\\Desktop]
"FontSmoothing"="2"
"FontSmoothingType"=dword:00000002

[HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion]
"ProductName"="Windows 10 Pro"
"CurrentVersion"="10.0"
"CurrentBuild"="19045"
"CurrentBuildNumber"="19045"
"CSDVersion"=""
"CurrentMajorVersionNumber"=dword:0000000a
"CurrentMinorVersionNumber"=dword:00000000

[HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AeDebug]
"Auto"="0"
"Debugger"=""
REG
  if command -v wineboot >/dev/null 2>&1; then
    WINELOADER="$WINE_BIN" wineboot -u >/dev/null 2>&1 || true
  fi
  "$WINE_BIN" reg import "$TMP_REG" >/dev/null 2>&1 || true
  rm -f "$TMP_REG"
  if [ -z "$DISPLAY" ]; then
    WSRV="\${WINESERVER:-$(command -v wineserver 2>/dev/null || true)}"
    if [ -n "$WSRV" ] && [ -x "$WSRV" ]; then
      "$WSRV" -w >/dev/null 2>&1 || true
    fi
  fi
  touch "$WINEPREFIX/.moon-win10-v1" "$WINEPREFIX/.moon-win10-v2" "$WINEPREFIX/.moon-win10-v3" "$WINEPREFIX/.moon-win10-v4" 2>/dev/null || true
fi

_ensure_bcryptprimitives() {
  # Wine 8.0 (Debian 12 / Ubuntu Jammy) lacks bcryptprimitives.dll required by Roblox Studio dd-win-prof.dll (ProcessPrng).
  if [ -f /usr/lib/x86_64-linux-gnu/wine/x86_64-windows/bcryptprimitives.dll ]; then
    return 0
  fi
  _SYS32="$WINEPREFIX/drive_c/windows/system32"
  mkdir -p "$_SYS32" 2>/dev/null || true
  if [ ! -f "$_SYS32/bcryptprimitives.dll" ] && command -v python3 >/dev/null 2>&1; then
    python3 - "$_SYS32/bcryptprimitives.dll" <<'PY' >/dev/null 2>&1 || true
import struct, sys
FILE_ALIGN, SECT_ALIGN, IMAGE_BASE = 0x200, 0x1000, 0x180000000
text = b'\\xB8\\x01\\x00\\x00\\x00\\xC3'
text_pad = text + b'\\x00' * (FILE_ALIGN - len(text))
rva, dll_off, exp_off, fwd_off = 0x2000, 0x34, 0x50, 0x60
dll_n, exp_n, fwd_s = b'bcryptprimitives.dll\\x00', b'ProcessPrng\\x00', b'advapi32.SystemFunction036\\x00'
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
hdr[0x40:0x44] = b'PE\\x00\\x00'
struct.pack_into('<HHIIIHH', hdr, 0x44, 0x8664, 2, 0, 0, 0, 240, 0x2022)
opt = 0x58
struct.pack_into('<HBBIIIIIQIIHHHHHHIIIIHHQQQQII', hdr, opt,
    0x20B, 14, 0, FILE_ALIGN, FILE_ALIGN, 0, 0x1000, 0x1000, IMAGE_BASE,
    SECT_ALIGN, FILE_ALIGN, 6, 0, 0, 0, 6, 0, 0, 0x3000, FILE_ALIGN, 0, 2, 0x0160,
    0x100000, 0x1000, 0x100000, 0x1000, 0, 16)
struct.pack_into('<II', hdr, opt + 112, rva, exp_sz)
sh = opt + 240
hdr[sh:sh+8] = b'.text\\x00\\x00\\x00'
struct.pack_into('<IIIIIIHHI', hdr, sh + 8, len(text), 0x1000, FILE_ALIGN, 0x200, 0, 0, 0, 0, 0x60000020)
sh2 = sh + 40
hdr[sh2:sh2+8] = b'.rdata\\x00\\x00'
struct.pack_into('<IIIIIIHHI', hdr, sh2 + 8, exp_sz, 0x2000, FILE_ALIGN, 0x400, 0, 0, 0, 0, 0x40000040)
with open(sys.argv[1], 'wb') as f:
    f.write(hdr); f.write(text_pad); f.write(rdata)
PY
  fi
}

_sync_wine_proxy() {
  _RAW_PROXY="\${MOON_VM_PROXY_URL:-\${HTTPS_PROXY:-\${https_proxy:-\${HTTP_PROXY:-\${http_proxy:-}}}}}"
  [ -z "$_RAW_PROXY" ] && return 0
  _HOSTPORT="$(printf '%s' "$_RAW_PROXY" | sed -E 's#^[a-zA-Z0-9+.-]+://##; s#/.*$##')"
  [ -z "$_HOSTPORT" ] && return 0
  _PROXY_REG=$(mktemp /tmp/moon-proxy-XXXXXX.reg 2>/dev/null || echo "/tmp/moon-proxy-$$.reg")
  cat <<REG > "$_PROXY_REG"
Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings]
"ProxyEnable"=dword:00000001
"ProxyServer"="$_HOSTPORT"
"ProxyOverride"="localhost;127.0.0.1;<local>"
REG
  "$WINE_BIN" reg import "$_PROXY_REG" >/dev/null 2>&1 || true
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
          printf '<?xml version="1.0" encoding="UTF-8"?>\\n<Settings>\\n\\t<ContentFolder>content</ContentFolder>\\n\\t<BaseUrl>%s</BaseUrl>\\n</Settings>\\n' "$_RBX_BASE" > "$_EXE_DIR/AppSettings.xml" 2>/dev/null || true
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
    printf '%s\\n' "$_TEXT" | xmessage -center -file - >/dev/null 2>&1 || true
  else
    printf '%s\\n' "$_TEXT" >&2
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
    end = buf.find(b'\\x00', off)
    if end == -1:
        end = len(buf)
    return buf[off:end].decode('latin-1', errors='replace')

def read_wstr(buf, off):
    out = bytearray()
    i = off
    while i + 1 < len(buf):
        ch = buf[i:i+2]
        if ch == b'\\x00\\x00':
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

if flags & 0x01:  # HasLinkTargetIDList
    if pos + 2 > len(data):
        sys.exit(1)
    id_len = struct.unpack_from('<H', data, pos)[0]
    pos += 2 + id_len

local_path = ''
if flags & 0x02:  # HasLinkInfo
    if pos + 4 <= len(data):
        info_size = struct.unpack_from('<I', data, pos)[0]
        info_end = min(len(data), pos + info_size)
        if info_size >= 0x1C and pos + 0x1C <= len(data):
            hdr_size = struct.unpack_from('<I', data, pos + 4)[0]
            info_flags = struct.unpack_from('<I', data, pos + 8)[0]
            if info_flags & 0x01:  # VolumeIDAndLocalBasePath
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

if flags & 0x04:  # HasName
    _, pos = read_sdata(data, pos)
rel_path = ''
if flags & 0x08:  # HasRelativePath
    rel_path, pos = read_sdata(data, pos)
work_dir = ''
if flags & 0x10:  # HasWorkingDir
    work_dir, pos = read_sdata(data, pos)
args = ''
if flags & 0x20:  # HasArguments
    args, pos = read_sdata(data, pos)
if flags & 0x40:  # HasIconLocation
    _, pos = read_sdata(data, pos)

env_path = ''
while pos + 8 <= len(data):
    bsize = struct.unpack_from('<I', data, pos)[0]
    if bsize < 4:
        break
    bsig = struct.unpack_from('<I', data, pos + 4)[0]
    if bsig == 0xA0000001 and bsize >= 0x314 and pos + 0x314 <= len(data):
        u_raw = data[pos + 8 + 260:pos + 8 + 260 + 520]
        env_path = u_raw.split(b'\\x00\\x00', 1)[0].decode('utf-16le', errors='replace')
        if not env_path:
            a_raw = data[pos + 8:pos + 8 + 260]
            env_path = a_raw.split(b'\\x00', 1)[0].decode('latin-1', errors='replace')
        break
    pos += bsize

candidate = local_path or env_path or rel_path
if not candidate:
    sys.exit(1)

def expand_win_path(p):
    p = p.strip().strip('"')
    user = os.environ.get('USER') or os.path.basename(os.environ.get('HOME', 'root')) or 'root'
    repls = {
        'LOCALAPPDATA': f'C:\\\\users\\\\{user}\\\\AppData\\\\Local',
        'APPDATA': f'C:\\\\users\\\\{user}\\\\AppData\\\\Roaming',
        'USERPROFILE': f'C:\\\\users\\\\{user}',
        'PROGRAMFILES': 'C:\\\\Program Files',
        'PROGRAMFILES(X86)': 'C:\\\\Program Files (x86)',
        'WINDIR': 'C:\\\\windows',
        'SYSTEMROOT': 'C:\\\\windows',
    }
    def sub(m):
        return repls.get(m.group(1).upper(), m.group(0))
    return re.sub(r'%([^%]+)%', sub, p)

def resolve_ci(win_p):
    win_p = expand_win_path(win_p)
    if win_p.startswith('/'):
        return win_p if os.path.exists(win_p) else ''
    m = re.match(r'^([a-zA-Z]):[\\\\/](.*)$', win_p)
    if not m:
        return ''
    drive, rest = m.group(1).lower(), m.group(2)
    base = drive_c if drive == 'c' else os.path.join(prefix, 'dosdevices', f'{drive}:')
    if not os.path.isdir(base):
        return ''
    cur = base
    for seg in [s for s in re.split(r'[\\\\/]+', rest) if s]:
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
    joined = os.path.normpath(os.path.join(os.path.dirname(lnk_path), rel_path.replace('\\\\', '/')))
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
  find "$WINEPREFIX/drive_c" -maxdepth 7 -type f -iname "$_NAME" -printf '%T@ %p\\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2-
}

_check_roblox_cdn() {
  _VARIANT="$1"
  _URL="https://clientsettingscdn.roblox.com/v2/client-version/\${_VARIANT}"
  case " \${HTTPS_PROXY:-} \${https_proxy:-} \${HTTP_PROXY:-} \${http_proxy:-} \${ALL_PROXY:-} \${all_proxy:-} " in
    *" https://"*)
      _show_err "Roblox — Proxy không hỗ trợ HTTPS scheme" "Biến proxy đang dùng tiền tố https:// mà libcurl trong bộ cài Roblox không hỗ trợ. Hãy dùng proxy bridge http://127.0.0.1:<port>."
      return 1
      ;;
  esac
  if ! command -v curl >/dev/null 2>&1; then
    return 0
  fi
  # No --max-time cutoff: slow free proxies can take a long time to respond without being dead.
  _ERR="$(curl -fsS --connect-timeout 30 --max-time 0 --retry 2 --retry-delay 2 -o /dev/null "$_URL" 2>&1)"
  _CRC=$?
  if [ "$_CRC" -ne 0 ]; then
    _VM_SEG=""
    case "$HOME" in
      */data/homes/*) _VM_SEG="$(basename "$HOME")" ;;
    esac
    _API_PORT="\${PORT:-3000}"
    if [ -n "$_VM_SEG" ]; then
      curl -fsS --connect-timeout 20 --max-time 0 -X POST "http://127.0.0.1:\${_API_PORT}/api/v1/vms/\${_VM_SEG}/network/ensure-roblox" >/dev/null 2>&1 || true
      if [ -f "\${HOME}/.moon-net.env" ]; then
        . "\${HOME}/.moon-net.env"
      fi
      _ERR="$(curl -fsS --connect-timeout 30 --max-time 0 --retry 2 --retry-delay 2 -o /dev/null "$_URL" 2>&1)"
      _CRC=$?
    fi
  fi
  if [ "$_CRC" -ne 0 ]; then
    _PROXY_INFO="\${MOON_VM_PROXY_URL:-\${HTTPS_PROXY:-\${https_proxy:-direct}}}"
    _DETAIL="$(printf '%s' "$_ERR" | head -c 220 | tr '\\n' ' ')"
    _MSG="$(printf 'Không thể kết nối tới clientsettingscdn.roblox.com (%s, mã lỗi curl: %s) sau khi đã tự động xoay proxy sạch.\\n\\nĐường mạng đang dùng: %s\\nChi tiết: %s\\n\\nVui lòng bấm "Đổi IP / Cổng" hoặc "Đồng bộ ProxyScrape" trên Moon Studio rồi mở lại.' "$_VARIANT" "$_CRC" "$_PROXY_INFO" "$_DETAIL")"
    _show_err "Roblox — Lỗi mạng / Proxy" "$_MSG"
    return 1
  fi
  return 0
}

case "$TARGET" in
  *.msi|*.MSI)
    exec "$WINE_BIN" msiexec /i "$TARGET" "$@"
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx][Pp][Ll][Aa][Yy][Ee][Rr][Ll][Aa][Uu][Nn][Cc][Hh][Ee][Rr].[Ee][Xx][Ee])
    _MSG="$(printf 'Tệp RobloxPlayerLauncher.exe đã ngừng hoạt động (bị lỗi 403 Forbidden từ máy chủ S3 cũ của Roblox).\\n\\nHãy gỡ và tải lại từ Kho Ứng Dụng để sử dụng RobloxPlayerInstaller.exe mới nhất, hoặc dùng RobloxStudioInstaller.exe (Roblox Studio chạy được qua Wine OpenGL).')"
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
      _RES_EXE="$(printf '%s\\n' "$_PARSED" | sed -n '1p')"
      _RES_WD="$(printf '%s\\n' "$_PARSED" | sed -n '2p')"
      _RES_ARGS="$(printf '%s\\n' "$_PARSED" | sed -n '3p')"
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
      # Run resolved target directly via Wine (far more reliable than wine start /unix for Roblox .lnk!)
      if [ -n "$_RES_ARGS" ]; then
        # shellcheck disable=SC2086
        "$WINE_BIN" "$_RES_EXE" $_RES_ARGS "$@" >"$_LOG" 2>&1
      else
        "$WINE_BIN" "$_RES_EXE" "$@" >"$_LOG" 2>&1
      fi
      _RC=$?
    else
      _LOG="/tmp/moon-wine-lnk.log"
      "$WINE_BIN" start /unix "$TARGET" "$@" >"$_LOG" 2>&1
      _RC=$?
    fi
    if [ "$_RC" -ne 0 ] || grep -qiE "wine is not supported|hyperion|byfron|HttpQueryInfo.*Forbidden|s3\\.amazonaws\\.com/setup\\.roblox" "$_LOG" 2>/dev/null; then
      _SNIP="$(head -c 260 "$_LOG" 2>/dev/null | tr '\\n' ' ')"
      if grep -qiE "HttpQueryInfo.*Forbidden|s3\\.amazonaws\\.com/setup\\.roblox" "$_LOG" 2>/dev/null; then
        _MSG="$(printf 'Shortcut "%s" gọi bộ cài Roblox cũ (bị lỗi 403 Forbidden từ máy chủ S3 cũ).\\n\\nChi tiết: %s\\n\\nCách khắc phục: tải RobloxPlayerInstaller.exe mới nhất hoặc dùng RobloxStudioInstaller.exe (Wine OpenGL) từ Kho Ứng Dụng.' "$_BASE" "$_SNIP")"
        _show_err "Roblox — Bộ cài cũ (403)" "$_MSG"
      else
        case "$_BASE" in
          *[Rr][Oo][Bb][Ll][Oo][Xx]*[Pp][Ll][Aa][Yy][Ee][Rr]*)
            _MSG="$(printf 'Không thể chạy "%s" qua Wine Linux (mã thoát: %s).\\n\\nRoblox Player gốc (.exe) tích hợp chống gian lận Hyperion/Byfron nên bị Roblox chặn trực tiếp trên Wine.\\n\\nChi tiết: %s\\n\\nPhương án thay thế thực tế:\\n- Roblox Studio: không bị Hyperion chặn, có thể chạy qua Wine / Vinegar.\\n- Linux thật (có systemd + Flatpak): dùng Sober (org.vinegarhq.Sober).\\n- Hoặc chạy trên Windows 10 gốc.' "$_BASE" "$_RC" "$_SNIP")"
            _show_err "Roblox Player trên Wine" "$_MSG"
            ;;
          *)
            _MSG="$(printf 'Không thể mở shortcut "%s" bằng Wine (mã thoát: %s).\\n\\nĐích: %s\\nChi tiết: %s' "$_BASE" "$_RC" "\${_RES_EXE:-start /unix}" "$_SNIP")"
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
    exec "$WINE_BIN" "$TARGET" "$@"
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx][Pp][Ll][Aa][Yy][Ee][Rr][Ii][Nn][Ss][Tt][Aa][Ll][Ll][Ee][Rr].[Ee][Xx][Ee])
    _check_roblox_cdn "WindowsPlayer" || exit 1
    exec "$WINE_BIN" "$TARGET" "$@"
    ;;
  *[Rr][Oo][Bb][Ll][Oo][Xx][Ss][Tt][Uu][Dd][Ii][Oo][Bb][Ee][Tt][Aa].[Ee][Xx][Ee])
    _ensure_studio_support "$TARGET"
    exec "$WINE_BIN" "$TARGET" "$@"
    ;;
  *)
    _ensure_studio_support "$TARGET"
    exec "$WINE_BIN" "$TARGET" "$@"
    ;;
esac
`;
}
