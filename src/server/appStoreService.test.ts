import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { appStoreService } from './appStoreService';

test('AppStoreService provides full catalog including Roblox', () => {
  const catalog = appStoreService.getCatalog();
  assert.ok(Array.isArray(catalog));
  assert.ok(catalog.length >= 5);

  const roblox = catalog.find((item) => item.id === 'roblox');
  assert.ok(roblox, 'Roblox must exist in catalog');
  assert.equal(roblox.name, 'Roblox Player');
  assert.equal(roblox.category, 'game');
  assert.equal(typeof roblox.isInstalled, 'boolean');
});

test('AppStoreService installs Roblox and creates Desktop shortcut', async () => {
  // Execute install for roblox
  const result = await appStoreService.installApp('roblox');
  assert.equal(result.success, true);
  assert.equal(result.appId, 'roblox');
  assert.ok(result.desktopFile);
  assert.ok(fs.existsSync(result.desktopFile));

  // Check if isAppInstalled returns true
  assert.equal(appStoreService.isAppInstalled('roblox'), true);

  // Check catalog shows isInstalled === true
  const catalog = appStoreService.getCatalog();
  const roblox = catalog.find((item) => item.id === 'roblox');
  assert.ok(roblox);
  assert.equal(roblox.isInstalled, true);

  // Verify Roblox launcher uses Wine directly with zero Chromium / web URL redirect
  const launcherPath = appStoreService.ensureRobloxLauncher();
  const launcherScript = fs.readFileSync(launcherPath, 'utf8');
  assert.match(launcherScript, /MOON_ROBLOX_WINE_V1/);
  assert.doesNotMatch(launcherScript, /chromium/i);
  assert.doesNotMatch(launcherScript, /roblox\.com/i);

  // Verify desktop shortcut never labels Roblox as Web / Cloud
  const shortcutContent = fs.readFileSync(result.desktopFile, 'utf8');
  assert.doesNotMatch(shortcutContent, /Web \/ Cloud/i);

  // Test uninstalling
  const uninst = appStoreService.uninstallApp('roblox');
  assert.equal(uninst.success, true);
  assert.equal(fs.existsSync(result.desktopFile), false);
  assert.equal(appStoreService.isAppInstalled('roblox'), false);
});

test('AppStoreService isolates app installations per vmId', async () => {
  const vmA = 'vm-app-iso-a';
  const vmB = 'vm-app-iso-b';
  const homeA = path.resolve(process.cwd(), 'data', 'homes', vmA);
  const homeB = path.resolve(process.cwd(), 'data', 'homes', vmB);
  try {
    const res = await appStoreService.installApp('vscode', vmA);
    assert.equal(res.success, true);
    assert.ok(res.desktopFile?.startsWith(homeA));
    assert.equal(fs.existsSync(res.desktopFile!), true);

    assert.equal(appStoreService.isAppInstalled('vscode', vmA), true);
    assert.equal(appStoreService.isAppInstalled('vscode', vmB), false);

    const catalogA = appStoreService.getCatalog(vmA);
    const catalogB = appStoreService.getCatalog(vmB);
    assert.equal(catalogA.find((c) => c.id === 'vscode')?.isInstalled, true);
    assert.equal(catalogB.find((c) => c.id === 'vscode')?.isInstalled, false);
    assert.ok(catalogA.find((c) => c.id === 'roblox')?.desktopFile?.startsWith(homeA));

    const uninst = appStoreService.uninstallApp('vscode', vmA);
    assert.equal(uninst.success, true);
    assert.equal(appStoreService.isAppInstalled('vscode', vmA), false);
  } finally {
    fs.rmSync(homeA, { recursive: true, force: true });
    fs.rmSync(homeB, { recursive: true, force: true });
  }
});

test('AppStoreService exposes Roblox Studio (Wine OpenGL) with clean launcher and zero web redirect', () => {
  const catalog = appStoreService.getCatalog();
  const studio = catalog.find((item) => item.id === 'roblox-studio');
  assert.ok(studio, 'roblox-studio must exist in catalog');
  assert.equal(studio.name, 'Roblox Studio (Wine)');
  assert.equal(studio.type, 'wine');
  assert.match(studio.description, /renderer=gl/i);
  assert.match(studio.description, /vinegar/i);

  const player = catalog.find((item) => item.id === 'roblox');
  assert.ok(player, 'roblox must exist in catalog');
  assert.match(player.description, /org\.vinegarhq\.Sober/);
  assert.match(player.executablePath || '', /RobloxPlayerInstaller\.exe$/);
  assert.doesNotMatch(player.executablePath || '', /RobloxPlayerLauncher\.exe/);

  const playerLauncherPath = appStoreService.ensureRobloxLauncher();
  const playerLauncherScript = fs.readFileSync(playerLauncherPath, 'utf8');
  assert.match(playerLauncherScript, /RobloxPlayerInstaller\.exe/);
  assert.match(playerLauncherScript, /403 Forbidden/);

  const serviceSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/appStoreService.ts'), 'utf8');
  assert.doesNotMatch(serviceSource, /MZ-ROBLOX-LAUNCHER-BINARY-PLACEHOLDER/);
  assert.doesNotMatch(serviceSource, /STEAM-LAUNCHER-PLACEHOLDER/);
  assert.doesNotMatch(serviceSource, /setup\.rbxcdn\.com\/RobloxPlayerLauncher\.exe/);

  const launcherPath = appStoreService.ensureRobloxStudioLauncher();
  const launcherScript = fs.readFileSync(launcherPath, 'utf8');
  assert.match(launcherScript, /MOON_ROBLOX_STUDIO_WINE_V1/);
  assert.match(launcherScript, /RobloxStudioBeta\.exe/);
  assert.match(launcherScript, /RobloxStudioInstaller\.exe/);
  assert.doesNotMatch(launcherScript, /chromium/i);
  assert.doesNotMatch(launcherScript, /roblox\.com/i);
});

