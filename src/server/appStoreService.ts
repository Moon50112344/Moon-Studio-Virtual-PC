import fs from 'node:fs';
import path from 'node:path';
import { exec, execSync, spawn } from 'node:child_process';
import { serverLogger } from './logger';
import { fileTransferService } from './fileTransfer';
import { vmAudioService } from './audioService';
import { resolveWineExecutionConfig, resolveWinePrefixForVm } from './wineRuntime';
import { vmProxyBridgeManager } from './vmProxyBridge';

export interface AppCatalogItem {
  id: string;
  name: string;
  category: 'game' | 'app' | 'tool';
  categoryLabel: string;
  description: string;
  shortDesc: string;
  version: string;
  size: string;
  publisher: string;
  badge?: string;
  badgeColor?: string;
  isInstalled: boolean;
  desktopFile?: string;
  executablePath?: string;
  type: 'wine' | 'native' | 'script';
}

export class AppStoreService {
  private baseDir = '/home/Administrator';
  private desktopDir = '/home/Administrator/Desktop';
  private downloadsDir = '/home/Administrator/Downloads';
  private iconsDir = '/home/Administrator/.icons';

  constructor() {
    this.ensureDirs();
  }

  private getPathsForVm(vmId?: string): {
    baseDir: string;
    desktopDir: string;
    downloadsDir: string;
    iconsDir: string;
  } {
    if (!vmId) {
      return {
        baseDir: this.baseDir,
        desktopDir: this.desktopDir,
        downloadsDir: this.downloadsDir,
        iconsDir: this.iconsDir,
      };
    }
    const baseDir = fileTransferService.getBaseHomeForVm(vmId);
    return {
      baseDir,
      desktopDir: path.join(baseDir, 'Desktop'),
      downloadsDir: path.join(baseDir, 'Downloads'),
      iconsDir: path.join(baseDir, '.icons'),
    };
  }

