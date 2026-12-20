import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWineEnvVars,
  buildWineLauncherScript,
  isGvisorKernel,
  resolveWineExecutionConfig,
  resolveWinePrefixForVm,
} from './wineRuntime';

test('isGvisorKernel detects gVisor kernel strings cleanly', () => {
  assert.equal(isGvisorKernel('4.19.0-gvisor', ''), true);
  assert.equal(isGvisorKernel('6.1.0-18-amd64', 'Linux version 6.1.0-18-amd64'), false);
  assert.equal(isGvisorKernel('5.15.0', 'Linux version 4.19.0-gvisor'), true);
});

test('resolveWineExecutionConfig avoids 32-bit /usr/lib/wine/wine when 32-bit ELF is unsupported', () => {
  const existing = new Set([
    '/usr/bin/wine',
    '/usr/lib/wine/wine',
    '/usr/lib/wine/wine64',
    '/usr/lib/wine/wineserver64',
    '/usr/bin/wineserver',
  ]);
  const gvisorCfg = resolveWineExecutionConfig({
    existsFn: (p) => existing.has(p),
    supports32BitHostElf: false,
    gvisor: true,
  });
  assert.equal(gvisorCfg.available, true);
  assert.equal(gvisorCfg.mode, 'wine64-only');
  assert.equal(gvisorCfg.binary, '/usr/lib/wine/wine64');
  assert.equal(gvisorCfg.wineLoader, '/usr/lib/wine/wine64');
  assert.equal(gvisorCfg.wineServer, '/usr/lib/wine/wineserver64');

  const env = buildWineEnvVars({ PATH: '/usr/bin' }, gvisorCfg);
  assert.equal(env.WINELOADER, '/usr/lib/wine/wine64');
  assert.equal(env.WINESERVER, '/usr/lib/wine/wineserver64');
});

test('resolveWineExecutionConfig uses /usr/bin/wine when 32-bit Linux ELF works', () => {
  const existing = new Set([
    '/usr/bin/wine',
    '/usr/lib/wine/wine',
    '/usr/lib/wine/wine64',
    '/usr/bin/wineserver',
  ]);
  const standardCfg = resolveWineExecutionConfig({
    existsFn: (p) => existing.has(p),
    supports32BitHostElf: true,
    gvisor: false,
  });
  assert.equal(standardCfg.available, true);
  assert.equal(standardCfg.mode, 'wine32-64');
  assert.equal(standardCfg.binary, '/usr/bin/wine');
  assert.equal(standardCfg.supports32BitHostElf, true);
});

test('resolveWinePrefixForVm places VM prefixes under /var/tmp/moon-wine outside /app/applet', () => {
  assert.equal(resolveWinePrefixForVm('vm-moon-win-01'), '/var/tmp/moon-wine/vm-moon-win-01');
  assert.equal(
    resolveWinePrefixForVm(undefined, '/app/applet/data/homes/vm-debian-12-abc'),
    '/var/tmp/moon-wine/vm-debian-12-abc'
  );
  assert.equal(resolveWinePrefixForVm(undefined, '/home/Administrator'), '/home/Administrator/.wine');
});

test('buildWineLauncherScript includes MOON_WINE_LAUNCHER_V3..V10, .lnk support, legacy 403 detection, CDN preflight with auto-failover, core dump suppression, zero browser redirect, zero proxyon=false prompt, AeDebug suppression, PulseAudio discovery, and wineserver -w safety', () => {
  const script = buildWineLauncherScript();
  assert.match(script, /MOON_WINE_LAUNCHER_V3/);
  assert.match(script, /MOON_WINE_LAUNCHER_V4/);
  assert.match(script, /MOON_WINE_LAUNCHER_V5/);
  assert.match(script, /MOON_WINE_LAUNCHER_V6/);
  assert.match(script, /MOON_WINE_LAUNCHER_V7/);
  assert.match(script, /MOON_WINE_LAUNCHER_V8/);
  assert.match(script, /MOON_WINE_LAUNCHER_V9/);
  assert.match(script, /MOON_WINE_LAUNCHER_V10/);
  assert.match(script, /MOON_WINE_LAUNCHER_V11/);
  assert.match(script, /MOON_WINE_LAUNCHER_V12/);
  assert.match(script, /bcryptprimitives\.dll/);
  assert.match(script, /ProcessPrng/);
  assert.match(script, /SystemFunction036/);
  assert.match(script, /ProxyServer/);
  assert.match(script, /AppSettings\.xml/);
  assert.match(script, /_resolve_lnk/);
  assert.match(script, /_find_roblox_exe/);
  assert.match(script, /--max-time 0/);
  assert.doesNotMatch(script, /--max-time (6|7|28)\b/);
  assert.match(script, /\/network\/ensure-roblox/);
  assert.match(script, /ulimit -c 0/);
  assert.match(script, /\.moon-net\.env/);
  assert.match(script, /_check_roblox_cdn/);
  assert.match(script, /clientsettingscdn\.roblox\.com\/v2\/client-version\//);
  assert.match(script, /RobloxPlayerLauncher\.exe/);
  assert.match(script, /HttpQueryInfo\.\*Forbidden/);
  assert.match(script, /\*\.lnk\|\*\.LNK/);
  assert.match(script, /start \/unix "\$TARGET"/);
  assert.doesNotMatch(script, /\/usr\/local\/bin\/roblox/);
  assert.doesNotMatch(script, /chromium/i);
  assert.doesNotMatch(script, /www\.roblox\.com/i);
  assert.doesNotMatch(script, /xdg-open/i);
  assert.doesNotMatch(script, /proxyon=false/i);
  assert.match(script, /ShowCrashDialog/);
  assert.match(script, /AeDebug/);
  assert.match(script, /PULSE_SERVER/);
  assert.match(script, /\/var\/tmp\/moon-wine/);
  assert.match(script, /\/usr\/lib\/wine\/wine --version/);
  assert.match(script, /WINELOADER="\/usr\/lib\/wine\/wine64"/);
  assert.match(script, /wineserver64/);
  assert.match(script, /wineboot -u/);
  assert.match(script, /"\$WSRV" -w/);
});
