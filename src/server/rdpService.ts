import { execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { serverLogger } from './logger';
import { rdpHealthChecker, RdpHealthResult } from './rdpHealth';
import { vncBridgeManager } from './vncBridge';
import {
  buildResilientAptInstallCommand,
  detectBrokenDpkgPackagesFromHost,
  resolveAptSourceOverrideArgs,
} from './aptHelper';
import { canExecuteLinux32BitElf, isGvisorKernel } from './wineRuntime';

const CORE_RDP_PACKAGES = [
  'xrdp',
  'xorgxrdp',
  'tigervnc-standalone-server',
  'xfce4-session',
  'xfwm4',
  'xfce4-panel',
  'xfdesktop4',
  'xfce4-terminal',
  'thunar',
  'exo-utils',
  'gvfs',
  'dbus',
  'dbus-x11',
  'ssl-cert',
  'sudo',
  'x11-xserver-utils',
  'xauth',
  'tango-icon-theme',
  'procps',
  'ca-certificates',
  'xterm',
];

const DESKTOP_SUITE_PACKAGES = [
  'chromium',
  'xfce4-appfinder',
  'xfce4-taskmanager',
  'xfce4-screenshooter',
  'xfce4-settings',
  'xfce4-power-manager',
  'xfce4-notifyd',
  'xfce4-pulseaudio-plugin',
  'polkitd',
  'upower',
  'libnotify-bin',
  'shared-mime-info',
  'pulseaudio',
  'pulseaudio-utils',
  'pavucontrol',
  'libasound2-plugins',
  'mousepad',
  'engrampa',
  'galculator',
  'ristretto',
  'icoutils',
  'p7zip-full',
  'cabextract',
  'gvfs-backends',
  'lxpolkit',
  'xdg-user-dirs',
  'alsa-utils',
  'ffmpeg',
];

const WINE_RUNTIME_PACKAGES = [
  'wine',
  'wine64',
  'wine64-preloader',
  'fonts-wine',
  'fonts-liberation',
  'fonts-dejavu-core',
  'libgl1',
  'libgl1-mesa-dri',
  'libgnutls30',
  'libldap-2.5-0',
  'libosmesa6',
  'libxcomposite1',
  'libxcursor1',
  'libxfixes3',
  'libxi6',
  'libxinerama1',
  'libxrandr2',
  'libxrender1',
  'libxxf86vm1',
  'libsdl2-2.0-0',
  'libdbus-1-3',
  'libkrb5-3',
  'libgssapi-krb5-2',
  'libcups2',
  'libodbc2',
  'gstreamer1.0-plugins-base',
  'gstreamer1.0-plugins-good',
];

const WINE_I386_PACKAGES = [
  'wine32:i386',
  'wine32-preloader:i386',
  'libgl1:i386',
  'libgl1-mesa-dri:i386',
  'libgnutls30:i386',
  'libldap-2.5-0:i386',
  'libosmesa6:i386',
  'libxcomposite1:i386',
  'libxcursor1:i386',
  'libxfixes3:i386',
  'libxi6:i386',
  'libxinerama1:i386',
  'libxrandr2:i386',
  'libxrender1:i386',
  'libxxf86vm1:i386',
  'libasound2-plugins:i386',
  'libpulse0:i386',
  'libsdl2-2.0-0:i386',
  'libdbus-1-3:i386',
  'libkrb5-3:i386',
  'libgssapi-krb5-2:i386',
  'libcups2:i386',
  'libodbc2:i386',
  'gstreamer1.0-plugins-base:i386',
  'gstreamer1.0-plugins-good:i386',
];

/**
 * Verifies that a Linux account's /etc/shadow hash matches the given plaintext password
 * without passing secrets via shell strings or logs.
 */
export function verifyLinuxShadowPassword(username: string, password: string): boolean | null {
  if (!/^[a-zA-Z0-9._-]{1,32}$/.test(username) || !password) {
    return false;
  }
  try {
    const shadow = fs.readFileSync('/etc/shadow', 'utf8');
    const line = shadow.split('\n').find((entry) => entry.startsWith(`${username}:`));
    if (!line) return false;
    const hash = line.split(':')[1] || '';
    if (!hash || hash === '!' || hash === '*' || hash.startsWith('!')) {
      return false;
    }
    const probe = spawnSync(
      'python3',
      [
        '-c',
        'import crypt, sys; h, p = sys.argv[1], sys.argv[2]; print("OK" if crypt.crypt(p, h) == h else "FAIL")',
        hash,
        password,
      ],
      { encoding: 'utf8', timeout: 5000 }
    );
    if (probe.status !== 0) return null;
    const out = (probe.stdout || '').trim();
    if (out === 'OK') return true;
    if (out === 'FAIL') return false;
    return null;
  } catch {
    return null;
  }
}

export class RdpServiceManager {
  private isRunning = false;
  private currentUsername = 'Administrator';
  private currentPassword = '';
  private setupMutex: Promise<void> = Promise.resolve();
  private wineInstallPromise: Promise<boolean> | null = null;

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.setupMutex.then(fn, fn);
    this.setupMutex = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async runShellAsync(command: string, timeoutMs = 300000): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const child = spawn('/bin/sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr?.on('data', (d) => {
        stderr = `${stderr}${d.toString()}`.slice(-1200);
      });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Command timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(stderr.trim() || `Shell exited with code ${code}`));
      });
    });
  }

  /**
   * Initializes and starts the real RDP server listening on port 3389
   */
  public ensureRdpServerRunning(
    username: string,
    password: string,
    options?: { strictPasswordSync?: boolean; skipPasswordReset?: boolean }
  ): Promise<boolean> {
    return this.runExclusive(() => this.ensureRdpServerRunningInternal(username, password, options));
  }

  private async ensureRdpServerRunningInternal(
    username: string,
    password: string,
    options?: { strictPasswordSync?: boolean; skipPasswordReset?: boolean }
  ): Promise<boolean> {
    const strict = Boolean(options?.strictPasswordSync);
    const skipPasswordReset = Boolean(options?.skipPasswordReset);
    if (!/^[a-zA-Z0-9._-]{1,32}$/.test(username)) {
      throw new Error(`Invalid OS username format: ${username}`);
    }
    if (!skipPasswordReset && !password) {
      throw new Error('Cannot configure guest RDP account with empty password.');
    }

    this.currentUsername = username;
    if (!skipPasswordReset) {
      this.currentPassword = password;
      serverLogger.registerSecret(password);
    }

    serverLogger.info('RDPService', `Configuring Remote Desktop Services for user ${username}...`);

    // 0. Ensure core xrdp, D-Bus, TigerVNC, full desktop application suite (Chromium, Audio, XFCE apps), and Wine runtime install together in ONE fast pass
    const missingCoreBinaries =
      !fs.existsSync('/usr/sbin/xrdp') ||
      !fs.existsSync('/usr/sbin/xrdp-sesman') ||
      !fs.existsSync('/usr/bin/startxfce4') ||
      !fs.existsSync('/usr/bin/dbus-daemon') ||
      !fs.existsSync('/usr/bin/Xtigervnc') ||
      !fs.existsSync('/usr/bin/thunar') ||
      !fs.existsSync('/usr/bin/xfce4-terminal');

    const missingDesktopSuite =
      !fs.existsSync('/usr/bin/chromium') ||
      !fs.existsSync('/usr/bin/xfce4-appfinder') ||
      !fs.existsSync('/usr/bin/xfce4-taskmanager') ||
      !fs.existsSync('/usr/bin/xfce4-settings-manager') ||
      !fs.existsSync('/usr/bin/mousepad') ||
      !fs.existsSync('/usr/bin/engrampa') ||
      !fs.existsSync('/usr/bin/galculator') ||
      !fs.existsSync('/usr/bin/ristretto') ||
      !fs.existsSync('/usr/bin/pulseaudio');

    const aptSourceArgs = resolveAptSourceOverrideArgs();
    let installedAnyDesktopApps = false;

    if (missingCoreBinaries || missingDesktopSuite) {
      const stage1Packages = Array.from(
        new Set([
          ...(missingCoreBinaries ? CORE_RDP_PACKAGES : []),
          ...(missingDesktopSuite ? DESKTOP_SUITE_PACKAGES : []),
        ])
      );

      serverLogger.info(
        'RDPService',
        `Installing Desktop, XRDP, Audio, Chromium, and XFCE Apps (${stage1Packages.length} packages)...`
      );

      let installed = false;
      for (let attempt = 1; attempt <= 2 && !installed; attempt++) {
        try {
          const brokenPackages = detectBrokenDpkgPackagesFromHost();
          if (brokenPackages.length > 0) {
            serverLogger.warn(
              'RDPService',
              `Detected interrupted/broken dpkg packages (${brokenPackages.join(', ')}); auto-repairing before install...`
            );
          }
          const installCmd = buildResilientAptInstallCommand(stage1Packages, {
            brokenPackages,
            aptSourceArgs,
          });
          await this.runShellAsync(installCmd, 420000);
          installed = true;
          installedAnyDesktopApps = true;
          serverLogger.info('RDPService', 'Desktop suite, XRDP, Audio, Chromium, and XFCE apps installed successfully.');
        } catch (installErr) {
          serverLogger.warn('RDPService', `Auto-install attempt ${attempt} notice: ${installErr}`);
          if (attempt === 2 && strict && !fs.existsSync('/usr/sbin/xrdp')) {
            throw new Error(`XRDP package installation failed: ${installErr}`);
          }
        }
      }
    }

    // Trigger Stage 2 Wine runtime install asynchronously so Desktop + VNC + Audio boot immediately
    void this.ensureWineRuntimeInstalled();

    if (installedAnyDesktopApps) {
      try {
        const { vncDesktopService } = await import('./vncService');
        vncDesktopService.refreshActiveDesktopConfigs();
      } catch (refreshErr) {
        serverLogger.warn('RDPService', `Desktop config refresh notice: ${refreshErr}`);
      }
    }

    if (!fs.existsSync('/usr/sbin/xrdp') || !fs.existsSync('/usr/sbin/xrdp-sesman')) {
      if (strict) {
        throw new Error('XRDP binaries (/usr/sbin/xrdp, /usr/sbin/xrdp-sesman) are not available on host.');
      }
      return false;
    }

    // Ensure ssl certificate exists and xrdp has read permissions
    try {
      execSync('make-ssl-cert generate-default-snakeoil --force-overwrite || true', { stdio: 'ignore' });
      execSync('adduser xrdp ssl-cert || true', { stdio: 'ignore' });
      if (fs.existsSync('/etc/ssl/private/ssl-cert-snakeoil.key')) {
        execSync('chmod 644 /etc/ssl/private/ssl-cert-snakeoil.key', { stdio: 'ignore' });
      }
    } catch {
      // ignore
    }

    // 1. Ensure user exists on OS (safe execFileSync, no shell interpolation)
    try {
      execFileSync('id', [username], { stdio: 'ignore' });
    } catch {
      serverLogger.info('RDPService', `Creating user account ${username}...`);
      try {
        execFileSync('useradd', ['-m', '-s', '/bin/bash', username], { stdio: 'pipe' });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        serverLogger.warn('RDPService', `User creation notice: ${msg}`);
        if (strict) {
          throw new Error(`Failed to create OS user ${username}: ${msg}`);
        }
      }
    }

    // 1.5 Ensure account is unlocked and never expires (prevents PAM account denial in xrdp-sesman)
    try {
      execFileSync('usermod', ['-U', username], { stdio: 'ignore' });
    } catch {
      // ignore if user has no password yet
    }
    try {
      execFileSync('chage', ['-E', '-1', '-M', '-1', username], { stdio: 'ignore' });
    } catch {
      // ignore
    }

    // 2. Set password securely via chpasswd stdin without logging, then verify /etc/shadow match
    if (!skipPasswordReset) {
      try {
        const applyChpasswd = () =>
          new Promise<void>((resolve, reject) => {
            const proc = spawn('chpasswd');
            let stderr = '';
            proc.stderr?.on('data', (d: Buffer) => {
              stderr += d.toString('utf8').slice(0, 300);
            });
            proc.stdin.write(`${username}:${password}\n`);
            proc.stdin.end();
            proc.on('close', (code) => {
              if (code === 0) resolve();
              else reject(new Error(stderr.trim() || `chpasswd exited with code ${code}`));
            });
            proc.on('error', reject);
          });

        await applyChpasswd();
        try {
          execFileSync('usermod', ['-U', username], { stdio: 'ignore' });
        } catch {
          // ignore
        }

        const verified = verifyLinuxShadowPassword(username, password);
        if (verified === false) {
          serverLogger.warn('RDPService', `Shadow hash mismatch after first chpasswd for ${username}; retrying once...`);
          await applyChpasswd();
          const retryVerified = verifyLinuxShadowPassword(username, password);
          if (retryVerified === false) {
            throw new Error(`Password hash verification failed in /etc/shadow for ${username}`);
          }
        }
        serverLogger.info('RDPService', `Credentials synchronized and verified for account ${username}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        serverLogger.error('RDPService', `Failed to synchronize password: ${msg}`);
        if (strict) {
          throw new Error(`Credential configuration failed inside Debian 12 guest for ${username}: ${msg}`);
        }
      }
    }

    // 2.5 Ensure system D-Bus daemon is running (critical for desktop session not crashing)
    try {
      execSync('pgrep -x dbus-daemon', { stdio: 'ignore' });
    } catch {
      try {
        if (!fs.existsSync('/run/dbus')) {
          fs.mkdirSync('/run/dbus', { recursive: true });
        }
        execSync('dbus-uuidgen --ensure=/etc/machine-id || true', { stdio: 'ignore' });
        execSync('dbus-daemon --system --fork', { stdio: 'ignore' });
        serverLogger.info('RDPService', 'D-Bus system daemon started successfully.');
      } catch (dbusErr) {
        serverLogger.warn('RDPService', `D-Bus daemon start note: ${dbusErr}`);
      }
    }

    // 3. Configure user X session to launch XFCE4 desktop with D-Bus (prevents cyan blank screen crash)
    try {
      const userHome = `/home/${username}`;
      if (!fs.existsSync(userHome)) {
        fs.mkdirSync(userHome, { recursive: true });
      }
      const xsessionContent = [
        '#!/bin/sh',
        'unset DBUS_SESSION_BUS_ADDRESS',
        'unset XDG_RUNTIME_DIR',
        'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:$PATH"',
        'export LIBGL_ALWAYS_SOFTWARE=1',
        'export XDG_SESSION_TYPE=x11',
        'export XDG_CURRENT_DESKTOP=XFCE',
        'export DESKTOP_SESSION=xfce',
        'exec dbus-launch --exit-with-session startxfce4',
        '',
      ].join('\n');
      fs.writeFileSync(`${userHome}/.xsession`, xsessionContent, { encoding: 'utf8', mode: 0o755 });
        const desktopDir = `${userHome}/Desktop`;
        if (!fs.existsSync(desktopDir)) {
          fs.mkdirSync(desktopDir, { recursive: true });
        }
        // Create browser desktop shortcut
        const browserDesktop = [
          '[Desktop Entry]',
          'Version=1.0',
          'Type=Application',
          'Name=Google Chrome (Chromium)',
          'Comment=Web Browser',
          'Exec=/usr/bin/chromium --no-sandbox --disable-dev-shm-usage',
          'Icon=chromium',
          'Terminal=false',
          'StartupNotify=true',
          '',
        ].join('\n');
        fs.writeFileSync(`${desktopDir}/Browser.desktop`, browserDesktop, { encoding: 'utf8', mode: 0o755 });
        fs.writeFileSync(`${desktopDir}/Firefox.desktop`, browserDesktop.replace('Google Chrome (Chromium)', 'Internet (Web Browser)'), { encoding: 'utf8', mode: 0o755 });

        // Ensure browser wrappers in /usr/local/bin
        const chromeWrapper = '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage "$@"\n';
        fs.writeFileSync('/usr/local/bin/firefox', chromeWrapper, { encoding: 'utf8', mode: 0o755 });
        fs.writeFileSync('/usr/local/bin/firefox-esr', chromeWrapper, { encoding: 'utf8', mode: 0o755 });

        execSync(`chown -R "${username}:${username}" "${userHome}"`, { stdio: 'ignore' });

      const startwmContent = [
        '#!/bin/sh',
        'if test -r /etc/profile; then . /etc/profile; fi',
        'if test -r ~/.profile; then . ~/.profile; fi',
        'unset DBUS_SESSION_BUS_ADDRESS',
        'unset XDG_RUNTIME_DIR',
        'export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:$PATH"',
        'export LIBGL_ALWAYS_SOFTWARE=1',
        'export XDG_SESSION_TYPE=x11',
        'export XDG_CURRENT_DESKTOP=XFCE',
        'export DESKTOP_SESSION=xfce',
        'if [ -r ~/.xsession ]; then exec ~/.xsession; fi',
        'exec dbus-launch --exit-with-session startxfce4',
        '',
      ].join('\n');
      fs.writeFileSync('/etc/xrdp/startwm.sh', startwmContent, { encoding: 'utf8', mode: 0o755 });
    } catch (sessionErr) {
      serverLogger.warn('RDPService', `Session script configuration notice: ${sessionErr}`);
    }

    // 4. Ensure xrdp configuration, RSA keys, and TLS keys are ready for standard RDP clients
    try {
      try {
        execSync('adduser xrdp ssl-cert || true', { stdio: 'ignore' });
        if (fs.existsSync('/etc/ssl/private/ssl-cert-snakeoil.key')) {
          execSync('chmod 644 /etc/ssl/private/ssl-cert-snakeoil.key', { stdio: 'ignore' });
        }
        if (!fs.existsSync('/etc/xrdp/rsakeys.ini') && fs.existsSync('/usr/bin/xrdp-keygen')) {
          execSync('/usr/bin/xrdp-keygen xrdp auto || true', { stdio: 'ignore' });
        }
      } catch {
        // ignore
      }

      const xrdpIniPath = '/etc/xrdp/xrdp.ini';
      if (fs.existsSync(xrdpIniPath)) {
        let content = fs.readFileSync(xrdpIniPath, 'utf8');
        content = content.replace(/^port=.*/m, 'port=3389');
        if (!content.includes('[Windows7]')) {
          const win7Section = [
            '[Windows7]',
            'name=Windows 7 QEMU Display',
            'lib=libvnc.so',
            'ip=127.0.0.1',
            'port=5991',
            'username=na',
            'password=',
            '',
            '',
          ].join('\n');
          content = content.replace('[Xorg]', win7Section + '[Xorg]');
        }
        fs.writeFileSync(xrdpIniPath, content, 'utf8');
      }
      const sesmanIniPath = '/etc/xrdp/sesman.ini';
      if (fs.existsSync(sesmanIniPath)) {
        const sesmanContent = fs.readFileSync(sesmanIniPath, 'utf8');
        let updatedSesman = sesmanContent;
        if (/^AlwaysGroupCheck=.*/m.test(updatedSesman)) {
          updatedSesman = updatedSesman.replace(/^AlwaysGroupCheck=.*/m, 'AlwaysGroupCheck=false');
        }
        if (/^MaxSessions=.*/m.test(updatedSesman)) {
          updatedSesman = updatedSesman.replace(/^MaxSessions=.*/m, 'MaxSessions=50');
        }
        if (updatedSesman !== sesmanContent) {
          fs.writeFileSync(sesmanIniPath, updatedSesman, 'utf8');
        }
      }
      try {
        await vncBridgeManager.ensureBridge(5991);
      } catch {
        // ignore
      }
    } catch {
      // ignore
    }

    // 5. Start xrdp-sesman if not running
    try {
      execSync('pgrep -x xrdp-sesman', { stdio: 'ignore' });
    } catch {
      serverLogger.info('RDPService', 'Starting xrdp session manager daemon...');
      try {
        if (!fs.existsSync('/var/run/xrdp')) {
          fs.mkdirSync('/var/run/xrdp', { recursive: true });
        }
        execSync('chown xrdp:xrdp /var/run/xrdp 2>/dev/null || chmod 1777 /var/run/xrdp', { stdio: 'ignore' });
        // Remove stale pid file if process wasn't actually running
        if (fs.existsSync('/var/run/xrdp/xrdp-sesman.pid')) {
          fs.unlinkSync('/var/run/xrdp/xrdp-sesman.pid');
        }
        execSync('/usr/sbin/xrdp-sesman', { stdio: 'ignore' });
      } catch (err) {
        serverLogger.warn('RDPService', `xrdp-sesman start: ${err}`);
      }
    }

    // 6. Start xrdp if not running
    try {
      execSync('pgrep -x xrdp', { stdio: 'ignore' });
      this.isRunning = true;
    } catch {
      serverLogger.info('RDPService', 'Starting xrdp server on port 3389...');
      try {
        if (!fs.existsSync('/var/run/xrdp')) {
          fs.mkdirSync('/var/run/xrdp', { recursive: true });
        }
        execSync('chown xrdp:xrdp /var/run/xrdp 2>/dev/null || chmod 1777 /var/run/xrdp', { stdio: 'ignore' });
        if (fs.existsSync('/var/run/xrdp/xrdp.pid')) {
          fs.unlinkSync('/var/run/xrdp/xrdp.pid');
        }
        execSync('/usr/sbin/xrdp', { stdio: 'pipe' });
        this.isRunning = true;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        serverLogger.warn('RDPService', `xrdp service note: ${msg}`);
      }
    }

    // 7. Test RDP port and real X.224 Connection Confirm (0xD0) with bounded retry
    const check = await this.verifyRdpOnPort(3389, { timeoutMs: 2500, retries: 8, retryDelayMs: 500 });
    return check.connected && check.rdpNegotiated;
  }

  public async verifyRdpLocal(): Promise<RdpHealthResult> {
    return rdpHealthChecker.checkRdp('127.0.0.1', 3389, 3000);
  }

  public async verifyRdpOnPort(
    port = 3389,
    options?: { timeoutMs?: number; retries?: number; retryDelayMs?: number }
  ): Promise<RdpHealthResult> {
    const timeoutMs = options?.timeoutMs ?? 2500;
    const retries = Math.max(1, options?.retries ?? 4);
    const retryDelayMs = options?.retryDelayMs ?? 400;

    let lastResult: RdpHealthResult = {
      connected: false,
      latencyMs: 0,
      rdpNegotiated: false,
      statusMessage: 'RDP readiness probe has not run.',
    };

    for (let attempt = 1; attempt <= retries; attempt++) {
      lastResult = await rdpHealthChecker.checkRdp('127.0.0.1', port, timeoutMs);
      if (lastResult.connected && lastResult.rdpNegotiated) {
        return lastResult;
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, retryDelayMs));
      }
    }
    return lastResult;
  }

  public ensureWineRuntimeInstalled(): Promise<boolean> {
    if (this.wineInstallPromise) {
      return this.wineInstallPromise;
    }

    const isX64Host = process.arch === 'x64';
    const supports32BitElf = isX64Host && !isGvisorKernel() && canExecuteLinux32BitElf();
    const hasWineFonts = (() => {
      try {
        return fs.existsSync('/usr/share/wine/fonts') && fs.readdirSync('/usr/share/wine/fonts').length > 0;
      } catch {
        return false;
      }
    })();
    const missingWineRuntime =
      (!fs.existsSync('/usr/bin/wine') && !fs.existsSync('/usr/lib/wine/wine64')) ||
      !hasWineFonts ||
      !fs.existsSync('/usr/lib/x86_64-linux-gnu/dri/swrast_dri.so') ||
      (supports32BitElf &&
        (!fs.existsSync('/usr/lib/i386-linux-gnu/wine') ||
          !fs.existsSync('/usr/lib/i386-linux-gnu/libgnutls.so.30') ||
          !fs.existsSync('/usr/lib/i386-linux-gnu/dri/swrast_dri.so')));

    if (!missingWineRuntime) {
      return Promise.resolve(true);
    }

    const aptSourceArgs = resolveAptSourceOverrideArgs();
    const winePackages = Array.from(
      new Set([
        ...WINE_RUNTIME_PACKAGES,
        ...(supports32BitElf ? WINE_I386_PACKAGES : []),
      ])
    );

    const task = (async () => {
      serverLogger.info(
        'RDPService',
        `Installing Wine runtime (${winePackages.length} packages) in Stage 2 background...`
      );
      if (supports32BitElf) {
        try {
          const foreignArch = execSync('dpkg --print-foreign-architectures 2>/dev/null || true', {
            encoding: 'utf8',
            timeout: 5000,
          });
          if (!foreignArch.split(/\s+/).includes('i386')) {
            execSync('dpkg --add-architecture i386', { stdio: 'ignore', timeout: 10000 });
          }
        } catch {
          // ignore
        }
      }

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const brokenPackages = detectBrokenDpkgPackagesFromHost();
          const installCmd = buildResilientAptInstallCommand(winePackages, {
            brokenPackages,
            aptSourceArgs,
          });
          await this.runShellAsync(installCmd, 420000);
          serverLogger.info('RDPService', 'Stage 2 Wine runtime installed successfully.');
          try {
            const { vncDesktopService } = await import('./vncService');
            vncDesktopService.refreshActiveDesktopConfigs();
          } catch (refreshErr) {
            serverLogger.warn('RDPService', `Stage 2 desktop refresh notice: ${refreshErr}`);
          }
          return true;
        } catch (err) {
          serverLogger.warn('RDPService', `Stage 2 Wine install attempt ${attempt} notice: ${err}`);
        }
      }
      return fs.existsSync('/usr/bin/wine') || fs.existsSync('/usr/lib/wine/wine64');
    })();

    this.wineInstallPromise = task.finally(() => {
      if (this.wineInstallPromise === task) {
        this.wineInstallPromise = null;
      }
    });
    return this.wineInstallPromise;
  }

  public async waitForWineRuntime(timeoutMs = 120000): Promise<boolean> {
    if (!this.wineInstallPromise) {
      return fs.existsSync('/usr/bin/wine') || fs.existsSync('/usr/lib/wine/wine64');
    }
    try {
      return await Promise.race([
        this.wineInstallPromise,
        new Promise<boolean>((resolve) =>
          setTimeout(
            () => resolve(fs.existsSync('/usr/bin/wine') || fs.existsSync('/usr/lib/wine/wine64')),
            timeoutMs
          )
        ),
      ]);
    } catch {
      return fs.existsSync('/usr/bin/wine') || fs.existsSync('/usr/lib/wine/wine64');
    }
  }

  public async verifyAuthentication(): Promise<{ success: boolean; message: string }> {
    serverLogger.info('RDPService', `Verifying RDP authentication for ${this.currentUsername}...`);
    try {
      const cmd = `xvfb-run xfreerdp /v:127.0.0.1:3389 /u:"${this.currentUsername}" /p:"${this.currentPassword}" +auth-only /cert:ignore`;
      execSync(cmd, { stdio: 'pipe', timeout: 8000 });
      serverLogger.info('RDPService', `RDP authentication PASSED for user ${this.currentUsername}`);
      return { success: true, message: 'Authentication successful' };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      serverLogger.warn('RDPService', `RDP authentication test returned non-zero: ${msg}`);
      return { success: false, message: msg };
    }
  }
}

export const rdpServiceManager = new RdpServiceManager();
