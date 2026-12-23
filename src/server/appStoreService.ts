import fs from 'node:fs';
import path from 'node:path';
import { exec, execSync, spawn } from 'node:child_process';
import { serverLogger } from './logger';
import { fileTransferService, validateDebDownloadUrl } from './fileTransfer';
import { vmAudioService } from './audioService';
import { resolveWineExecutionConfig, resolveWinePrefixForVm } from './wineRuntime';
import { vmProxyBridgeManager } from './vmProxyBridge';
import { ipPoolService } from './ipPoolService';
import {
  buildResilientAptInstallCommand,
  detectBrokenDpkgPackagesFromHost,
  resolveAptSourceOverrideArgs,
} from './aptHelper';

interface DebianGameSpec {
  id: string;
  packages: string[];
  binaryPaths: string[];
  desktopFileName: string;
  desktopName: string;
  comment: string;
  execCommand: string;
  icon: string;
  categories?: string;
}

const EXTRA_DEBIAN_GAMES: Record<string, DebianGameSpec> = {
  supertux: {
    id: 'supertux',
    packages: ['supertux'],
    binaryPaths: ['/usr/games/supertux2', '/usr/bin/supertux2'],
    desktopFileName: 'SuperTux.desktop',
    desktopName: 'SuperTux',
    comment: 'Game đi cảnh 2D kiểu Mario cổ điển',
    execCommand: 'supertux2',
    icon: 'supertux2',
    categories: 'Game;ArcadeGame;',
  },
  teeworlds: {
    id: 'teeworlds',
    packages: ['teeworlds'],
    binaryPaths: ['/usr/games/teeworlds', '/usr/bin/teeworlds'],
    desktopFileName: 'Teeworlds.desktop',
    desktopName: 'Teeworlds',
    comment: 'Game bắn súng 2D nhiều người chơi siêu nhẹ',
    execCommand: 'teeworlds',
    icon: 'teeworlds',
    categories: 'Game;ActionGame;',
  },
  openttd: {
    id: 'openttd',
    packages: ['openttd'],
    binaryPaths: ['/usr/games/openttd', '/usr/bin/openttd'],
    desktopFileName: 'OpenTTD.desktop',
    desktopName: 'OpenTTD',
    comment: 'Game mô phỏng xây dựng đế chế vận tải',
    execCommand: 'openttd',
    icon: 'openttd',
    categories: 'Game;Simulation;',
  },
  hedgewars: {
    id: 'hedgewars',
    packages: ['hedgewars'],
    binaryPaths: ['/usr/games/hedgewars', '/usr/bin/hedgewars'],
    desktopFileName: 'Hedgewars.desktop',
    desktopName: 'Hedgewars',
    comment: 'Game bắn súng tọa độ kiểu Worms/Gunbound',
    execCommand: 'hedgewars',
    icon: 'hedgewars',
    categories: 'Game;StrategyGame;',
  },
  wesnoth: {
    id: 'wesnoth',
    packages: ['wesnoth'],
    binaryPaths: ['/usr/games/wesnoth', '/usr/bin/wesnoth'],
    desktopFileName: 'Wesnoth.desktop',
    desktopName: 'Battle for Wesnoth',
    comment: 'Game chiến thuật theo lượt giả tưởng kinh điển',
    execCommand: 'wesnoth',
    icon: 'wesnoth-icon',
    categories: 'Game;StrategyGame;',
  },
  neverball: {
    id: 'neverball',
    packages: ['neverball'],
    binaryPaths: ['/usr/games/neverball', '/usr/bin/neverball'],
    desktopFileName: 'Neverball.desktop',
    desktopName: 'Neverball 3D',
    comment: 'Game lăn bi vượt chướng ngại vật 3D',
    execCommand: 'neverball',
    icon: 'neverball',
    categories: 'Game;ArcadeGame;',
  },
  extremetuxracer: {
    id: 'extremetuxracer',
    packages: ['extremetuxracer'],
    binaryPaths: ['/usr/games/etr', '/usr/bin/etr'],
    desktopFileName: 'ExtremeTuxRacer.desktop',
    desktopName: 'Extreme Tux Racer 3D',
    comment: 'Game đua trượt tuyết 3D tốc độ cao',
    execCommand: 'etr',
    icon: 'etr',
    categories: 'Game;ArcadeGame;',
  },
  retroarch: {
    id: 'retroarch',
    packages: ['retroarch'],
    binaryPaths: ['/usr/bin/retroarch', '/usr/games/retroarch'],
    desktopFileName: 'RetroArch.desktop',
    desktopName: 'RetroArch Emulator',
    comment: 'Trình giả lập game cổ điển đa hệ (NES/SNES/GBA/PS1)',
    execCommand: 'retroarch',
    icon: 'retroarch',
    categories: 'Game;Emulator;',
  },
  warzone2100: {
    id: 'warzone2100',
    packages: ['warzone2100'],
    binaryPaths: ['/usr/games/warzone2100', '/usr/bin/warzone2100'],
    desktopFileName: 'Warzone2100.desktop',
    desktopName: 'Warzone 2100',
    comment: 'Game chiến thuật thời gian thực 3D (RTS)',
    execCommand: 'warzone2100',
    icon: 'warzone2100',
    categories: 'Game;StrategyGame;',
  },
  'frozen-bubble': {
    id: 'frozen-bubble',
    packages: ['frozen-bubble'],
    binaryPaths: ['/usr/games/frozen-bubble', '/usr/bin/frozen-bubble'],
    desktopFileName: 'FrozenBubble.desktop',
    desktopName: 'Frozen Bubble',
    comment: 'Game bắn bong bóng giải trí kinh điển',
    execCommand: 'frozen-bubble',
    icon: 'frozen-bubble',
    categories: 'Game;ArcadeGame;',
  },
  'gnome-mines': {
    id: 'gnome-mines',
    packages: ['gnome-mines'],
    binaryPaths: ['/usr/games/gnome-mines', '/usr/bin/gnome-mines'],
    desktopFileName: 'Minesweeper.desktop',
    desktopName: 'Minesweeper',
    comment: 'Game dò mìn kinh điển nhẹ mượt',
    execCommand: 'gnome-mines',
    icon: 'org.gnome.Mines',
    categories: 'Game;LogicGame;',
  },
  'chromium-bsu': {
    id: 'chromium-bsu',
    packages: ['chromium-bsu'],
    binaryPaths: ['/usr/games/chromium-bsu', '/usr/bin/chromium-bsu'],
    desktopFileName: 'ChromiumBSU.desktop',
    desktopName: 'Chromium B.S.U.',
    comment: 'Game bắn máy bay arcade tốc độ cao',
    execCommand: 'chromium-bsu',
    icon: 'chromium-bsu',
    categories: 'Game;ActionGame;',
  },
  freeciv: {
    id: 'freeciv',
    packages: ['freeciv'],
    binaryPaths: ['/usr/games/freeciv-gtk3', '/usr/games/freeciv-gtk3.22', '/usr/bin/freeciv-gtk3'],
    desktopFileName: 'Freeciv.desktop',
    desktopName: 'Freeciv',
    comment: 'Game chiến thuật xây dựng đế chế kiểu Civilization',
    execCommand: 'freeciv-gtk3',
    icon: 'freeciv-client',
    categories: 'Game;StrategyGame;',
  },
  'endless-sky': {
    id: 'endless-sky',
    packages: ['endless-sky'],
    binaryPaths: ['/usr/games/endless-sky', '/usr/bin/endless-sky'],
    desktopFileName: 'EndlessSky.desktop',
    desktopName: 'Endless Sky',
    comment: 'Game khám phá, giao thương và bắn tàu vũ trụ 2D',
    execCommand: 'endless-sky',
    icon: 'endless-sky',
    categories: 'Game;ActionGame;',
  },
  openarena: {
    id: 'openarena',
    packages: ['openarena'],
    binaryPaths: ['/usr/games/openarena', '/usr/bin/openarena'],
    desktopFileName: 'OpenArena.desktop',
    desktopName: 'OpenArena FPS',
    comment: 'Game bắn súng góc nhìn thứ nhất đấu trường (Quake III)',
    execCommand: 'openarena',
    icon: 'openarena',
    categories: 'Game;ActionGame;',
  },
  'flare-game': {
    id: 'flare-game',
    packages: ['flare-game'],
    binaryPaths: ['/usr/games/flare', '/usr/bin/flare'],
    desktopFileName: 'FlareRPG.desktop',
    desktopName: 'Flare Action RPG',
    comment: 'Game nhập vai hành động kiểu Diablo',
    execCommand: 'flare',
    icon: 'flare',
    categories: 'Game;RolePlaying;',
  },
  xmoto: {
    id: 'xmoto',
    packages: ['xmoto'],
    binaryPaths: ['/usr/games/xmoto', '/usr/bin/xmoto'],
    desktopFileName: 'XMoto.desktop',
    desktopName: 'X-Moto',
    comment: 'Game đua xe mô tô vượt địa hình 2D',
    execCommand: 'xmoto',
    icon: 'xmoto',
    categories: 'Game;SportsGame;',
  },
  torcs: {
    id: 'torcs',
    packages: ['torcs'],
    binaryPaths: ['/usr/games/torcs', '/usr/bin/torcs'],
    desktopFileName: 'TORCS.desktop',
    desktopName: 'TORCS 3D Racing',
    comment: 'Game đua xe ô tô mô phỏng 3D',
    execCommand: 'torcs',
    icon: 'torcs',
    categories: 'Game;SportsGame;',
  },
  armagetronad: {
    id: 'armagetronad',
    packages: ['armagetronad'],
    binaryPaths: ['/usr/games/armagetronad', '/usr/bin/armagetronad'],
    desktopFileName: 'ArmagetronAd.desktop',
    desktopName: 'Armagetron Advanced',
    comment: 'Game đua mô tô ánh sáng 3D phong cách Tron',
    execCommand: 'armagetronad',
    icon: 'armagetronad',
    categories: 'Game;ActionGame;',
  },
  megaglest: {
    id: 'megaglest',
    packages: ['megaglest'],
    binaryPaths: ['/usr/games/megaglest', '/usr/bin/megaglest'],
    desktopFileName: 'MegaGlest.desktop',
    desktopName: 'MegaGlest RTS 3D',
    comment: 'Game chiến thuật thời gian thực 3D nhiều phe phái',
    execCommand: 'megaglest',
    icon: 'megaglest',
    categories: 'Game;StrategyGame;',
  },
  bzflag: {
    id: 'bzflag',
    packages: ['bzflag'],
    binaryPaths: ['/usr/games/bzflag', '/usr/bin/bzflag'],
    desktopFileName: 'BZFlag.desktop',
    desktopName: 'BZFlag Tank 3D',
    comment: 'Game bắn xe tăng 3D nhiều người chơi',
    execCommand: 'bzflag',
    icon: 'bzflag',
    categories: 'Game;ActionGame;',
  },
  scorched3d: {
    id: 'scorched3d',
    packages: ['scorched3d'],
    binaryPaths: ['/usr/games/scorched3d', '/usr/bin/scorched3d'],
    desktopFileName: 'Scorched3D.desktop',
    desktopName: 'Scorched 3D',
    comment: 'Game pháo binh 3D bắn theo lượt trên địa hình phá hủy',
    execCommand: 'scorched3d',
    icon: 'scorched3d',
    categories: 'Game;StrategyGame;',
  },
  pingus: {
    id: 'pingus',
    packages: ['pingus'],
    binaryPaths: ['/usr/games/pingus', '/usr/bin/pingus'],
    desktopFileName: 'Pingus.desktop',
    desktopName: 'Pingus',
    comment: 'Game giải đố dẫn đường chim cánh cụt kiểu Lemmings',
    execCommand: 'pingus',
    icon: 'pingus',
    categories: 'Game;LogicGame;',
  },
  'crawl-tiles': {
    id: 'crawl-tiles',
    packages: ['crawl-tiles'],
    binaryPaths: ['/usr/games/crawl-tiles', '/usr/bin/crawl-tiles'],
    desktopFileName: 'CrawlTiles.desktop',
    desktopName: 'Dungeon Crawl Stone Soup',
    comment: 'Game roguelike khám phá hầm ngục kinh điển có đồ họa tiles',
    execCommand: 'crawl-tiles',
    icon: 'crawl',
    categories: 'Game;RolePlaying;',
  },
  quadrapassel: {
    id: 'quadrapassel',
    packages: ['quadrapassel'],
    binaryPaths: ['/usr/games/quadrapassel', '/usr/bin/quadrapassel'],
    desktopFileName: 'Quadrapassel.desktop',
    desktopName: 'Quadrapassel (Tetris)',
    comment: 'Game xếp gạch Tetris kinh điển nhẹ mượt trên RDP',
    execCommand: 'quadrapassel',
    icon: 'org.gnome.Quadrapassel',
    categories: 'Game;BlocksGame;',
  },
  'gnome-mahjongg': {
    id: 'gnome-mahjongg',
    packages: ['gnome-mahjongg'],
    binaryPaths: ['/usr/games/gnome-mahjongg', '/usr/bin/gnome-mahjongg'],
    desktopFileName: 'Mahjongg.desktop',
    desktopName: 'GNOME Mahjongg',
    comment: 'Game xếp hình Mạt chược cổ điển nhẹ mượt',
    execCommand: 'gnome-mahjongg',
    icon: 'org.gnome.Mahjongg',
    categories: 'Game;BoardGame;',
  },
  '2048-qt': {
    id: '2048-qt',
    packages: ['2048-qt'],
    binaryPaths: ['/usr/games/2048-qt', '/usr/bin/2048-qt'],
    desktopFileName: '2048Qt.desktop',
    desktopName: '2048 Puzzle',
    comment: 'Game ghép số 2048 siêu nhẹ mở tức thì',
    execCommand: '2048-qt',
    icon: '2048-qt',
    categories: 'Game;LogicGame;',
  },
  aisleriot: {
    id: 'aisleriot',
    packages: ['aisleriot'],
    binaryPaths: ['/usr/games/sol', '/usr/bin/sol'],
    desktopFileName: 'AisleRiot.desktop',
    desktopName: 'AisleRiot Solitaire',
    comment: 'Bộ hơn 80 kiểu đánh bài Solitaire/Klondike/Spider',
    execCommand: 'sol',
    icon: 'aisleriot',
    categories: 'Game;CardGame;',
  },
};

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
    this.repairExistingDesktopShortcuts();
  }

  public resolveExecutablePath(candidates: string[]): string | null {
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (candidate.startsWith('/')) {
        if (fs.existsSync(candidate)) return candidate;
      } else {
        for (const dir of ['/usr/games', '/usr/local/bin', '/usr/bin', '/bin']) {
          const full = path.join(dir, candidate);
          if (fs.existsSync(full)) return full;
        }
      }
    }
    return null;
  }

  public repairExistingDesktopShortcuts(): void {
    try {
      const desktopDirs = [this.desktopDir];
      const homesRoot = path.resolve(process.cwd(), 'data', 'homes');
      if (fs.existsSync(homesRoot)) {
        for (const entry of fs.readdirSync(homesRoot)) {
          const d = path.join(homesRoot, entry, 'Desktop');
          if (fs.existsSync(d)) desktopDirs.push(d);
        }
      }
      const allSpecs = Object.values(EXTRA_DEBIAN_GAMES);
      for (const dir of desktopDirs) {
        for (const spec of allSpecs) {
          const fp = path.join(dir, spec.desktopFileName);
          if (!fs.existsSync(fp)) continue;
          const absBin = this.resolveExecutablePath([...spec.binaryPaths, spec.execCommand]);
          if (!absBin) continue;
          const raw = fs.readFileSync(fp, 'utf8');
          const next = raw.replace(/^Exec=.+$/m, `Exec=${absBin}`);
          if (next !== raw) {
            fs.writeFileSync(fp, next, { encoding: 'utf8', mode: 0o755 });
          }
        }
      }
    } catch {
      // ignore non-fatal repair errors
    }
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

  private buildLaunchEnv(display: string, baseDir: string, vmId?: string): NodeJS.ProcessEnv {
    const audioEnv = vmId ? vmAudioService.getAudioEnv(vmId, baseDir) : {};
    const vmProxyEnv = vmId ? vmProxyBridgeManager.getBridgeEnv(vmId) : {};
    const rawPath = process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
    const pathParts = rawPath.split(':').filter(Boolean);
    for (const reqDir of ['/usr/games', '/usr/local/bin', '/usr/bin', '/bin']) {
      if (!pathParts.includes(reqDir)) pathParts.push(reqDir);
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...audioEnv,
      ...vmProxyEnv,
      PATH: pathParts.join(':'),
      DISPLAY: display,
      HOME: baseDir,
      LIBGL_ALWAYS_SOFTWARE: process.env.LIBGL_ALWAYS_SOFTWARE || '1',
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/tmp/runtime-${vmId || 'moon'}`,
    };
    const xauthPath = path.join(baseDir, '.Xauthority');
    if (fs.existsSync(xauthPath)) {
      env.XAUTHORITY = xauthPath;
    }
    return env;
  }

  private async launchCommandOnDisplay(
    cmd: string,
    display: string,
    vmId?: string
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const baseDir = vmId ? fileTransferService.getBaseHomeForVm(vmId) : this.baseDir;
      const env = this.buildLaunchEnv(display, baseDir, vmId);
      try {
        if (env.XDG_RUNTIME_DIR && !fs.existsSync(env.XDG_RUNTIME_DIR)) {
          fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 });
        }
      } catch {
        // ignore
      }

      if (vmId) {
        return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
          let stderr = '';
          let settled = false;
          const finish = (res: { ok: boolean; error?: string }) => {
            if (settled) return;
            settled = true;
            resolve(res);
          };
          const child = spawn('/bin/sh', ['-c', cmd], {
            env,
            detached: true,
            stdio: ['ignore', 'ignore', 'pipe'],
          });
          child.stderr?.on('data', (chunk: Buffer) => {
            stderr = `${stderr}${chunk.toString('utf8')}`.slice(-400);
          });
          child.once('error', (err) => {
            finish({ ok: false, error: err.message });
          });
          child.once('exit', (code) => {
            if (code !== null && code !== 0) {
              finish({ ok: false, error: stderr.trim() || `Tiến trình thoát ngay với mã lỗi ${code}` });
            } else {
              finish({ ok: true });
            }
          });
          const timer = setTimeout(() => {
            try {
              child.stderr?.destroy();
              child.unref();
            } catch {
              // ignore
            }
            finish({ ok: true });
          }, 300);
          timer.unref?.();
        });
      }

      const escaped = cmd.replace(/"/g, '\\"');
      exec(`PATH="${env.PATH}" DISPLAY=${display} LIBGL_ALWAYS_SOFTWARE=1 su - Administrator -c "${escaped}" &`);
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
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
   * Ensures the Sober (org.vinegarhq.Sober — Roblox Android for Linux) Flatpak launcher script exists
   */
  public ensureSoberLauncher(): string {
    const launcherPath = '/usr/local/bin/sober-roblox';
    const content = `#!/bin/sh
# MOON_SOBER_V2: Launch official org.vinegarhq.Sober via Flatpak with VM proxy support and zero curl/flatpak timeout
if [ -z "$MOON_VM_PROXY_URL" ] && [ -f "\${HOME}/.moon-net.env" ]; then
  . "\${HOME}/.moon-net.env"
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

KERNEL="$(uname -r 2>/dev/null || echo unknown)"
case "$KERNEL" in
  *gvisor*|*GVISOR*)
    _show_err "Sober (Roblox Android)" "Không thể chạy Sober (org.vinegarhq.Sober) trên nhân $KERNEL.\\n\\nSober bắt buộc Linux kernel >= 5.11 thật + Flatpak (bubblewrap) + GPU Vulkan/OpenGL ES 3.0 (/dev/dri). Máy chủ/container gVisor này không có kernel >= 5.11 và không có GPU (/dev/dri).\\n\\nTrên VPS KVM/máy Linux thật (kernel >= 5.11 + GPU), nút Sober sẽ tự cài và chạy trực tiếp."
    exit 1
    ;;
esac

if ! command -v flatpak >/dev/null 2>&1; then
  _show_err "Sober (Roblox Android)" "Chưa cài đặt Flatpak trong container này (cần build lại Dockerfile mới)."
  exit 1
fi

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
    _show_err "Sober (Roblox Android)" "Không thể cài org.vinegarhq.Sober từ Flathub trên môi trường này (kernel: $KERNEL). Kiểm tra quyền user namespaces / /dev/dri / kết nối mạng."
    exit 1
  fi
fi
exec flatpak run org.vinegarhq.Sober "$@"
`;
    try {
      fs.writeFileSync(launcherPath, content, { encoding: 'utf8', mode: 0o755 });
    } catch {
      // ignore
    }
    return launcherPath;
  }

  private downloadFileNoTimeout(url: string, destPath: string, vmId?: string): Promise<void> {
    const vmProxyEnv = vmId ? vmProxyBridgeManager.getBridgeEnv(vmId) : {};
    return new Promise((resolve, reject) => {
      const child = spawn(
        'curl',
        [
          '-fL',
          '-sS',
          '-C',
          '-',
          '--connect-timeout',
          '30',
          '--max-time',
          '0',
          '--retry',
          '3',
          '--retry-delay',
          '3',
          '-o',
          destPath,
          url,
        ],
        {
          env: {
            ...process.env,
            ...vmProxyEnv,
          },
          stdio: ['ignore', 'ignore', 'pipe'],
        }
      );
      let errBuf = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        if (errBuf.length < 400) errBuf += chunk.toString('utf8');
      });
      child.once('error', reject);
      child.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errBuf.trim() || `curl exited with code ${code}`));
      });
    });
  }

  private ensureOfficialPngIcon(options: {
    name: string;
    exeFallbackName: string;
    vmId?: string;
  }): string {
    this.ensureDirs(options.vmId);
    const { iconsDir, downloadsDir } = this.getPathsForVm(options.vmId);
    const legacySvg = path.join(iconsDir, `${options.name}.svg`);
    if (fs.existsSync(legacySvg)) {
      try {
        fs.unlinkSync(legacySvg);
      } catch {
        // ignore
      }
    }
    const iconPath = path.join(iconsDir, `${options.name}.png`);
    const bundledPng = path.resolve(process.cwd(), 'public/assets/icons', `${options.name}.png`);
    const sysPng = `/usr/share/icons/hicolor/256x256/apps/${options.name}.png`;
    try {
      if (fs.existsSync(bundledPng)) {
        fs.copyFileSync(bundledPng, iconPath);
      } else if (fs.existsSync(sysPng)) {
        fs.copyFileSync(sysPng, iconPath);
      } else {
        const exePath = path.join(downloadsDir, options.exeFallbackName);
        if (fs.existsSync(exePath)) {
          const tmpDir = `/tmp/moon-ico-${options.name}-${Date.now()}`;
          fs.mkdirSync(tmpDir, { recursive: true });
          execSync(`wrestool -x -t 14 "${exePath}" -o "${tmpDir}/" && for f in "${tmpDir}"/*.ico; do icotool -x "$f" -o "${tmpDir}/"; done`, { timeout: 10000, stdio: 'ignore' });
          const pngs = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.png'));
          const best = pngs.find((f) => f.includes('256x256')) || pngs.find((f) => f.includes('48x48')) || pngs[0];
          if (best) {
            fs.copyFileSync(path.join(tmpDir, best), iconPath);
          }
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
      if (fs.existsSync(iconPath)) {
        if (!options.vmId) {
          execSync(`chmod 644 "${iconPath}" && chown Administrator:Administrator "${iconPath}" 2>/dev/null || true`);
        } else {
          fs.chmodSync(iconPath, 0o644);
        }
      }
    } catch {
      // ignore
    }
    return iconPath;
  }

  /**
   * Copies the official Roblox Studio PNG icon extracted from RobloxStudioInstaller.exe
   */
  public ensureRobloxStudioIcon(vmId?: string): string {
    return this.ensureOfficialPngIcon({
      name: 'roblox-studio',
      exeFallbackName: 'RobloxStudioInstaller.exe',
      vmId,
    });
  }

  /**
   * Copies the official Roblox PNG icon extracted from RobloxPlayerInstaller.exe
   */
  public ensureRobloxIcon(vmId?: string): string {
    return this.ensureOfficialPngIcon({
      name: 'roblox',
      exeFallbackName: 'RobloxPlayerInstaller.exe',
      vmId,
    });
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
      case 'sober': {
        const shortcut = path.join(desktopDir, 'Sober.desktop');
        return fs.existsSync(shortcut);
      }
      case 'gimp': {
        const shortcut = path.join(desktopDir, 'GIMP.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/gimp'));
      }
      case 'libreoffice': {
        const shortcut = path.join(desktopDir, 'LibreOffice.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/libreoffice'));
      }
      case 'inkscape': {
        const shortcut = path.join(desktopDir, 'Inkscape.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/inkscape'));
      }
      case 'audacity': {
        const shortcut = path.join(desktopDir, 'Audacity.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/audacity'));
      }
      case 'qbittorrent': {
        const shortcut = path.join(desktopDir, 'qBittorrent.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/qbittorrent'));
      }
      case 'filezilla': {
        const shortcut = path.join(desktopDir, 'FileZilla.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/filezilla'));
      }
      case 'evince': {
        const shortcut = path.join(desktopDir, 'Evince.desktop');
        return fs.existsSync(shortcut) || (!vmId && fs.existsSync('/usr/bin/evince'));
      }
      default: {
        const extra = EXTRA_DEBIAN_GAMES[appId];
        if (extra) {
          const shortcut = path.join(desktopDir, extra.desktopFileName);
          return fs.existsSync(shortcut) || (!vmId && extra.binaryPaths.some((p) => fs.existsSync(p)));
        }
        return false;
      }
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
      {
        id: 'sober',
        name: 'Sober (Roblox Android)',
        category: 'game',
        categoryLabel: 'Trò chơi 3D (Flatpak)',
        description:
          'Chạy Roblox bản Android chính thức qua Flatpak (org.vinegarhq.Sober) trên Linux x86-64. Yêu cầu kernel >= 5.11 thật + Flatpak (bubblewrap) + GPU Vulkan/GLES3 (/dev/dri). Hoạt động sẵn trên VPS/Linux thật tương thích.',
        shortDesc: 'Roblox qua Flatpak (org.vinegarhq.Sober)',
        version: 'Flathub',
        size: '45 MB',
        publisher: 'VinegarHQ',
        badge: 'FLATPAK',
        badgeColor: 'emerald',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Sober.desktop'),
      },
      {
        id: 'gimp',
        name: 'GIMP Image Editor',
        category: 'app',
        categoryLabel: 'Đồ họa & Ảnh',
        description: 'Trình chỉnh sửa ảnh raster chuyên nghiệp mã nguồn mở tương tự Photoshop, hỗ trợ layer, mask, bộ lọc và xuất nhiều định dạng.',
        shortDesc: 'Chỉnh sửa ảnh chuyên nghiệp',
        version: '2.10',
        size: '160 MB',
        publisher: 'GNU Project',
        badge: 'ĐỒ HỌA',
        badgeColor: 'amber',
        type: 'native',
        desktopFile: path.join(desktopDir, 'GIMP.desktop'),
      },
      {
        id: 'libreoffice',
        name: 'LibreOffice Suite',
        category: 'app',
        categoryLabel: 'Văn phòng',
        description: 'Bộ ứng dụng văn phòng đầy đủ gồm Writer (Word), Calc (Excel), Impress (PowerPoint), tương thích tốt định dạng Microsoft Office.',
        shortDesc: 'Word, Excel, PowerPoint miễn phí',
        version: '7.4',
        size: '420 MB',
        publisher: 'The Document Foundation',
        badge: 'VĂN PHÒNG',
        badgeColor: 'blue',
        type: 'native',
        desktopFile: path.join(desktopDir, 'LibreOffice.desktop'),
      },
      {
        id: 'inkscape',
        name: 'Inkscape Vector',
        category: 'app',
        categoryLabel: 'Đồ họa Vector',
        description: 'Phần mềm thiết kế đồ họa vector SVG chuyên nghiệp tương đương Illustrator, phù hợp vẽ logo, icon, sơ đồ kỹ thuật.',
        shortDesc: 'Thiết kế vector SVG chuyên nghiệp',
        version: '1.2',
        size: '140 MB',
        publisher: 'Inkscape Project',
        badge: 'VECTOR',
        badgeColor: 'purple',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Inkscape.desktop'),
      },
      {
        id: 'audacity',
        name: 'Audacity Audio',
        category: 'app',
        categoryLabel: 'Âm thanh',
        description: 'Trình thu âm và chỉnh sửa âm thanh đa rãnh mã nguồn mở phổ biến nhất trên Linux & Windows.',
        shortDesc: 'Thu âm & biên tập âm thanh',
        version: '3.2',
        size: '52 MB',
        publisher: 'Muse Group',
        badge: 'ÂM THANH',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Audacity.desktop'),
      },
      {
        id: 'qbittorrent',
        name: 'qBittorrent',
        category: 'tool',
        categoryLabel: 'Tải xuống',
        description: 'Trình tải tệp BitTorrent nhẹ, không quảng cáo, hỗ trợ magnet link và điều khiển băng thông chi tiết.',
        shortDesc: 'Trình tải torrent không quảng cáo',
        version: '4.5',
        size: '22 MB',
        publisher: 'qBittorrent Team',
        badge: 'TIỆN ÍCH',
        badgeColor: 'indigo',
        type: 'native',
        desktopFile: path.join(desktopDir, 'qBittorrent.desktop'),
      },
      {
        id: 'filezilla',
        name: 'FileZilla FTP',
        category: 'tool',
        categoryLabel: 'Mạng & Tệp tin',
        description: 'Công cụ truyền tệp FTP/FTPS/SFTP nhanh chóng và ổn định giữa máy chủ và máy khách.',
        shortDesc: 'Quản lý truyền tệp FTP/SFTP',
        version: '3.63',
        size: '18 MB',
        publisher: 'FileZilla Project',
        badge: 'MẠNG',
        badgeColor: 'orange',
        type: 'native',
        desktopFile: path.join(desktopDir, 'FileZilla.desktop'),
      },
      {
        id: 'evince',
        name: 'Evince PDF Viewer',
        category: 'app',
        categoryLabel: 'Tài liệu',
        description: 'Trình đọc tài liệu PDF, PostScript, DjVu, TIFF nhẹ và nhanh trên môi trường XFCE Linux.',
        shortDesc: 'Đọc PDF nhẹ & mượt',
        version: '43.1',
        size: '12 MB',
        publisher: 'GNOME Project',
        badge: 'TÀI LIỆU',
        badgeColor: 'emerald',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Evince.desktop'),
      },
      {
        id: 'supertux',
        name: 'SuperTux',
        category: 'game',
        categoryLabel: 'Đi cảnh 2D',
        description: 'Game đi cảnh phiêu lưu kiểu Mario cực vui và nhẹ, chạy mượt trên Linux/RDP không cần Wine hay card rời.',
        shortDesc: 'Đi cảnh 2D kiểu Mario',
        version: '0.6.3',
        size: '145 MB',
        publisher: 'SuperTux Team',
        badge: 'MƯỢT RDP',
        badgeColor: 'emerald',
        type: 'native',
        desktopFile: path.join(desktopDir, 'SuperTux.desktop'),
      },
      {
        id: 'teeworlds',
        name: 'Teeworlds',
        category: 'game',
        categoryLabel: 'Bắn súng 2D Online',
        description: 'Game bắn súng 2D hành động nhịp độ nhanh hỗ trợ chơi nhiều người (PvP/CTF), cực nhẹ và phản hồi mượt.',
        shortDesc: 'Bắn súng 2D nhiều người chơi',
        version: '0.7.5',
        size: '12 MB',
        publisher: 'Teeworlds Team',
        badge: 'SIÊU NHẸ',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Teeworlds.desktop'),
      },
      {
        id: 'hedgewars',
        name: 'Hedgewars',
        category: 'game',
        categoryLabel: 'Bắn súng tọa độ',
        description: 'Game bắn súng tọa độ theo lượt kiểu Worms / Gunbound với hàng chục vũ khí hài hước và bản đồ phá hủy được.',
        shortDesc: 'Chiến thuật kiểu Worms / Gunbound',
        version: '1.0.2',
        size: '150 MB',
        publisher: 'Hedgewars Team',
        badge: 'VUI NHỘN',
        badgeColor: 'amber',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Hedgewars.desktop'),
      },
      {
        id: 'openttd',
        name: 'OpenTTD',
        category: 'game',
        categoryLabel: 'Mô phỏng & Xây dựng',
        description: 'Bản mã nguồn mở của huyền thoại Transport Tycoon Deluxe — xây dựng mạng lưới đường sắt, xe tải, tàu thủy và máy bay.',
        shortDesc: 'Xây dựng đế chế vận tải',
        version: '13.0',
        size: '45 MB',
        publisher: 'OpenTTD Team',
        badge: 'KINH ĐIỂN',
        badgeColor: 'blue',
        type: 'native',
        desktopFile: path.join(desktopDir, 'OpenTTD.desktop'),
      },
      {
        id: 'wesnoth',
        name: 'Battle for Wesnoth',
        category: 'game',
        categoryLabel: 'Chiến thuật theo lượt',
        description: 'Game chiến thuật lục giác giả tưởng nổi tiếng với nhiều chiến dịch dài hơi, chơi mượt cả khi RDP mạng chậm.',
        shortDesc: 'Chiến thuật giả tưởng theo lượt',
        version: '1.16.9',
        size: '420 MB',
        publisher: 'Wesnoth Project',
        badge: 'CHIẾN THUẬT',
        badgeColor: 'purple',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Wesnoth.desktop'),
      },
      {
        id: 'warzone2100',
        name: 'Warzone 2100',
        category: 'game',
        categoryLabel: 'Chiến thuật RTS 3D',
        description: 'Game chiến thuật thời gian thực 3D (RTS) với cây công nghệ rộng lớn, tự thiết kế đơn vị xe tăng và pháo binh.',
        shortDesc: 'Chiến thuật RTS 3D hậu tận thế',
        version: '4.3.3',
        size: '350 MB',
        publisher: 'Warzone 2100 Project',
        badge: 'RTS 3D',
        badgeColor: 'orange',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Warzone2100.desktop'),
      },
      {
        id: 'retroarch',
        name: 'RetroArch Emulator',
        category: 'game',
        categoryLabel: 'Giả lập Retro',
        description: 'Trình giả lập tất-cả-trong-một chạy game NES, SNES, Game Boy Advance, Sega Genesis, PlayStation 1...',
        shortDesc: 'Giả lập NES / SNES / GBA / PS1',
        version: '1.14.0',
        size: '65 MB',
        publisher: 'Libretro',
        badge: 'GIẢ LẬP',
        badgeColor: 'indigo',
        type: 'native',
        desktopFile: path.join(desktopDir, 'RetroArch.desktop'),
      },
      {
        id: 'neverball',
        name: 'Neverball 3D',
        category: 'game',
        categoryLabel: 'Arcade 3D',
        description: 'Game điều khiển quả bóng lăn qua mê cung 3D thu thập đồng xu trong thời gian giới hạn, kèm cả Neverputt mini-golf.',
        shortDesc: 'Lăn bi 3D vượt mê cung',
        version: '1.6.0',
        size: '72 MB',
        publisher: 'Neverball Team',
        badge: '3D NHẸ',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Neverball.desktop'),
      },
      {
        id: 'extremetuxracer',
        name: 'Extreme Tux Racer 3D',
        category: 'game',
        categoryLabel: 'Đua xe / Trượt tuyết 3D',
        description: 'Đua trượt tuyết xuống dốc 3D vui nhộn ăn cá hồi trên núi băng, chạy mượt trên Linux XFCE.',
        shortDesc: 'Đua trượt tuyết 3D ăn cá',
        version: '0.8.2',
        size: '55 MB',
        publisher: 'ETR Team',
        badge: 'ĐUA 3D',
        badgeColor: 'blue',
        type: 'native',
        desktopFile: path.join(desktopDir, 'ExtremeTuxRacer.desktop'),
      },
      {
        id: 'chromium-bsu',
        name: 'Chromium B.S.U.',
        category: 'game',
        categoryLabel: 'Bắn máy bay Arcade',
        description: 'Game bắn máy bay không gian cuộn dọc nhịp độ nhanh với hiệu ứng cháy nổ bắt mắt và dung lượng cực nhẹ.',
        shortDesc: 'Bắn máy bay arcade tốc độ cao',
        version: '0.9.16',
        size: '4 MB',
        publisher: 'Chromium B.S.U.',
        badge: 'SIÊU NHẸ',
        badgeColor: 'red',
        type: 'native',
        desktopFile: path.join(desktopDir, 'ChromiumBSU.desktop'),
      },
      {
        id: 'frozen-bubble',
        name: 'Frozen Bubble',
        category: 'game',
        categoryLabel: 'Giải đố Arcade',
        description: 'Game bắn bóng màu kinh điển siêu nhẹ, phù hợp giải trí nhanh ngay trên Remote Desktop.',
        shortDesc: 'Bắn bong bóng màu giải trí',
        version: '2.212',
        size: '28 MB',
        publisher: 'Frozen Bubble Team',
        badge: 'NHẸ',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'FrozenBubble.desktop'),
      },
      {
        id: 'gnome-mines',
        name: 'Minesweeper',
        category: 'game',
        categoryLabel: 'Trí tuệ / Dò mìn',
        description: 'Game dò mìn cổ điển siêu nhẹ, mở tức thì và chạy hoàn hảo trên mọi màn hình RDP.',
        shortDesc: 'Dò mìn kinh điển mở tức thì',
        version: '40.1',
        size: '2 MB',
        publisher: 'GNOME Project',
        badge: 'SIÊU NHẸ',
        badgeColor: 'emerald',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Minesweeper.desktop'),
      },
      {
        id: 'freeciv',
        name: 'Freeciv',
        category: 'game',
        categoryLabel: 'Chiến thuật đế chế',
        description: 'Game chiến thuật xây dựng đế chế theo lượt lấy cảm hứng từ Sid Meier Civilization, cực mượt trên RDP.',
        shortDesc: 'Xây dựng đế chế kiểu Civilization',
        version: '3.0.6',
        size: '65 MB',
        publisher: 'Freeciv Project',
        badge: 'CHIẾN THUẬT',
        badgeColor: 'purple',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Freeciv.desktop'),
      },
      {
        id: 'endless-sky',
        name: 'Endless Sky',
        category: 'game',
        categoryLabel: 'Phiêu lưu vũ trụ 2D',
        description: 'Khám phá hàng trăm hệ sao, giao thương, nâng cấp tàu chiến và chiến đấu không gian 2D cực cuốn.',
        shortDesc: 'Khám phá & bắn tàu vũ trụ',
        version: '0.9.8',
        size: '125 MB',
        publisher: 'Endless Sky Team',
        badge: 'VŨ TRỤ',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'EndlessSky.desktop'),
      },
      {
        id: 'openarena',
        name: 'OpenArena FPS',
        category: 'game',
        categoryLabel: 'Bắn súng FPS 3D',
        description: 'Game bắn súng góc nhìn thứ nhất đấu trường tốc độ cao dựa trên nền tảng Quake III Arena mã nguồn mở.',
        shortDesc: 'Bắn súng FPS kiểu Quake III',
        version: '0.8.8',
        size: '430 MB',
        publisher: 'OpenArena Team',
        badge: 'FPS HOT',
        badgeColor: 'red',
        type: 'native',
        desktopFile: path.join(desktopDir, 'OpenArena.desktop'),
      },
      {
        id: 'flare-game',
        name: 'Flare Action RPG',
        category: 'game',
        categoryLabel: 'Nhập vai / ARPG',
        description: 'Game nhập vai hành động góc nhìn đẳng cự kiểu Diablo II với nhiệm vụ, kỹ năng và trang bị phong phú.',
        shortDesc: 'Nhập vai ARPG kiểu Diablo',
        version: '1.14',
        size: '180 MB',
        publisher: 'Flare Team',
        badge: 'RPG',
        badgeColor: 'amber',
        type: 'native',
        desktopFile: path.join(desktopDir, 'FlareRPG.desktop'),
      },
      {
        id: 'xmoto',
        name: 'X-Moto',
        category: 'game',
        categoryLabel: 'Đua xe địa hình 2D',
        description: 'Game đua mô tô vượt địa hình vật lý khó nhưng cực gây nghiện với hàng nghìn màn chơi cộng đồng.',
        shortDesc: 'Đua mô tô vượt chướng ngại vật',
        version: '0.6.1',
        size: '48 MB',
        publisher: 'X-Moto Team',
        badge: 'VUI NHỘN',
        badgeColor: 'orange',
        type: 'native',
        desktopFile: path.join(desktopDir, 'XMoto.desktop'),
      },
      {
        id: 'torcs',
        name: 'TORCS 3D Racing',
        category: 'game',
        categoryLabel: 'Đua xe 3D',
        description: 'Game mô phỏng đua xe ô tô 3D mã nguồn mở với nhiều đường đua, xe thể thao và AI thông minh.',
        shortDesc: 'Đua xe ô tô mô phỏng 3D',
        version: '1.3.7',
        size: '340 MB',
        publisher: 'TORCS Team',
        badge: 'ĐUA 3D',
        badgeColor: 'blue',
        type: 'native',
        desktopFile: path.join(desktopDir, 'TORCS.desktop'),
      },
      {
        id: 'armagetronad',
        name: 'Armagetron Advanced',
        category: 'game',
        categoryLabel: 'Arcade 3D Online',
        description: 'Đua mô tô ánh sáng 3D phong cách Tron cực nhẹ, phản hồi nhanh và hỗ trợ đấu nhiều người qua mạng.',
        shortDesc: 'Đua mô tô ánh sáng kiểu Tron',
        version: '0.2.9',
        size: '10 MB',
        publisher: 'Armagetron Team',
        badge: 'SIÊU NHẸ',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'ArmagetronAd.desktop'),
      },
      {
        id: 'megaglest',
        name: 'MegaGlest RTS 3D',
        category: 'game',
        categoryLabel: 'Chiến thuật RTS 3D',
        description: 'Game chiến thuật thời gian thực 3D với 7 phe phái khác nhau từ pháp sư, Viking đến công nghệ tương lai.',
        shortDesc: 'Chiến thuật RTS 3D 7 phe phái',
        version: '3.13.0',
        size: '360 MB',
        publisher: 'MegaGlest Team',
        badge: 'RTS 3D',
        badgeColor: 'orange',
        type: 'native',
        desktopFile: path.join(desktopDir, 'MegaGlest.desktop'),
      },
      {
        id: 'bzflag',
        name: 'BZFlag Tank 3D',
        category: 'game',
        categoryLabel: 'Bắn xe tăng 3D',
        description: 'Game bắn xe tăng 3D nhiều người chơi kinh điển nhẹ mượt, chơi vui ngay trên Linux.',
        shortDesc: 'Bắn xe tăng 3D nhiều người chơi',
        version: '2.4.26',
        size: '22 MB',
        publisher: 'BZFlag Project',
        badge: 'ONLINE',
        badgeColor: 'emerald',
        type: 'native',
        desktopFile: path.join(desktopDir, 'BZFlag.desktop'),
      },
      {
        id: 'scorched3d',
        name: 'Scorched 3D',
        category: 'game',
        categoryLabel: 'Pháo binh 3D',
        description: 'Game bắn pháo tọa độ 3D trên địa hình đồi núi phá hủy được, nhiều loại vũ khí chiến thuật vui nhộn.',
        shortDesc: 'Pháo binh 3D bắn theo lượt',
        version: '44',
        size: '110 MB',
        publisher: 'Scorched3D Team',
        badge: '3D NHẸ',
        badgeColor: 'amber',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Scorched3D.desktop'),
      },
      {
        id: 'pingus',
        name: 'Pingus',
        category: 'game',
        categoryLabel: 'Giải đố 2D',
        description: 'Game giải đố kiểu Lemmings — điều phối đàn chim cánh cụt vượt qua cạm bẫy an toàn.',
        shortDesc: 'Giải đố chim cánh cụt kiểu Lemmings',
        version: '0.7.6',
        size: '20 MB',
        publisher: 'Pingus Team',
        badge: 'TRÍ TUỆ',
        badgeColor: 'blue',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Pingus.desktop'),
      },
      {
        id: 'crawl-tiles',
        name: 'Dungeon Crawl Stone Soup',
        category: 'game',
        categoryLabel: 'Roguelike / Hầm ngục',
        description: 'Một trong những game roguelike sâu sắc nhất thế giới với đồ họa tiles rõ nét, chạy siêu mượt trên RDP.',
        shortDesc: 'Roguelike hầm ngục đồ họa tiles',
        version: '0.28.0',
        size: '45 MB',
        publisher: 'DCSS Team',
        badge: 'ROGUELIKE',
        badgeColor: 'purple',
        type: 'native',
        desktopFile: path.join(desktopDir, 'CrawlTiles.desktop'),
      },
      {
        id: 'quadrapassel',
        name: 'Quadrapassel (Tetris)',
        category: 'game',
        categoryLabel: 'Xếp gạch Arcade',
        description: 'Game xếp gạch Tetris kinh điển siêu nhẹ, mở tức thì và phản hồi phím mượt trên Remote Desktop.',
        shortDesc: 'Xếp gạch Tetris cổ điển',
        version: '40.2',
        size: '3 MB',
        publisher: 'GNOME Project',
        badge: 'MƯỢT RDP',
        badgeColor: 'emerald',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Quadrapassel.desktop'),
      },
      {
        id: 'gnome-mahjongg',
        name: 'GNOME Mahjongg',
        category: 'game',
        categoryLabel: 'Trí tuệ / Mạt chược',
        description: 'Game xếp hình Mạt chược cổ điển với nhiều bàn chơi thư giãn, chạy nhẹ trên mọi cấu hình.',
        shortDesc: 'Xếp hình Mạt chược kinh điển',
        version: '3.38.3',
        size: '4 MB',
        publisher: 'GNOME Project',
        badge: 'SIÊU NHẸ',
        badgeColor: 'cyan',
        type: 'native',
        desktopFile: path.join(desktopDir, 'Mahjongg.desktop'),
      },
      {
        id: '2048-qt',
        name: '2048 Puzzle',
        category: 'game',
        categoryLabel: 'Trí tuệ / Ghép số',
        description: 'Game ghép số 2048 gây nghiện siêu nhẹ, chiếm chưa tới 1 MB và mở tức thì trên Linux.',
        shortDesc: 'Ghép số 2048 siêu nhẹ',
        version: '0.1.6',
        size: '1 MB',
        publisher: 'Open Source',
        badge: 'SIÊU NHẸ',
        badgeColor: 'amber',
        type: 'native',
        desktopFile: path.join(desktopDir, '2048Qt.desktop'),
      },
      {
        id: 'aisleriot',
        name: 'AisleRiot Solitaire',
        category: 'game',
        categoryLabel: 'Game bài kinh điển',
        description: 'Bộ sưu tập hơn 80 kiểu đánh bài Solitaire, Klondike, Spider, FreeCell cực mượt trên XFCE.',
        shortDesc: 'Hơn 80 kiểu bài Solitaire',
        version: '3.22.23',
        size: '10 MB',
        publisher: 'GNOME Project',
        badge: 'KINH ĐIỂN',
        badgeColor: 'blue',
        type: 'native',
        desktopFile: path.join(desktopDir, 'AisleRiot.desktop'),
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
            serverLogger.info('AppStore', 'Downloading official RobloxPlayerInstaller.exe from setup.rbxcdn.com (no timeout)...');
            await this.downloadFileNoTimeout('https://setup.rbxcdn.com/RobloxPlayerInstaller.exe', exePath, vmId);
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
          if (vmId) {
            await ipPoolService.ensureRobloxReachableProxyForVm(vmId).catch(() => null);
          }
          // Step 3: Launch real Roblox .exe via Wine on the active X11 display
          this.launchCommandOnDisplay('/usr/local/bin/roblox', display, vmId);
        }

        return {
          success: hasInstaller,
          appId: 'roblox',
          message: hasInstaller
            ? 'Đã tải RobloxPlayerInstaller.exe mới nhất (icon gốc từ file .exe) và tự động kiểm tra proxy sạch tới Roblox CDN. Lưu ý: Roblox Player bản .exe gắn Hyperion nên chỉ chạy trên Windows 10/11 gốc (hoặc KVM/VFIO GPU passthrough). Trên Linux kernel >= 5.11 + GPU hãy dùng mục Sober (org.vinegarhq.Sober).'
            : `Chưa tải được RobloxPlayerInstaller.exe${downloadWarning}`,
          desktopFile: shortcut,
          output: `Cài đặt Roblox (RobloxPlayerInstaller.exe) -> /usr/local/bin/roblox (Wine) -> Shortcut Desktop ${shortcut}`,
        };
      }

      case 'sober': {
        const iconPath = this.ensureRobloxIcon(vmId);
        this.ensureSoberLauncher();
        const shortcut = this.createDesktopShortcut({
          fileName: 'Sober.desktop',
          name: 'Sober (Roblox Android)',
          comment: 'Chạy Roblox Android qua Flatpak (org.vinegarhq.Sober)',
          execCommand: '/usr/local/bin/sober-roblox',
          icon: iconPath,
          categories: 'Game;',
          vmId,
        });
        this.launchCommandOnDisplay('/usr/local/bin/sober-roblox', display, vmId);
        return {
          success: true,
          appId: 'sober',
          message:
            'Đã tạo lối tắt Sober (org.vinegarhq.Sober) với icon Roblox gốc. Trên Linux thật có kernel >= 5.11 + Flatpak + GPU (/dev/dri) sẽ tự cài và mở Roblox từ Flathub.',
          desktopFile: shortcut,
        };
      }

      case 'roblox-studio': {
        const iconPath = this.ensureRobloxStudioIcon(vmId);
        const exePath = path.join(downloadsDir, 'RobloxStudioInstaller.exe');
        let downloadWarning = '';

        if (!fs.existsSync(exePath) || fs.statSync(exePath).size < 1000000) {
          try {
            serverLogger.info('AppStore', 'Downloading official RobloxStudioInstaller.exe from setup.rbxcdn.com (no timeout)...');
            await this.downloadFileNoTimeout('https://setup.rbxcdn.com/RobloxStudioInstaller.exe', exePath, vmId);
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
          if (vmId) {
            await ipPoolService.ensureRobloxReachableProxyForVm(vmId).catch(() => null);
          }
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
        return this.installDebianGamePackage(
          {
            id: 'minecraft',
            packages: ['minetest', 'minetest-data'],
            binaryPaths: ['/usr/games/minetest', '/usr/bin/minetest'],
            desktopFileName: 'Minetest.desktop',
            desktopName: 'Minecraft / Minetest 3D',
            comment: 'Trò chơi thế giới mở voxel sandbox 3D kinh điển',
            execCommand: 'minetest',
            icon: 'minetest',
            categories: 'Game;',
          },
          vmId
        );
      }

      case 'supertuxkart': {
        return this.installDebianGamePackage(
          {
            id: 'supertuxkart',
            packages: ['supertuxkart'],
            binaryPaths: ['/usr/games/supertuxkart', '/usr/bin/supertuxkart'],
            desktopFileName: 'SuperTuxKart.desktop',
            desktopName: 'SuperTuxKart 3D',
            comment: 'Game đua xe 3D hấp dẫn',
            execCommand: 'supertuxkart',
            icon: 'supertuxkart',
            categories: 'Game;',
          },
          vmId
        );
      }

      case 'doom': {
        const doomRes = await this.installDebianGamePackage(
          {
            id: 'doom',
            packages: ['prboom-plus', 'freedoom'],
            binaryPaths: ['/usr/games/prboom-plus', '/usr/bin/prboom-plus'],
            desktopFileName: 'DOOM.desktop',
            desktopName: 'DOOM Classic 3D',
            comment: 'Game bắn súng FPS 3D huyền thoại',
            execCommand: fs.existsSync('/usr/share/games/doom/freedoom2.wad')
              ? '/usr/games/prboom-plus -iwad /usr/share/games/doom/freedoom2.wad'
              : 'prboom-plus',
            icon: 'prboom-plus',
            categories: 'Game;',
          },
          vmId
        );
        if (doomRes.success && doomRes.desktopFile && fs.existsSync('/usr/share/games/doom/freedoom2.wad')) {
          const bin = this.resolveExecutablePath(['/usr/games/prboom-plus', '/usr/bin/prboom-plus']) || 'prboom-plus';
          this.createDesktopShortcut({
            fileName: 'DOOM.desktop',
            name: 'DOOM Classic 3D',
            comment: 'Game bắn súng FPS 3D huyền thoại',
            execCommand: `${bin} -iwad /usr/share/games/doom/freedoom2.wad`,
            icon: 'prboom-plus',
            categories: 'Game;',
            vmId,
          });
        }
        return doomRes;
      }

      case 'steam': {
        const { baseDir } = this.getPathsForVm(vmId);
        const winePrefix = resolveWinePrefixForVm(vmId, baseDir);
        fileTransferService.ensureWineWin10Prefix(winePrefix, baseDir);
        const steamExe = path.join(downloadsDir, 'SteamSetup.exe');
        let downloadWarning = '';
        if (!fs.existsSync(steamExe) || fs.statSync(steamExe).size < 100000) {
          try {
            await this.downloadFileNoTimeout('https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe', steamExe, vmId);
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
          void this.launchCommandOnDisplay(`WINEPREFIX='${winePrefix}' ${wineCmd}`, display, vmId);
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
        return this.installDebianGamePackage(
          {
            id: 'telegram',
            packages: ['telegram-desktop'],
            binaryPaths: ['/usr/bin/telegram-desktop'],
            desktopFileName: 'Telegram.desktop',
            desktopName: 'Telegram Desktop',
            comment: 'Ứng dụng chat và gọi bảo mật Telegram',
            execCommand: 'telegram-desktop',
            icon: 'telegram',
            categories: 'Network;',
          },
          vmId
        );
      }

      case 'vlc': {
        return this.installDebianGamePackage(
          {
            id: 'vlc',
            packages: ['vlc'],
            binaryPaths: ['/usr/bin/vlc'],
            desktopFileName: 'VLC.desktop',
            desktopName: 'VLC Media Player',
            comment: 'Trình phát video và âm thanh đa năng',
            execCommand: 'vlc',
            icon: 'vlc',
            categories: 'AudioVideo;',
          },
          vmId
        );
      }

      case 'vscode': {
        const codeBin = this.resolveExecutablePath(['/usr/bin/code', '/usr/bin/codium']);
        const execCmd = codeBin || '/usr/local/bin/chromium-desktop https://vscode.dev';
        const shortcut = this.createDesktopShortcut({
          fileName: 'VSCode.desktop',
          name: 'Visual Studio Code',
          comment: 'Trình soạn thảo mã nguồn chuyên nghiệp',
          execCommand: execCmd,
          icon: 'code',
          categories: 'Development;',
          vmId,
        });

        return {
          success: true,
          appId: 'vscode',
          message: codeBin
            ? 'Đã tạo lối tắt Visual Studio Code trên Desktop.'
            : 'Chưa có gói code/codium cục bộ — đã tạo lối tắt mở VS Code Web (vscode.dev) trên Desktop.',
          desktopFile: shortcut,
        };
      }

      case 'gimp': {
        return this.installDebianGamePackage(
          {
            id: 'gimp',
            packages: ['gimp'],
            binaryPaths: ['/usr/bin/gimp'],
            desktopFileName: 'GIMP.desktop',
            desktopName: 'GIMP Image Editor',
            comment: 'Chỉnh sửa ảnh chuyên nghiệp',
            execCommand: 'gimp',
            icon: 'gimp',
            categories: 'Graphics;',
          },
          vmId
        );
      }
      case 'libreoffice': {
        return this.installDebianGamePackage(
          {
            id: 'libreoffice',
            packages: ['libreoffice'],
            binaryPaths: ['/usr/bin/libreoffice'],
            desktopFileName: 'LibreOffice.desktop',
            desktopName: 'LibreOffice',
            comment: 'Bộ ứng dụng văn phòng',
            execCommand: 'libreoffice',
            icon: 'libreoffice-startcenter',
            categories: 'Office;',
          },
          vmId
        );
      }
      case 'inkscape': {
        return this.installDebianGamePackage(
          {
            id: 'inkscape',
            packages: ['inkscape'],
            binaryPaths: ['/usr/bin/inkscape'],
            desktopFileName: 'Inkscape.desktop',
            desktopName: 'Inkscape',
            comment: 'Thiết kế vector SVG',
            execCommand: 'inkscape',
            icon: 'org.inkscape.Inkscape',
            categories: 'Graphics;',
          },
          vmId
        );
      }
      case 'audacity': {
        return this.installDebianGamePackage(
          {
            id: 'audacity',
            packages: ['audacity'],
            binaryPaths: ['/usr/bin/audacity'],
            desktopFileName: 'Audacity.desktop',
            desktopName: 'Audacity',
            comment: 'Thu âm & biên tập âm thanh',
            execCommand: 'audacity',
            icon: 'audacity',
            categories: 'AudioVideo;',
          },
          vmId
        );
      }
      case 'qbittorrent': {
        return this.installDebianGamePackage(
          {
            id: 'qbittorrent',
            packages: ['qbittorrent'],
            binaryPaths: ['/usr/bin/qbittorrent'],
            desktopFileName: 'qBittorrent.desktop',
            desktopName: 'qBittorrent',
            comment: 'Trình tải torrent',
            execCommand: 'qbittorrent',
            icon: 'qbittorrent',
            categories: 'Network;',
          },
          vmId
        );
      }
      case 'filezilla': {
        return this.installDebianGamePackage(
          {
            id: 'filezilla',
            packages: ['filezilla'],
            binaryPaths: ['/usr/bin/filezilla'],
            desktopFileName: 'FileZilla.desktop',
            desktopName: 'FileZilla',
            comment: 'Quản lý truyền tệp FTP/SFTP',
            execCommand: 'filezilla',
            icon: 'filezilla',
            categories: 'Network;',
          },
          vmId
        );
      }
      case 'evince': {
        return this.installDebianGamePackage(
          {
            id: 'evince',
            packages: ['evince'],
            binaryPaths: ['/usr/bin/evince'],
            desktopFileName: 'Evince.desktop',
            desktopName: 'Evince PDF Viewer',
            comment: 'Đọc PDF nhẹ & mượt',
            execCommand: 'evince',
            icon: 'org.gnome.Evince',
            categories: 'Office;',
          },
          vmId
        );
      }

      default: {
        const extra = EXTRA_DEBIAN_GAMES[appId];
        if (extra) {
          return this.installDebianGamePackage(extra, vmId);
        }
        throw new Error(`Ứng dụng "${appId}" không tồn tại trong danh mục.`);
      }
    }
  }

  private async installDebianGamePackage(
    spec: DebianGameSpec,
    vmId?: string
  ): Promise<{ success: boolean; appId: string; message: string; desktopFile?: string; output?: string }> {
    const alreadyPresent = spec.binaryPaths.some((binPath) => fs.existsSync(binPath));
    let installOutput = '';
    if (!alreadyPresent) {
      const brokenPackages = detectBrokenDpkgPackagesFromHost();
      const aptSourceArgs = resolveAptSourceOverrideArgs();
      const cmd = buildResilientAptInstallCommand(spec.packages, {
        brokenPackages,
        aptSourceArgs,
      });
      try {
        installOutput = await new Promise<string>((resolve, reject) => {
          const child = spawn('/bin/sh', ['-c', cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
          let combined = '';
          child.stdout?.on('data', (d: Buffer) => {
            combined = `${combined}${d.toString('utf8')}`.slice(-2000);
          });
          child.stderr?.on('data', (d: Buffer) => {
            combined = `${combined}${d.toString('utf8')}`.slice(-2000);
          });
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('Quá thời gian cài đặt apt-get (300s).'));
          }, 300000);
          child.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
          child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(combined);
            else reject(new Error(combined.trim().slice(-400) || `apt-get exited with code ${code}`));
          });
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        serverLogger.warn('AppStore', `Failed to install ${spec.id}: ${msg}`);
        return {
          success: false,
          appId: spec.id,
          message: `Không thể cài đặt ${spec.desktopName}: ${msg}`,
          output: msg,
        };
      }
    }

    const resolvedBinary = this.resolveExecutablePath([...spec.binaryPaths, spec.execCommand]);
    if (!resolvedBinary) {
      return {
        success: false,
        appId: spec.id,
        message: `Đã chạy apt-get nhưng chưa tìm thấy tệp thực thi của ${spec.desktopName} trên máy chủ.`,
        output: installOutput,
      };
    }

    const shortcut = this.createDesktopShortcut({
      fileName: spec.desktopFileName,
      name: spec.desktopName,
      comment: spec.comment,
      execCommand: resolvedBinary,
      icon: spec.icon,
      categories: spec.categories || 'Game;',
      vmId,
    });

    return {
      success: true,
      appId: spec.id,
      message: `Đã cài đặt ${spec.desktopName} thành công! Biểu tượng đã được ghim lên Desktop.`,
      desktopFile: shortcut,
      output: installOutput.slice(-400),
    };
  }

  /**
   * Downloads and installs a custom .deb package from a validated http/https URL
   */
  public async installDebFromUrl(
    rawUrl: string,
    vmId?: string
  ): Promise<{ success: boolean; message: string; output?: string; desktopShortcutPath?: string | null; fileName?: string }> {
    const check = validateDebDownloadUrl(rawUrl);
    if (!check.valid || !check.url || !check.fileName) {
      return { success: false, message: check.reason || 'URL không hợp lệ.' };
    }
    this.ensureDirs(vmId);
    const { downloadsDir } = this.getPathsForVm(vmId);
    const destPath = path.join(downloadsDir, check.fileName);
    try {
      serverLogger.info('AppStore', `Downloading custom .deb from ${check.url} -> ${destPath}`);
      await this.downloadFileNoTimeout(check.url, destPath, vmId);
      const execResult = await fileTransferService.executeFile(destPath, vmId);
      return {
        success: execResult.success,
        message: execResult.success
          ? `Đã tải và cài đặt gói ${check.fileName} thành công!`
          : execResult.output || `Không thể cài đặt ${check.fileName}.`,
        output: execResult.output,
        desktopShortcutPath: execResult.desktopShortcutPath || null,
        fileName: check.fileName,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        message: `Không thể tải tệp .deb từ URL: ${msg}`,
        output: msg,
        fileName: check.fileName,
      };
    }
  }

  /**
   * Launches an installed app on the active remote display
   */
  public async launchApp(appId: string, vmId?: string): Promise<{ success: boolean; message: string }> {
    const display = this.detectActiveDisplay(vmId);
    const { downloadsDir } = this.getPathsForVm(vmId);
    serverLogger.info('AppStore', `Launching app: ${appId} on display: ${display} (VM: ${vmId || 'host'})`);

    switch (appId) {
      case 'roblox': {
        if (vmId) {
          await ipPoolService.ensureRobloxReachableProxyForVm(vmId).catch(() => null);
        }
        this.ensureRobloxLauncher();
        const res = await this.launchCommandOnDisplay('/usr/local/bin/roblox', display, vmId);
        return {
          success: res.ok,
          message: res.ok
            ? 'Đang chạy trực tiếp Roblox .exe qua Wine Windows 10 (tự động kiểm tra & xoay proxy sạch tới Roblox CDN). Lưu ý: Roblox Player cần Windows 10/11 gốc hoặc Sober (org.vinegarhq.Sober) trên Linux kernel >= 5.11 + GPU.'
            : `Không thể mở Roblox: ${res.error}`,
        };
      }

      case 'sober': {
        this.ensureSoberLauncher();
        const res = await this.launchCommandOnDisplay('/usr/local/bin/sober-roblox', display, vmId);
        return {
          success: res.ok,
          message: res.ok
            ? 'Đang mở Sober (org.vinegarhq.Sober) qua Flatpak.'
            : `Không thể mở Sober: ${res.error}`,
        };
      }

      case 'roblox-studio': {
        if (vmId) {
          await ipPoolService.ensureRobloxReachableProxyForVm(vmId).catch(() => null);
        }
        this.ensureRobloxStudioLauncher();
        const res = await this.launchCommandOnDisplay('/usr/local/bin/roblox-studio', display, vmId);
        return {
          success: res.ok,
          message: res.ok
            ? 'Đang mở Roblox Studio qua Wine Windows 10 (OpenGL renderer=gl, không gắn Hyperion, đã tự kiểm tra proxy sạch tới Roblox CDN).'
            : `Không thể mở Roblox Studio: ${res.error}`,
        };
      }

      case 'steam': {
        const { baseDir } = this.getPathsForVm(vmId);
        const winePrefix = resolveWinePrefixForVm(vmId, baseDir);
        fileTransferService.ensureWineWin10Prefix(winePrefix, baseDir, display);
        const steamExe = path.join(downloadsDir, 'SteamSetup.exe');
        if (!fs.existsSync(steamExe)) {
          return { success: false, message: 'Chưa cài đặt Steam (thiếu SteamSetup.exe). Vui lòng bấm "Cài đặt" trước!' };
        }
        const wineCfg = resolveWineExecutionConfig();
        const cmd = fs.existsSync('/usr/local/bin/wine-launcher')
          ? `WINEPREFIX='${winePrefix}' /usr/local/bin/wine-launcher '${steamExe}'`
          : `WINEPREFIX='${winePrefix}' WINEDLLOVERRIDES='mscoree,mshtml,winemenubuilder.exe=' ${wineCfg.binary || 'wine64'} '${steamExe}'`;
        const res = await this.launchCommandOnDisplay(cmd, display, vmId);
        return {
          success: res.ok,
          message: res.ok ? 'Đang mở Steam trên Desktop!' : `Không thể mở Steam: ${res.error}`,
        };
      }

      case 'vscode': {
        const codeBin = this.resolveExecutablePath(['/usr/bin/code', '/usr/bin/codium']);
        const cmd = codeBin || '/usr/local/bin/chromium-desktop https://vscode.dev';
        const res = await this.launchCommandOnDisplay(cmd, display, vmId);
        return {
          success: res.ok,
          message: res.ok
            ? codeBin
              ? 'Đang mở Visual Studio Code trên Desktop!'
              : 'Đang mở VS Code Web (vscode.dev) trên Chromium!'
            : `Không thể mở Visual Studio Code: ${res.error}`,
        };
      }

      default: {
        const knownNative: Record<string, { name: string; bins: string[]; args?: string }> = {
          minecraft: { name: 'Minecraft / Minetest 3D', bins: ['/usr/games/minetest', '/usr/bin/minetest'] },
          supertuxkart: { name: 'SuperTuxKart 3D', bins: ['/usr/games/supertuxkart', '/usr/bin/supertuxkart'] },
          doom: {
            name: 'DOOM Classic 3D',
            bins: ['/usr/games/prboom-plus', '/usr/bin/prboom-plus'],
            args: fs.existsSync('/usr/share/games/doom/freedoom2.wad')
              ? '-iwad /usr/share/games/doom/freedoom2.wad'
              : '',
          },
          telegram: { name: 'Telegram Desktop', bins: ['/usr/bin/telegram-desktop'] },
          vlc: { name: 'VLC Media Player', bins: ['/usr/bin/vlc'] },
          gimp: { name: 'GIMP Image Editor', bins: ['/usr/bin/gimp'] },
          libreoffice: { name: 'LibreOffice', bins: ['/usr/bin/libreoffice'] },
          inkscape: { name: 'Inkscape', bins: ['/usr/bin/inkscape'] },
          audacity: { name: 'Audacity', bins: ['/usr/bin/audacity'] },
          qbittorrent: { name: 'qBittorrent', bins: ['/usr/bin/qbittorrent'] },
          filezilla: { name: 'FileZilla', bins: ['/usr/bin/filezilla'] },
          evince: { name: 'Evince PDF Viewer', bins: ['/usr/bin/evince'] },
        };

        const spec = EXTRA_DEBIAN_GAMES[appId]
          ? {
              name: EXTRA_DEBIAN_GAMES[appId].desktopName,
              bins: [...EXTRA_DEBIAN_GAMES[appId].binaryPaths, EXTRA_DEBIAN_GAMES[appId].execCommand],
              args: '',
            }
          : knownNative[appId];

        if (!spec) {
          return { success: false, message: `Không thể mở ứng dụng ${appId}` };
        }

        const absBin = this.resolveExecutablePath(spec.bins);
        if (!absBin) {
          return {
            success: false,
            message: `${spec.name} chưa được cài đặt trên máy chủ (thiếu tệp thực thi). Vui lòng bấm "Cài đặt" trước khi khởi chạy!`,
          };
        }

        const cmd = spec.args ? `'${absBin}' ${spec.args}` : `'${absBin}'`;
        const res = await this.launchCommandOnDisplay(cmd, display, vmId);
        return {
          success: res.ok,
          message: res.ok
            ? `Đang mở ${spec.name} trên Desktop (${display})!`
            : `Không thể khởi chạy ${spec.name}: ${res.error}`,
        };
      }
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
      case 'sober': {
        const shortcut = path.join(desktopDir, 'Sober.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng Sober khỏi Desktop.' };
      }
      case 'gimp': {
        const shortcut = path.join(desktopDir, 'GIMP.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng GIMP khỏi Desktop.' };
      }
      case 'libreoffice': {
        const shortcut = path.join(desktopDir, 'LibreOffice.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng LibreOffice khỏi Desktop.' };
      }
      case 'inkscape': {
        const shortcut = path.join(desktopDir, 'Inkscape.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng Inkscape khỏi Desktop.' };
      }
      case 'audacity': {
        const shortcut = path.join(desktopDir, 'Audacity.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng Audacity khỏi Desktop.' };
      }
      case 'qbittorrent': {
        const shortcut = path.join(desktopDir, 'qBittorrent.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng qBittorrent khỏi Desktop.' };
      }
      case 'filezilla': {
        const shortcut = path.join(desktopDir, 'FileZilla.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng FileZilla khỏi Desktop.' };
      }
      case 'evince': {
        const shortcut = path.join(desktopDir, 'Evince.desktop');
        if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
        return { success: true, message: 'Đã gỡ biểu tượng Evince khỏi Desktop.' };
      }
      default: {
        const extra = EXTRA_DEBIAN_GAMES[appId];
        if (extra) {
          const shortcut = path.join(desktopDir, extra.desktopFileName);
          if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut);
          return { success: true, message: `Đã gỡ biểu tượng ${extra.desktopName} khỏi Desktop.` };
        }
        return { success: false, message: `Không tìm thấy ứng dụng ${appId}` };
      }
    }
  }
}

export const appStoreService = new AppStoreService();
