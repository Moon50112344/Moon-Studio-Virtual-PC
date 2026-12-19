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

