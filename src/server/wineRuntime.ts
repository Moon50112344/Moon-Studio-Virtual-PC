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
ulimit -c 0 2>/dev/null || true
TARGET="$1"
[ -z "$TARGET" ] && exit 1
shift

if [ -z "$MOON_VM_PROXY_URL" ] && [ -f "\${HOME}/.moon-net.env" ]; then
  . "\${HOME}/.moon-net.env"
fi

export WINEDLLOVERRIDES="\${WINEDLLOVERRIDES:-mscoree,mshtml,winemenubuilder.exe=}"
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

if [ ! -f "$WINEPREFIX/.moon-win10-v3" ]; then
  TMP_REG=$(mktemp /tmp/moon-win10-XXXXXX.reg 2>/dev/null || echo "/tmp/moon-win10-$$.reg")
  cat <<'REG' > "$TMP_REG"
Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\\Software\\Wine]
"Version"="win10"

[HKEY_CURRENT_USER\\Software\\Wine\\Direct3D]
"renderer"="gl"
"csmt"=dword:00000001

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
  touch "$WINEPREFIX/.moon-win10-v1" "$WINEPREFIX/.moon-win10-v2" "$WINEPREFIX/.moon-win10-v3" 2>/dev/null || true
fi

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
  _ERR="$(curl -fsS --max-time 6 -o /dev/null "$_URL" 2>&1)"
  _CRC=$?
  if [ "$_CRC" -ne 0 ]; then
    _VM_SEG=""
    case "$HOME" in
      */data/homes/*) _VM_SEG="$(basename "$HOME")" ;;
    esac
    _API_PORT="\${PORT:-3000}"
    if [ -n "$_VM_SEG" ]; then
      curl -fsS --max-time 28 -X POST "http://127.0.0.1:\${_API_PORT}/api/v1/vms/\${_VM_SEG}/network/ensure-roblox" >/dev/null 2>&1 || true
      if [ -f "\${HOME}/.moon-net.env" ]; then
        . "\${HOME}/.moon-net.env"
      fi
      _ERR="$(curl -fsS --max-time 7 -o /dev/null "$_URL" 2>&1)"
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
    case "$_BASE" in
      *[Rr][Oo][Bb][Ll][Oo][Xx]*[Ss][Tt][Uu][Dd][Ii][Oo]*)
        _check_roblox_cdn "WindowsStudio64" || exit 1
        ;;
      *[Rr][Oo][Bb][Ll][Oo][Xx]*[Pp][Ll][Aa][Yy][Ee][Rr]*)
        _check_roblox_cdn "WindowsPlayer" || exit 1
        ;;
    esac
    _LOG="/tmp/moon-wine-lnk.log"
    "$WINE_BIN" start /unix "$TARGET" "$@" >"$_LOG" 2>&1
    _RC=$?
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
            _MSG="$(printf 'Không thể mở shortcut "%s" bằng Wine (mã thoát: %s).\\n\\nChi tiết: %s' "$_BASE" "$_RC" "$_SNIP")"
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
  *)
    exec "$WINE_BIN" "$TARGET" "$@"
    ;;
esac
`;
}