test('AppStoreService includes Sober and full desktop suite using official extracted PNG icons with zero hand-drawn Roblox SVGs', () => {
  const catalog = appStoreService.getCatalog();
  for (const requiredId of ['sober', 'gimp', 'libreoffice', 'inkscape', 'audacity', 'qbittorrent', 'filezilla', 'evince']) {
    assert.ok(catalog.some((item) => item.id === requiredId), `${requiredId} must exist in catalog`);
  }

  const robloxIconPath = appStoreService.ensureRobloxIcon();
  const studioIconPath = appStoreService.ensureRobloxStudioIcon();
  assert.match(robloxIconPath, /roblox\.png$/);
  assert.match(studioIconPath, /roblox-studio\.png$/);
  assert.equal(fs.existsSync(robloxIconPath), true);
  assert.equal(fs.existsSync(studioIconPath), true);

  const serviceSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/appStoreService.ts'), 'utf8');
  const uiSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AppGameStore.tsx'), 'utf8');
  assert.doesNotMatch(serviceSource, /proxyon=false/i);
  assert.doesNotMatch(serviceSource, /--max-time (45|60)/);
  assert.match(serviceSource, /MOON_SOBER_V2/);
  assert.match(serviceSource, /downloadFileNoTimeout/);
  assert.doesNotMatch(uiSource, /proxyon=false/i);
  assert.doesNotMatch(serviceSource, /<svg[\s\S]{0,200}(#E2231A|#00A2FF)/i);
  assert.doesNotMatch(uiSource, /<svg[\s\S]{0,200}(#E2231A|#00A2FF)/i);
  assert.match(uiSource, /\/assets\/icons\/roblox\.png/);
  assert.match(uiSource, /\/assets\/icons\/roblox-studio\.png/);
});

test('AppStoreService includes 12 additional Debian 12 native games and safe .deb URL validation', async () => {
  const { validateDebDownloadUrl } = await import('./fileTransfer');
  const { verifyLinuxShadowPassword } = await import('./rdpService');

  const catalog = appStoreService.getCatalog();
  const extraIds = [
    'supertux',
    'teeworlds',
    'hedgewars',
    'openttd',
    'wesnoth',
    'warzone2100',
    'retroarch',
    'neverball',
    'extremetuxracer',
    'chromium-bsu',
    'frozen-bubble',
    'gnome-mines',
    'freeciv',
    'endless-sky',
    'openarena',
    'flare-game',
    'xmoto',
    'torcs',
    'armagetronad',
    'megaglest',
    'bzflag',
    'scorched3d',
    'pingus',
    'crawl-tiles',
    'quadrapassel',
    'gnome-mahjongg',
    '2048-qt',
    'aisleriot',
  ];
  for (const id of extraIds) {
    assert.ok(catalog.some((item) => item.id === id && item.category === 'game'), `${id} must exist as game`);
  }

  assert.equal(validateDebDownloadUrl('https://example.com/releases/mygame_amd64.deb').valid, true);
  assert.equal(validateDebDownloadUrl('http://127.0.0.1:8080/evil.deb').valid, false);
  assert.equal(validateDebDownloadUrl('http://localhost/evil.deb').valid, false);
  assert.equal(validateDebDownloadUrl('http://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateDebDownloadUrl('http://10.0.0.5/internal.deb').valid, false);
  assert.equal(validateDebDownloadUrl('file:///etc/passwd').valid, false);

  assert.equal(verifyLinuxShadowPassword('invalid;user', 'pass'), false);
  assert.equal(verifyLinuxShadowPassword('Administrator', ''), false);
});

test('AppStoreService resolves /usr/games binaries, fails honestly when uninstalled, and Dockerfile does not pre-install games', async () => {
  if (fs.existsSync('/usr/games/2048-qt')) {
    assert.equal(appStoreService.resolveExecutablePath(['2048-qt']), '/usr/games/2048-qt');
  }

  if (!fs.existsSync('/usr/games/supertux2') && !fs.existsSync('/usr/bin/supertux2')) {
    const launchRes = await appStoreService.launchApp('supertux', 'vm-test-missing');
    assert.equal(launchRes.success, false);
    assert.match(launchRes.message, /Cài đặt/);
  }

  const dockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /PATH="[^"]*\/usr\/games[^"]*"/);
  for (const pkg of ['minetest', 'supertuxkart', 'prboom-plus', 'freedoom', 'inkscape', 'audacity', 'qbittorrent', 'filezilla', 'evince', 'vlc', 'telegram-desktop']) {
    assert.doesNotMatch(dockerfile, new RegExp(`^\\s*${pkg}\\s*\\\\$`, 'm'), `Dockerfile must not auto-install ${pkg}`);
  }

  const serviceSource = fs.readFileSync(path.resolve(process.cwd(), 'src/server/appStoreService.ts'), 'utf8');
  assert.match(serviceSource, /LIBGL_ALWAYS_SOFTWARE/);
  const installStart = serviceSource.indexOf('public async installApp(');
  const installEnd = serviceSource.indexOf('private async installDebianGamePackage(', installStart);
  const installBody = serviceSource.slice(installStart, installEnd);
  assert.doesNotMatch(installBody, /apt-get[\s\S]{0,200}2>\/dev\/null\s*\|\|\s*true/);
});