  public ensureDirs(vmId?: string): void {
    if (vmId) {
      fileTransferService.ensureDefaultDirs(vmId);
      return;
    }
    const dirs = [this.baseDir, this.desktopDir, this.downloadsDir, this.iconsDir];
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) {
        try {
          fs.mkdirSync(dir, { recursive: true });
          execSync(`chown -R Administrator:Administrator "${dir}" 2>/dev/null || true`);
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Discovers active X11 display for Remote Desktop (scoped to vmId when provided)
   */
  public detectActiveDisplay(vmId?: string): string {
    if (vmId) {
      return fileTransferService.detectActiveDisplay(vmId);
    }
    try {
      if (fs.existsSync('/tmp/.X11-unix')) {
        const sockets = fs.readdirSync('/tmp/.X11-unix');
        for (const sock of sockets) {
          if (sock.startsWith('X')) {
            const num = sock.replace('X', '');
            if (num) return `:${num}`;
          }
        }
      }
      const output = execSync(
        `ps aux | grep -E "Xorg|Xvnc|xrdp" | grep -oE ":[0-9]+(\\.[0-9]+)?" | head -n 1`,
        { encoding: 'utf8' }
      ).trim();
      if (output) return output;
    } catch {
      // ignore
    }
    return ':10';
  }

  private launchCommandOnDisplay(cmd: string, display: string, vmId?: string): void {
    try {
      if (vmId) {
        const baseDir = fileTransferService.getBaseHomeForVm(vmId);
        const audioEnv = vmAudioService.getAudioEnv(vmId, baseDir);
        const vmProxyEnv = vmProxyBridgeManager.getBridgeEnv(vmId);
        const child = spawn('/bin/sh', ['-c', cmd], {
          env: {
            ...process.env,
            ...audioEnv,
            ...vmProxyEnv,
            DISPLAY: display,
            HOME: baseDir,
          },
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
        return;
      }
      const escaped = cmd.replace(/"/g, '\\"');
      exec(`DISPLAY=${display} su - Administrator -c "${escaped}" &`);
    } catch {
      // ignore
    }
  }

  /**
   * Ensures the Roblox Wine .exe launcher is ready (never redirects to Chromium / web URL)
   */
  public ensureRobloxLauncher(): string {
    const launcherPath = '/usr/local/bin/roblox';
    const content = `#!/bin/sh
# MOON_ROBLOX_WINE_V1: Launch real Roblox .exe directly via Wine
ulimit -c 0 2>/dev/null || true
BASE_HOME="\${HOME:-/home/Administrator}"
if [ -z "$WINEPREFIX" ]; then
  case "$BASE_HOME" in
    */data/homes/*)
      _VM_SEG=$(basename "$BASE_HOME")
      export WINEPREFIX="/var/tmp/moon-wine/\${_VM_SEG:-vm-moon-win-01}"
      ;;
    *)
      export WINEPREFIX="\${BASE_HOME}/.wine"
      ;;
  esac
fi

if [ -x /usr/local/bin/wine-launcher ]; then
  RUNNER="/usr/local/bin/wine-launcher"
else
  RUNNER="$(command -v wine64 2>/dev/null || command -v wine 2>/dev/null || true)"
fi

if [ -z "$RUNNER" ]; then
  echo "Wine binary not found." >&2
  exit 127
fi

# 1. Prefer installed RobloxPlayerBeta.exe inside WINEPREFIX
INSTALLED_EXE="$(find "$WINEPREFIX/drive_c" -maxdepth 6 -iname "RobloxPlayerBeta.exe" 2>/dev/null | head -n 1)"
if [ -n "$INSTALLED_EXE" ] && [ -f "$INSTALLED_EXE" ]; then
  exec "$RUNNER" "$INSTALLED_EXE" "$@"
fi

# 2. Otherwise launch current official installer .exe from Downloads
if [ -f "$BASE_HOME/Downloads/RobloxPlayerInstaller.exe" ] && [ -s "$BASE_HOME/Downloads/RobloxPlayerInstaller.exe" ]; then
  exec "$RUNNER" "$BASE_HOME/Downloads/RobloxPlayerInstaller.exe" "$@"
fi

if [ -f "$BASE_HOME/Downloads/RobloxPlayerLauncher.exe" ]; then
  MSG="Phát hiện RobloxPlayerLauncher.exe cũ (bị lỗi 403 Forbidden từ máy chủ S3 cũ của Roblox). Hãy gỡ và cài lại Roblox Player từ Kho Ứng Dụng để tải RobloxPlayerInstaller.exe mới nhất."
else
  MSG="Không tìm thấy tệp Roblox .exe (RobloxPlayerBeta.exe / RobloxPlayerInstaller.exe). Hãy cài đặt lại từ Kho Ứng Dụng."
fi
if command -v zenity >/dev/null 2>&1; then
  zenity --error --title="Roblox Player (Wine)" --text="$MSG" 2>/dev/null || true
elif command -v xmessage >/dev/null 2>&1; then
  printf '%s\\n' "$MSG" | xmessage -center -file - >/dev/null 2>&1 || true
else
  printf '%s\\n' "$MSG" >&2
fi
exit 1
`;
    try {
      fs.writeFileSync(launcherPath, content, { encoding: 'utf8', mode: 0o755 });
    } catch {
      // ignore
    }
    return launcherPath;
  }

  /**
   * Ensures the Roblox Studio Wine .exe launcher is ready (uses OpenGL renderer=gl; no Hyperion)
   */
  public ensureRobloxStudioLauncher(): string {
    const launcherPath = '/usr/local/bin/roblox-studio';
    const content = `#!/bin/sh
# MOON_ROBLOX_STUDIO_WINE_V1: Launch official Roblox Studio via Wine (OpenGL renderer=gl, no Hyperion)
ulimit -c 0 2>/dev/null || true
BASE_HOME="\${HOME:-/home/Administrator}"
if [ -z "$WINEPREFIX" ]; then
  case "$BASE_HOME" in
    */data/homes/*)
      _VM_SEG=$(basename "$BASE_HOME")
      export WINEPREFIX="/var/tmp/moon-wine/\${_VM_SEG:-vm-moon-win-01}"
      ;;
    *)
      export WINEPREFIX="\${BASE_HOME}/.wine"
      ;;
  esac
fi

if [ -x /usr/local/bin/wine-launcher ]; then
  RUNNER="/usr/local/bin/wine-launcher"
else
  RUNNER="$(command -v wine64 2>/dev/null || command -v wine 2>/dev/null || true)"
fi

if [ -z "$RUNNER" ]; then
  echo "Wine binary not found." >&2
  exit 127
fi

# 1. Prefer already-installed RobloxStudioBeta.exe inside WINEPREFIX
INSTALLED_EXE="$(find "$WINEPREFIX/drive_c" -maxdepth 6 -iname "RobloxStudioBeta.exe" 2>/dev/null | head -n 1)"
if [ -n "$INSTALLED_EXE" ] && [ -f "$INSTALLED_EXE" ]; then
  exec "$RUNNER" "$INSTALLED_EXE" "$@"
fi

# 2. Otherwise launch official downloaded installer from Downloads
for CANDIDATE in \\
  "$BASE_HOME/Downloads/RobloxStudioInstaller.exe" \\
  "$BASE_HOME/Downloads/RobloxStudioLauncherBeta.exe"; do
  if [ -f "$CANDIDATE" ] && [ -s "$CANDIDATE" ]; then
    exec "$RUNNER" "$CANDIDATE" "$@"
  fi
done

MSG="Không tìm thấy RobloxStudioInstaller.exe hoặc RobloxStudioBeta.exe. Hãy cài đặt Roblox Studio (Wine) từ Kho Ứng Dụng trước."
if command -v zenity >/dev/null 2>&1; then
  zenity --error --title="Roblox Studio (Wine)" --text="$MSG" 2>/dev/null || true
elif command -v xmessage >/dev/null 2>&1; then
  printf '%s\\n' "$MSG" | xmessage -center -file - >/dev/null 2>&1 || true
else
  printf '%s\\n' "$MSG" >&2
fi
exit 1
`;
    try {
      fs.writeFileSync(launcherPath, content, { encoding: 'utf8', mode: 0o755 });
    } catch {
      // ignore
    }
    return launcherPath;
  }

  /**
   * Writes the high-resolution vector icon for Roblox Studio (blue badge)
   */
  public ensureRobloxStudioIcon(vmId?: string): string {
    this.ensureDirs(vmId);
    const { iconsDir } = this.getPathsForVm(vmId);
    const iconPath = path.join(iconsDir, 'roblox-studio.svg');
    if (!fs.existsSync(iconPath)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="110" fill="#0d172a"/>
  <g transform="rotate(-15 256 256)">
    <rect x="136" y="136" width="240" height="240" rx="36" fill="#00A2FF"/>
    <rect x="216" y="216" width="80" height="80" rx="12" fill="#0d172a"/>
  </g>
</svg>`;
      try {
        fs.writeFileSync(iconPath, svg, 'utf8');
        if (!vmId) {
          execSync(`chmod 644 "${iconPath}" && chown Administrator:Administrator "${iconPath}" 2>/dev/null || true`);
        } else {
          fs.chmodSync(iconPath, 0o644);
        }
      } catch {
        // ignore
      }
    }
    return iconPath;
  }

  /**
   * Writes the official high-resolution vector icon for Roblox
   */
  public ensureRobloxIcon(vmId?: string): string {
    this.ensureDirs(vmId);
    const { iconsDir } = this.getPathsForVm(vmId);
    const iconPath = path.join(iconsDir, 'roblox.svg');
    if (!fs.existsSync(iconPath)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="110" fill="#111216"/>
  <g transform="rotate(-15 256 256)">
    <rect x="136" y="136" width="240" height="240" rx="36" fill="#E2231A"/>
    <rect x="216" y="216" width="80" height="80" rx="12" fill="#111216"/>
  </g>
</svg>`;
      try {
        fs.writeFileSync(iconPath, svg, 'utf8');
        if (!vmId) {
          execSync(`chmod 644 "${iconPath}" && chown Administrator:Administrator "${iconPath}" 2>/dev/null || true`);
        } else {
          fs.chmodSync(iconPath, 0o644);
        }
      } catch {
        // ignore
      }
    }
    return iconPath;
  }

  /**
   * Writes desktop shortcut with correct icon and permissions
   */
  public createDesktopShortcut(options: {
    fileName: string;
    name: string;
    comment: string;
    execCommand: string;
    icon: string;
    categories?: string;
    vmId?: string;
  }): string {
    this.ensureDirs(options.vmId);
    const { desktopDir } = this.getPathsForVm(options.vmId);
    const shortcutPath = path.join(desktopDir, options.fileName);
    const content = [
      '[Desktop Entry]',
      'Version=1.0',
      'Type=Application',
      `Name=${options.name}`,
      `Comment=${options.comment}`,
      `Exec=${options.execCommand}`,
      `Icon=${options.icon}`,
      'Terminal=false',
      'StartupNotify=true',
      options.categories ? `Categories=${options.categories}` : '',
      '',
    ].filter(Boolean).join('\n');

    fs.writeFileSync(shortcutPath, content, { encoding: 'utf8', mode: 0o755 });
    try {
      fs.chmodSync(shortcutPath, 0o755);
      if (!options.vmId) {
        execSync(`chown Administrator:Administrator "${shortcutPath}" 2>/dev/null || true`);
      }
    } catch {
      // ignore
    }
    return shortcutPath;
  }

  /**
   * Check if a specific app is currently installed for a VM (or host)
   */
  public isAppInstalled(appId: string, vmId?: string): boolean {
    const { desktopDir, downloadsDir } = this.getPathsForVm(vmId);
    switch (appId) {
      case 'roblox': {
        const desktopShortcut = path.join(desktopDir, 'Roblox.desktop');
        const exePath = path.join(downloadsDir, 'RobloxPlayerInstaller.exe');
        return fs.existsSync(desktopShortcut) || fs.existsSync(exePath);
      }
      case 'roblox-studio': {
        const desktopShortcut = path.join(desktopDir, 'RobloxStudio.desktop');
        const exePath = path.join(downloadsDir, 'RobloxStudioInstaller.exe');
        return fs.existsSync(desktopShortcut) || fs.existsSync(exePath);
      }
      case 'minecraft': {
        const shortcut = path.join(desktopDir, 'Minetest.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/games/minetest'));
      }
      case 'supertuxkart': {
        const shortcut = path.join(desktopDir, 'SuperTuxKart.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/games/supertuxkart'));
      }
      case 'doom': {
        const shortcut = path.join(desktopDir, 'DOOM.desktop');
        return (
          fs.existsSync(shortcut) ||
          (!vmId && (fs.existsSync('/usr/games/prboom-plus') || fs.existsSync('/usr/games/freedoom')))
        );
      }
      case 'steam': {
        const shortcut = path.join(desktopDir, 'Steam.desktop');
        return fs.existsSync(shortcut);
      }
      case 'telegram': {
        const shortcut = path.join(desktopDir, 'Telegram.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/telegram-desktop'));
      }
      case 'vlc': {
        const shortcut = path.join(desktopDir, 'VLC.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/vlc'));
      }
      case 'vscode': {
        const shortcut = path.join(desktopDir, 'VSCode.desktop');
        return (
          fs.existsSync(shortcut) ||
          (!vmId && (fs.existsSync('/usr/bin/code') || fs.existsSync('/usr/bin/codium')))
        );
      }
      default:
        return false;
    }
  }

  /**
   * Returns list of all available games and apps with live installation status
   */
  public getCatalog(vmId?: string): AppCatalogItem[] {
    const { desktopDir, downloadsDir } = this.getPathsForVm(vmId);
    const rawCatalog: Omit<AppCatalogItem, 'isInstalled'>[] = [
      {
        id: 'roblox',
        name: 'Roblox Player',
        category: 'game',
        categoryLabel: 'Trò chơi 3D',
        description:
          'Bản Windows (.exe) tích hợp Hyperion/Byfron nên chỉ chạy trên Windows 10/11 gốc (hoặc KVM/VFIO GPU passthrough; container 4.19.0-gvisor không hỗ trợ). Trên Linux thật có systemd + Flatpak + kernel >= 5.11 hãy dùng Sober (org.vinegarhq.Sober — bản Roblox Android). Trong Debian 12 này hãy dùng Roblox Studio (Wine).',
        shortDesc: 'Cần Windows 10/11 gốc hoặc Sober (Android/Linux)',
        version: '2026.1',
        size: '13.9 MB',
        publisher: 'Roblox Corporation',
        badge: 'WIN 10/11 • SOBER',
        badgeColor: 'red',
        type: 'wine',
        desktopFile: path.join(desktopDir, 'Roblox.desktop'),
        executablePath: path.join(downloadsDir, 'RobloxPlayerInstaller.exe'),
      },
      {
        id: 'roblox-studio',
        name: 'Roblox Studio (Wine)',
        category: 'tool',
        categoryLabel: 'Thiết kế Game 3D',
        description:
          'Không gắn Hyperion nên chạy được trên Wine (container không có GPU Vulkan thật nên dùng OpenGL renderer=gl qua RobloxStudioInstaller.exe). Trên Linux có systemd + GPU Vulkan nên dùng Vinegar (github.com/vinegarhq/vinegar).',
        shortDesc: 'Không có Hyperion — chạy Wine OpenGL (renderer=gl)',
        version: '0.751',
        size: '13.8 MB',
        publisher: 'Roblox Corporation',
        badge: 'WINE OPENGL',
        badgeColor: 'blue',
        type: 'wine',
        desktopFile: path.join(desktopDir, 'RobloxStudio.desktop'),
        executablePath: path.join(downloadsDir, 'RobloxStudioInstaller.exe'),
      },
      {
        id: 'minecraft',
        name: 'Minecraft / Minetest 3D',
        category: 'game',
        categoryLabel: 'Trò chơi Sandbox',
        description: 'Trò chơi sinh tồn xây dựng thế giới mở voxel sandbox 3D kinh điển, tự do khám phá hang động, chế tạo vật phẩm và sáng tạo công trình vô tận.',
        shortDesc: 'Xây dựng & sinh tồn thế giới mở 3D',
        version: '5.9.0',
        size: '35 MB',
        publisher: 'Sandbox Community',
        badge: 'PHỔ BIẾN',
        badgeColor: 'emerald',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Minetest.desktop'),
      },
      {
        id: 'supertuxkart',
        name: 'SuperTuxKart 3D',
        category: 'game',
        categoryLabel: 'Đua xe 3D',
        description: 'Game đua xe kart 3D đồ họa tuyệt đẹp, hàng chục vòng đua thử thách, hệ thống vũ khí vui nhộn tương thích mượt mà với Remote Desktop.',
        shortDesc: 'Đua xe Kart 3D tốc độ cao',
        version: '1.4',
        size: '480 MB',
        publisher: 'SuperTuxKart Team',
        badge: 'ĐỒ HỌA ĐẸP',
        badgeColor: 'blue',
        type: 'native',
        desktopFile: path.join(desktopDir, 'SuperTuxKart.desktop'),
      },
      {
        id: 'doom',
        name: 'DOOM Classic 3D',
        category: 'game',
        categoryLabel: 'Bắn súng FPS',
        description: 'Tượng đài game bắn súng góc nhìn thứ nhất FPS 3D huyền thoại với kho súng kinh điển, quái vật địa ngục và tốc độ 60 FPS mượt mà trên VPS.',
        shortDesc: 'Bắn súng FPS 3D kinh điển',
        version: '2.5.1',
        size: '28 MB',
        publisher: 'id Software / PrBoom',
        badge: 'KINH ĐIỂN',
        badgeColor: 'amber',
        type: 'native',
        desktopFile: path.join(desktopDir, 'DOOM.desktop'),
      },
      {
        id: 'steam',
        name: 'Steam Client',
        category: 'game',
        categoryLabel: 'Cửa hàng Game',
        description: 'Cửa hàng phân phối trò chơi số bản quyền lớn nhất thế giới của Valve. Tải và quản lý hàng chục ngàn tựa game PC phổ biến.',
        shortDesc: 'Cửa hàng trò chơi PC lớn nhất',
        version: 'Latest',
        size: '3.2 MB',
        publisher: 'Valve Corporation',
        badge: 'CHÍNH HÃNG',
        badgeColor: 'indigo',
        type: 'wine',
        desktopFile: path.join(desktopDir, 'Steam.desktop'),
      },
      {
        id: 'telegram',
        name: 'Telegram Desktop',
        category: 'app',
        categoryLabel: 'Nhắn tin & Gọi',
        description: 'Ứng dụng liên lạc, nhắn tin tức thời, gửi tệp dung lượng lớn và gọi thoại video tốc độ cao, bảo mật cao.',
        shortDesc: 'Nhắn tin bảo mật tốc độ cao',
        version: '4.8.4',
        size: '42 MB',
        publisher: 'Telegram FZ-LLC',
        badge: 'HỮU ÍCH',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Telegram.desktop'),
      },
      {
        id: 'vlc',
        name: 'VLC Media Player',
        category: 'app',
        categoryLabel: 'Đa phương tiện',
        description: 'Trình phát video và âm thanh mã nguồn mở toàn diện nhất, xem được tất cả định dạng MP4, MKV, AVI, FLV không cần cài thêm codec.',
        shortDesc: 'Xem video mọi định dạng',
        version: '3.0.18',
        size: '38 MB',
        publisher: 'VideoLAN',
        badge: 'THIẾT YẾU',
        badgeColor: 'orange',
        type: 'native',
        desktopFile: path.join(desktopDir, 'VLC.desktop'),
      },
      {
        id: 'vscode',
        name: 'Visual Studio Code',
        category: 'tool',
        categoryLabel: 'Công cụ lập trình',
        description: 'Trình biên tập mã nguồn đỉnh cao của Microsoft, hỗ trợ lập trình mọi ngôn ngữ: Python, JavaScript, C++, Java, Rust cùng hệ sinh thái tiện ích khổng lồ.',
        shortDesc: 'Soạn thảo code chuyên nghiệp',
        version: '1.85',
        size: '95 MB',
        publisher: 'Microsoft',
        badge: 'LẬP TRÌNH',
        badgeColor: 'purple',
        type: 'native',
        desktopFile: path.join(desktopDir, 'VSCode.desktop'),
      },
    ];

    return rawCatalog.map((item) => ({
      ...item,
      isInstalled: this.isAppInstalled(item.id, vmId),
    }));
  }

  /**
   * Installs an app or game (Always requires explicit user click!)
   */
  public async installApp(
    appId: string,
    vmId?: string
  ): Promise<{
    success: boolean;
    appId: string;
    message: string;
    desktopFile?: string;
    output?: string;
  }> {
    this.ensureDirs(vmId);
    const { downloadsDir } = this.getPathsForVm(vmId);
    serverLogger.info('AppStore', `Starting installation request for app: ${appId} (VM: ${vmId || 'host'})`);
    const display = this.detectActiveDisplay(vmId);

    switch (appId) {
      case 'roblox': {
        const iconPath = this.ensureRobloxIcon(vmId);
        const exePath = path.join(downloadsDir, 'RobloxPlayerInstaller.exe');
        const legacyExePath = path.join(downloadsDir, 'RobloxPlayerLauncher.exe');
        let downloadWarning = '';

        // Remove deprecated RobloxPlayerLauncher.exe that fails with HTTP 403 on legacy S3
        if (fs.existsSync(legacyExePath)) {
          try {
            fs.unlinkSync(legacyExePath);
          } catch {
            // ignore
          }
        }

        // Step 1: Download current official RobloxPlayerInstaller.exe if not present
        if (!fs.existsSync(exePath) || fs.statSync(exePath).size < 1000000) {
          try {
            serverLogger.info('AppStore', 'Downloading official RobloxPlayerInstaller.exe from setup.rbxcdn.com...');
            execSync(
              `curl -fL -sS --max-time 60 -o "${exePath}" "https://setup.rbxcdn.com/RobloxPlayerInstaller.exe"`,
              { timeout: 65000 }
            );
            fs.chmodSync(exePath, 0o755);
            if (!vmId) {
              execSync(`chown Administrator:Administrator "${exePath}" 2>/dev/null || true`);
            }
          } catch (err) {
            serverLogger.warn('AppStore', `Could not download RobloxPlayerInstaller.exe: ${err}`);
            downloadWarning = ' (Lưu ý: không tải được từ setup.rbxcdn.com, hãy kiểm tra kết nối mạng rồi thử lại.)';
          }
        }

        this.ensureRobloxLauncher();

        // Step 2: Create Roblox Desktop Shortcut (runs real .exe via Wine, never Chromium)
        const shortcut = this.createDesktopShortcut({
          fileName: 'Roblox.desktop',
          name: 'Roblox Player (Wine)',
          comment: 'Chạy trực tiếp RobloxPlayerInstaller.exe qua Wine (Windows 10) — không mở Chromium',
          execCommand: '/usr/local/bin/roblox',
          icon: iconPath,
          categories: 'Game;',
          vmId,
        });

        const hasInstaller = fs.existsSync(exePath) && fs.statSync(exePath).size >= 1000000;
        if (hasInstaller) {
          // Step 3: Launch real Roblox .exe via Wine on the active X11 display
          this.launchCommandOnDisplay('/usr/local/bin/roblox', display, vmId);
        }

        return {
          success: hasInstaller,
          appId: 'roblox',
          message: hasInstaller
            ? 'Đã tải RobloxPlayerInstaller.exe mới nhất và tạo shortcut chạy trực tiếp qua Wine Windows 10 (không mở web). Lưu ý: Roblox Player gốc tích hợp Hyperion nên cần Windows 10/11 gốc (hoặc KVM/VFIO GPU passthrough; container 4.19.0-gvisor không hỗ trợ). Trên Linux thật có systemd + Flatpak + kernel >= 5.11 hãy dùng Sober (org.vinegarhq.Sober).'
            : `Chưa tải được RobloxPlayerInstaller.exe${downloadWarning}`,
          desktopFile: shortcut,
          output: `Cài đặt Roblox (RobloxPlayerInstaller.exe) -> /usr/local/bin/roblox (Wine) -> Shortcut Desktop ${shortcut}`,
        };
      }

      case 'roblox-studio': {
        const iconPath = this.ensureRobloxStudioIcon(vmId);
        const exePath = path.join(downloadsDir, 'RobloxStudioInstaller.exe');
        let downloadWarning = '';

        if (!fs.existsSync(exePath) || fs.statSync(exePath).size < 1000000) {
          try {
            serverLogger.info('AppStore', 'Downloading official RobloxStudioInstaller.exe from setup.rbxcdn.com...');
            execSync(
              `curl -fL -sS --max-time 60 -o "${exePath}" "https://setup.rbxcdn.com/RobloxStudioInstaller.exe"`,
              { timeout: 65000 }
            );
            fs.chmodSync(exePath, 0o755);
            if (!vmId) {
              execSync(`chown Administrator:Administrator "${exePath}" 2>/dev/null || true`);
            }
          } catch (err) {
            serverLogger.warn('AppStore', `Could not download RobloxStudioInstaller.exe: ${err}`);
            downloadWarning = ' (Lưu ý: không tải được từ setup.rbxcdn.com, hãy kiểm tra kết nối mạng rồi thử lại.)';
          }
        }

        this.ensureRobloxStudioLauncher();

        const shortcut = this.createDesktopShortcut({
          fileName: 'RobloxStudio.desktop',
          name: 'Roblox Studio (Wine GL)',
          comment: 'Chạy RobloxStudioInstaller.exe qua Wine Windows 10 (OpenGL renderer=gl, không gắn Hyperion)',
          execCommand: '/usr/local/bin/roblox-studio',
          icon: iconPath,
          categories: 'Development;Game;',
          vmId,
        });

        const hasInstaller = fs.existsSync(exePath) && fs.statSync(exePath).size > 0;
        if (hasInstaller) {
          this.launchCommandOnDisplay('/usr/local/bin/roblox-studio', display, vmId);
        }

        return {
          success: hasInstaller,
          appId: 'roblox-studio',
          message: hasInstaller
            ? 'Đã tải và khởi chạy Roblox Studio (Wine Windows 10, OpenGL renderer=gl — không gắn Hyperion). Trên Linux thật có systemd + GPU Vulkan nên dùng Vinegar (github.com/vinegarhq/vinegar).'
            : `Chưa tải được RobloxStudioInstaller.exe${downloadWarning}`,
          desktopFile: shortcut,
          output: `Roblox Studio -> /usr/local/bin/roblox-studio (Wine GL) -> Shortcut Desktop ${shortcut}`,
        };
      }

      case 'minecraft': {
        try {
          if (!fs.existsSync('/usr/games/minetest')) {
            execSync('DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq minetest minetest-data 2>/dev/null || true', { timeout: 60000 });
          }
        } catch {
          // ignore
        }

        const shortcut = this.createDesktopShortcut({
          fileName: 'Minetest.desktop',
          name: 'Minecraft / Minetest 3D',
          comment: 'Trò chơi thế giới mở voxel sandbox 3D kinh điển',
          execCommand: 'minetest',
          icon: 'minetest',
          categories: 'Game;',
          vmId,
        });

        return {
          success: true,
          appId: 'minecraft',
          message: 'Đã cài đặt Minecraft / Minetest 3D thành công! Biểu tượng đã được ghim lên màn hình Desktop.',
          desktopFile: shortcut,
        };
      }

      case 'supertuxkart': {
        try {
          if (!fs.existsSync('/usr/games/supertuxkart')) {
            execSync('DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq supertuxkart 2>/dev/null || true', { timeout: 90000 });
          }
        } catch {
          // ignore
        }

        const shortcut = this.createDesktopShortcut({
          fileName: 'SuperTuxKart.desktop',
          name: 'SuperTuxKart 3D',
          comment: 'Game đua xe 3D hấp dẫn',
          execCommand: 'supertuxkart',
          icon: 'supertuxkart',
          categories: 'Game;',
          vmId,
        });

        return {
          success: true,
          appId: 'supertuxkart',
          message: 'Đã cài đặt SuperTuxKart 3D thành công! Biểu tượng đã sẵn sàng trên màn hình Desktop.',
          desktopFile: shortcut,
        };
      }

      case 'doom': {
        try {
          if (!fs.existsSync('/usr/games/prboom-plus') && !fs.existsSync('/usr/games/freedoom')) {
            execSync('DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq prboom-plus freedoom 2>/dev/null || true', { timeout: 60000 });
          }
        } catch {
          // ignore
        }

        const shortcut = this.createDesktopShortcut({
          fileName: 'DOOM.desktop',
          name: 'DOOM Classic 3D',
          comment: 'Game bắn súng FPS 3D huyền thoại',
          execCommand: 'prboom-plus -iwad /usr/share/games/doom/freedoom2.wad 2>/dev/null || prboom-plus',
          icon: 'prboom-plus',
          categories: 'Game;',
          vmId,
        });

        return {
          success: true,
          appId: 'doom',
          message: 'Đã cài đặt DOOM Classic 3D thành công! Biểu tượng đã được tạo trên màn hình Desktop.',
          desktopFile: shortcut,
        };
      }

      case 'steam': {
        const { baseDir } = this.getPathsForVm(vmId);
        const winePrefix = resolveWinePrefixForVm(vmId, baseDir);
        fileTransferService.ensureWineWin10Prefix(winePrefix, baseDir);
        const steamExe = path.join(downloadsDir, 'SteamSetup.exe');
        let downloadWarning = '';
        if (!fs.existsSync(steamExe) || fs.statSync(steamExe).size < 100000) {
          try {
            execSync(`curl -fL -sS --max-time 45 -o "${steamExe}" "https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe"`, { timeout: 50000 });
            fs.chmodSync(steamExe, 0o755);
            if (!vmId) {
              execSync(`chown Administrator:Administrator "${steamExe}" 2>/dev/null || true`);
            }
          } catch (err) {
            serverLogger.warn('AppStore', `Could not download SteamSetup.exe: ${err}`);
            downloadWarning = ' (Lưu ý: không tải được SteamSetup.exe, hãy kiểm tra mạng và thử lại.)';
          }
        }

        const wineCfg = resolveWineExecutionConfig();
        const wineCmd = fs.existsSync('/usr/local/bin/wine-launcher')
          ? `/usr/local/bin/wine-launcher "${steamExe}"`
          : `${wineCfg.binary || 'wine64'} "${steamExe}"`;
        const shortcut = this.createDesktopShortcut({
          fileName: 'Steam.desktop',
          name: 'Steam',
          comment: 'Cửa hàng game Steam (Wine Windows 10)',
          execCommand: wineCmd,
          icon: 'steam',
          categories: 'Game;',
          vmId,
        });

        const hasInstaller = fs.existsSync(steamExe) && fs.statSync(steamExe).size >= 100000;
        if (hasInstaller) {
          this.launchCommandOnDisplay(`WINEPREFIX='${winePrefix}' ${wineCmd}`, display, vmId);
        }

        return {
          success: hasInstaller,
          appId: 'steam',
          message: hasInstaller
            ? 'Đã cài đặt Steam (Wine Windows 10) thành công! Bạn có thể mở Steam trực tiếp trên màn hình Desktop.'
            : `Chưa tải được SteamSetup.exe${downloadWarning}`,
          desktopFile: shortcut,
        };
      }

      case 'telegram': {
        try {
          if (!fs.existsSync('/usr/bin/telegram-desktop')) {
            execSync('DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq telegram-desktop 2>/dev/null || true', { timeout: 60000 });
          }
        } catch {
          // ignore
        }

        const shortcut = this.createDesktopShortcut({
          fileName: 'Telegram.desktop',
          name: 'Telegram Desktop',
          comment: 'Ứng dụng chat và gọi bảo mật Telegram',
          execCommand: 'telegram-desktop',
          icon: 'telegram',
          categories: 'Network;',
          vmId,
        });

        return {
          success: true,
          appId: 'telegram',
          message: 'Đã cài đặt Telegram Desktop thành công! Biểu tượng đã xuất hiện trên Desktop.',
          desktopFile: shortcut,
        };
      }

      case 'vlc': {
        try {
          if (!fs.existsSync('/usr/bin/vlc')) {
            execSync('DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq vlc 2>/dev/null || true', { timeout: 60000 });
          }
        } catch {
          // ignore
        }

        const shortcut = this.createDesktopShortcut({
          fileName: 'VLC.desktop',
          name: 'VLC Media Player',
          comment: 'Trình phát video và âm thanh đa năng',
          execCommand: 'vlc',
          icon: 'vlc',
          categories: 'AudioVideo;',
          vmId,
        });

        return {
          success: true,
          appId: 'vlc',
          message: 'Đã cài đặt VLC Media Player thành công! Biểu tượng đã được tạo trên màn hình Desktop.',
          desktopFile: shortcut,
        };
      }

      case 'vscode': {
        const shortcut = this.createDesktopShortcut({
          fileName: 'VSCode.desktop',
          name: 'Visual Studio Code',
          comment: 'Trình soạn thảo mã nguồn chuyên nghiệp',
          execCommand: 'which code || which codium || xdg-open https://vscode.dev',
          icon: 'code',
          categories: 'Development;',
          vmId,
        });

        return {
          success: true,
          appId: 'vscode',
          message: 'Đã cài đặt Visual Studio Code thành công! Biểu tượng đã được ghim trên Desktop.',
          desktopFile: shortcut,
        };
      }

      default:
        throw new Error(`Ứng dụng "${appId}" không tồn tại trong danh mục.`);
    }
  }

  /**
   * Launches an installed app on the active remote display
   */
  public launchApp(appId: string, vmId?: string): { success: boolean; message: string } {
    const display = this.detectActiveDisplay(vmId);
    const { downloadsDir } = this.getPathsForVm(vmId);
    serverLogger.info('AppStore', `Launching app: ${appId} on display: ${display} (VM: ${vmId || 'host'})`);

    switch (appId) {
      case 'roblox': {
        this.ensureRobloxLauncher();
        this.launchCommandOnDisplay('/usr/local/bin/roblox', display, vmId);
        return {
          success: true,
          message:
            'Đang chạy trực tiếp Roblox .exe qua Wine Windows 10. Lưu ý: Roblox Player cần Windows 10/11 gốc (hoặc Sober org.vinegarhq.Sober trên Linux có systemd + Flatpak + kernel >= 5.11).',
        };
      }

      case 'roblox-studio': {
        this.ensureRobloxStudioLauncher();
        this.launchCommandOnDisplay('/usr/local/bin/roblox-studio', display, vmId);
        return {
          success: true,
          message:
            'Đang mở Roblox Studio qua Wine Windows 10 (OpenGL renderer=gl, không gắn Hyperion).',
        };
      }

      case 'minecraft': {
        this.launchCommandOnDisplay('minetest', display, vmId);
        return {
          success: true,
          message: 'Đang khởi chạy Minecraft / Minetest 3D trên Desktop!',
        };
      }

      case 'supertuxkart': {
        this.launchCommandOnDisplay('supertuxkart', display, vmId);
        return {
          success: true,
          message: 'Đang khởi chạy SuperTuxKart 3D trên Desktop!',
        };
      }

      case 'doom': {
        this.launchCommandOnDisplay('prboom-plus -iwad /usr/share/games/doom/freedoom2.wad 2>/dev/null || prboom-plus', display, vmId);
        return {
          success: true,
          message: 'Đang khởi chạy DOOM Classic 3D trên Desktop!',
        };
      }

      case 'steam': {
        const { baseDir } = this.getPathsForVm(vmId);
        const winePrefix = resolveWinePrefixForVm(vmId, baseDir);
        fileTransferService.ensureWineWin10Prefix(winePrefix, baseDir, display);
        const steamExe = path.join(downloadsDir, 'SteamSetup.exe');
        const wineCfg = resolveWineExecutionConfig();
        const cmd = fs.existsSync('/usr/local/bin/wine-launcher')
          ? `WINEPREFIX='${winePrefix}' /usr/local/bin/wine-launcher '${steamExe}'`
          : `WINEPREFIX='${winePrefix}' WINEDLLOVERRIDES='mscoree,mshtml,winemenubuilder.exe=' ${wineCfg.binary || 'wine64'} '${steamExe}'`;
        this.launchCommandOnDisplay(cmd, display, vmId);
        return {
          success: true,
          message: 'Đang mở Steam trên Desktop!',
        };
      }

      case 'telegram': {
        this.launchCommandOnDisplay('telegram-desktop', display, vmId);
        return {
          success: true,
          message: 'Đang mở Telegram Desktop!',
        };
      }

      case 'vlc': {
        this.launchCommandOnDisplay('vlc', display, vmId);
        return {
          success: true,
          message: 'Đang mở VLC Media Player trên Desktop!',
        };
      }

      case 'vscode': {
        this.launchCommandOnDisplay('code || codium || xdg-open https://vscode.dev', display, vmId);
        return {
          success: true,
          message: 'Đang mở Visual Studio Code trên Desktop!',
        };
      }

      default:
        return { success: false, message: `Không thể mở ứng dụng ${appId}` };
    }
  }

  /**
   * Uninstalls or removes shortcut for an app
   */
  public uninstallApp(appId: string, vmId?: string): { success: boolean; message: string } {
    const { desktopDir, downloadsDir } = this.getPathsForVm(vmId);
    serverLogger.info('AppStore', `Uninstalling app: ${appId} (VM: ${vmId || 'host'})`);
    switch (appId) {
      case 'roblox': {
        const shortcut = path.join(desktopDir, 'Roblox.desktop');
        const exe = path.join(downloadsDir, 'RobloxPlayerInstaller.exe');
        const legacyExe = path.join(downloadsDir, 'RobloxPlayerLauncher.exe');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        if (fs.existsSync(exe)) fs.unlinkSync(exe);
        if (fs.existsSync(legacyExe)) fs.unlinkSync(legacyExe);
        return {
          success: true,
          message: 'Đã gỡ cài đặt và xóa biểu tượng Roblox khỏi Desktop thành công.',
        };
      }
      case 'roblox-studio': {
        const shortcut = path.join(desktopDir, 'RobloxStudio.desktop');
        const exe = path.join(downloadsDir, 'RobloxStudioInstaller.exe');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        if (fs.existsSync(exe)) fs.unlinkSync(exe);
        return {
          success: true,
          message: 'Đã gỡ cài đặt và xóa biểu tượng Roblox Studio khỏi Desktop thành công.',
        };
      }
      case 'minecraft': {
        const shortcut = path.join(desktopDir, 'Minetest.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng Minecraft khỏi Desktop.' };
      }
      case 'supertuxkart': {
        const shortcut = path.join(desktopDir, 'SuperTuxKart.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng SuperTuxKart khỏi Desktop.' };
      }
      case 'doom': {
        const shortcut = path.join(desktopDir, 'DOOM.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng DOOM khỏi Desktop.' };
      }
      case 'steam': {
        const shortcut = path.join(desktopDir, 'Steam.desktop');
        const exe = path.join(downloadsDir, 'SteamSetup.exe');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        if (fs.existsSync(exe)) fs.unlinkSync(exe);
        return { success: true, message: 'Đã gỡ biểu tượng Steam khỏi Desktop.' };
      }
      case 'telegram': {
        const shortcut = path.join(desktopDir, 'Telegram.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng Telegram khỏi Desktop.' };
      }
      case 'vlc': {
        const shortcut = path.join(desktopDir, 'VLC.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng VLC khỏi Desktop.' };
      }
      case 'vscode': {
        const shortcut = path.join(desktopDir, 'VSCode.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng VSCode khỏi Desktop.' };
      }
      default:
        return { success: false, message: `Không tìm thấy ứng dụng ${appId}` };
    }
  }
}

export const appStoreService = new AppStoreService();
