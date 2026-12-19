import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  IpPoolService,
  IpPoolError,
  PROXYSCRAPE_API_URL,
  parseProxyonValue,
  parseProxyScrapeResponse,
  ipPoolService,
} from './ipPoolService';
import { vmManager } from './vmManager';
import { apiRouter } from './api';
import { vmProxyBridgeManager } from './vmProxyBridge';
import { FREE_PROXY_WARNING } from '../utils/networkWarnings';

const EXACT_PROXYSCRAPE_API =
  'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=text';

async function httpJson(
  baseUrl: string,
  method: string,
  route: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

describe('proxyon Backend Config, Exact ProxyScrape v4 Text API & Failover Tests', () => {
  const tempDirs: string[] = [];

  after(() => {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it('1. parseProxyonValue defaults missing/empty to "true", accepts "true"/"false", rejects invalid values', () => {
    assert.equal(parseProxyonValue(undefined), 'true');
    assert.equal(parseProxyonValue(null), 'true');
    assert.equal(parseProxyonValue(''), 'true');
    assert.equal(parseProxyonValue('   '), 'true');
    assert.equal(parseProxyonValue('true'), 'true');
    assert.equal(parseProxyonValue('TRUE'), 'true');
    assert.equal(parseProxyonValue('false'), 'false');
    assert.equal(parseProxyonValue('FALSE'), 'false');

    for (const bad of ['yes', 'no', '1', '0', '123', 123, true, false, {}]) {
      assert.throws(
        () => parseProxyonValue(bad),
        (err: unknown) => err instanceof IpPoolError && err.code === 'INVALID_PROXYON_VALUE' && err.statusCode === 400
      );
    }
  });

  it('2. Backend reads env proxyon/PROXYON first over network-config.json, defaults to "true", and fail-safe locks on invalid env values', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moon-proxyon-env-'));
    tempDirs.push(dir);
    const savedLower = process.env.proxyon;
    const savedUpper = process.env.PROXYON;

    try {
      delete process.env.proxyon;
      delete process.env.PROXYON;

      // Default when missing everywhere -> "true"
      const svcDefault = new IpPoolService({ dataDir: dir, allowPrivateGatewaysForTest: true });
      assert.equal(svcDefault.getProxyon(), 'true');
      assert.equal(svcDefault.getProxyonSource(), 'default');
      assert.equal(svcDefault.getProxyonConfigError(), null);

      // Persist "false" in network-config.json
      svcDefault.setProxyonValue('false');
      const svcFromFile = new IpPoolService({ dataDir: dir, allowPrivateGatewaysForTest: true });
      assert.equal(svcFromFile.getProxyon(), 'false');
      assert.equal(svcFromFile.getProxyonSource(), 'config_file');

      // process.env.PROXYON overrides network-config.json
      process.env.PROXYON = 'true';
      const svcEnvUpper = new IpPoolService({ dataDir: dir, allowPrivateGatewaysForTest: true });
      assert.equal(svcEnvUpper.getProxyon(), 'true');
      assert.equal(svcEnvUpper.getProxyonSource(), 'env');

      // lowercase process.env.proxyon overrides PROXYON and file
      process.env.proxyon = 'false';
      const svcEnvLower = new IpPoolService({ dataDir: dir, allowPrivateGatewaysForTest: true });
      assert.equal(svcEnvLower.getProxyon(), 'false');
      assert.equal(svcEnvLower.getProxyonSource(), 'env');

      // Invalid env value MUST NOT silently guess "true" -> fail-safe locks with configError
      process.env.proxyon = 'maybe';
      const svcInvalid = new IpPoolService({ dataDir: dir, allowPrivateGatewaysForTest: true });
      assert.equal(svcInvalid.getProxyon(), 'false');
      assert.equal(svcInvalid.getProxyonSource(), 'invalid_env_locked');
      assert.ok(svcInvalid.getProxyonConfigError()?.includes('maybe'));
      assert.throws(
        () => svcInvalid.assertProxyonEnabled('Test'),
        (err: unknown) => err instanceof IpPoolError && err.code === 'PROXYON_DISABLED' && err.statusCode === 403
      );
    } finally {
      if (savedLower === undefined) delete process.env.proxyon;
      else process.env.proxyon = savedLower;
      if (savedUpper === undefined) delete process.env.PROXYON;
      else process.env.PROXYON = savedUpper;
    }
  });

  it('3. parseProxyScrapeResponse parses exact protocol://IP:PORT text format and skips invalid/unsupported lines', () => {
    assert.equal(PROXYSCRAPE_API_URL, EXACT_PROXYSCRAPE_API);
    assert.equal(
      FREE_PROXY_WARNING.message,
      'ProxyScrape cung cấp danh sách proxy công khai miễn phí. Proxy có thể mất kết nối, chậm, bị chặn hoặc thay đổi bất cứ lúc nào. Bên vận hành proxy có thể ghi lại hoặc can thiệp traffic. Không sử dụng proxy công khai cho thông tin đăng nhập, mật khẩu, cookie, token hoặc dữ liệu nhạy cảm. Không cam kết tính riêng tư hay bảo mật tuyệt đối.'
    );

    const textPayload = [
      'http://198.51.100.10:8080',
      'socks5://203.0.113.25:1080',
      'https://198.51.100.15:443',
      'http://198.51.100.10:8080', // duplicate
      'invalid-line',
      'socks4://198.51.100.99:1080', // unsupported protocol format skipped
      'http://999.999.999.999:8080', // invalid IP skipped
      'http://198.51.100.20:99999', // invalid port skipped
    ].join('\n');

    const parsed = parseProxyScrapeResponse(textPayload, 'http');
    assert.equal(parsed.length, 3);
    assert.deepEqual(
      parsed.map((p) => `${p.protocol}://${p.ipAddress}:${p.port}`),
      ['http://198.51.100.10:8080', 'socks5://203.0.113.25:1080', 'https://198.51.100.15:443']
    );
  });

  it('4. proxyon=true: calls exact ProxyScrape v4 text API, parses protocol://IP:PORT, filters dead/Host IPs, and NEVER falls back to Host Egress', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moon-proxyon-scrape-'));
    tempDirs.push(dir);

    const hostEgressIp = '34.34.244.92';
    const fetchedUrls: string[] = [];

    const svc = new IpPoolService({
      dataDir: dir,
      proxyon: 'true',
      allowPrivateGatewaysForTest: true,
      fetchFn: (async (url: string | URL | Request) => {
        const u = String(url);
        fetchedUrls.push(u);
        if (u.startsWith(EXACT_PROXYSCRAPE_API)) {
          return new Response(
            [
              'http://198.51.100.21:8080', // live US
              'socks5://203.0.113.42:1080', // live SG
              'http://198.51.100.99:8080', // dead on live probe
              `http://${hostEgressIp}:8080`, // Host IP must never enter pool
              'not-a-proxy',
            ].join('\n'),
            { status: 200, headers: { 'Content-Type': 'text/plain' } }
          );
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch,
      probeOverride: async (upstream) => {
        if (upstream.protocol === 'direct-host') {
          return {
            reachable: true,
            outboundIp: hostEgressIp,
            countryCode: 'TW',
            countryName: 'Taiwan',
            region: 'Taipei',
            org: 'Google Cloud',
            latencyMs: 10,
            matchesExpectedIp: true,
            protocolTested: 'direct-host',
          };
        }
        if (upstream.ipAddress === '198.51.100.21') {
          return {
            reachable: true,
            outboundIp: '198.51.100.21',
            countryCode: 'US',
            countryName: 'United States',
            region: 'Ashburn',
            org: 'Proxy ISP',
            latencyMs: 42,
            matchesExpectedIp: true,
            protocolTested: upstream.protocol,
          };
        }
        if (upstream.ipAddress === '203.0.113.42') {
          return {
            reachable: true,
            outboundIp: '203.0.113.42',
            countryCode: 'SG',
            countryName: 'Singapore',
            region: 'Singapore',
            org: 'SG Proxy',
            latencyMs: 35,
            matchesExpectedIp: true,
            protocolTested: upstream.protocol,
          };
        }
        return {
          reachable: false,
          outboundIp: null,
          countryCode: null,
          countryName: null,
          region: null,
          org: null,
          latencyMs: 500,
          matchesExpectedIp: false,
          protocolTested: upstream.protocol,
          error: 'Connection refused',
        };
      },
    });

    await svc.syncHostEgressAndEnvProviders({ includeProxyScrape: true });
    assert.equal(fetchedUrls[0], EXACT_PROXYSCRAPE_API);

    const summary = svc.getRegistrySummary('203.0.113.200');
    assert.equal(summary.proxyon, 'true');
    assert.equal(summary.proxyScrapeApiUrl, EXACT_PROXYSCRAPE_API);
    assert.equal(summary.availableIps.length, 2);
    assert.equal(summary.availableIps.some((r) => r.ipAddress === '198.51.100.99'), false);
    assert.equal(summary.availableIps.some((r) => r.ipAddress === hostEgressIp), false);
    assert.equal(summary.hostEgress.ip, '34.34.xx.xx');

    // Allocate first proxy to VM, then simulate disconnect -> verify auto-failover switches to live replacement!
    const first = await svc.allocateIpForVm({
      vmId: 'vm-failover-test',
      userId: '203.0.113.200',
      clientPublicIp: '203.0.113.200',
      request: { mode: 'random', countryCode: 'US', protocol: 'http' },
    });
    assert.equal(first.assignedPublicIp, '198.51.100.21');

    // Now make 198.51.100.21 die while 203.0.113.42 stays alive
    svc.setProbeOverride(async (upstream) => {
      if (upstream.protocol === 'direct-host') {
        return {
          reachable: true,
          outboundIp: hostEgressIp,
          countryCode: 'TW',
          countryName: 'Taiwan',
          region: 'Taipei',
          org: 'Google Cloud',
          latencyMs: 10,
          matchesExpectedIp: true,
          protocolTested: 'direct-host',
        };
      }
      if (upstream.ipAddress === '203.0.113.42') {
        return {
          reachable: true,
          outboundIp: '203.0.113.42',
          countryCode: 'SG',
          countryName: 'Singapore',
          region: 'Singapore',
          org: 'SG Proxy',
          latencyMs: 28,
          matchesExpectedIp: true,
          protocolTested: upstream.protocol,
        };
      }
      return {
        reachable: false,
        outboundIp: null,
        countryCode: null,
        countryName: null,
        region: null,
        org: null,
        latencyMs: 500,
        matchesExpectedIp: false,
        protocolTested: upstream.protocol,
        error: 'Proxy disconnected',
      };
    });

    const verified = await svc.verifyLiveVmOutboundIp('vm-failover-test', {
      autoFailover: true,
      clientPublicIp: '203.0.113.200',
    });
    assert.equal(verified.verified, true);
    assert.equal(verified.failoverOccurred, true);
    assert.equal(verified.previousAssignedIp, '198.51.100.21');
    assert.equal(verified.assignedIp, '203.0.113.42');
    assert.equal(verified.outboundIp, '203.0.113.42');
    assert.equal(verified.matchesHostEgress, false);
    assert.ok(typeof verified.viaBridgePort === 'number' && verified.viaBridgePort > 0);
    assert.equal(vmProxyBridgeManager.getBridge('vm-failover-test')?.listenPort, verified.viaBridgePort);

    // Dead proxy must now be DISABLED in pool
    const afterSummary = svc.getRegistrySummary();
    const deadRec = afterSummary.allRecords.find((r) => r.ipAddress === '198.51.100.21');
    assert.equal(deadRec?.status, 'DISABLED');

    // No more available proxies -> another failover/allocation must throw 409 NO_AVAILABLE_DEDICATED_IP, never Host Egress
    await assert.rejects(
      () =>
        svc.allocateIpForVm({
          vmId: 'vm-test-empty',
          userId: '203.0.113.202',
          clientPublicIp: '203.0.113.202',
          request: { mode: 'random' },
        }),
      (err: unknown) =>
        err instanceof IpPoolError && err.code === 'NO_AVAILABLE_DEDICATED_IP' && err.statusCode === 409
    );

    await svc.releaseVmIp('vm-failover-test');
  });

  it('5. proxyon=false: zero ProxyScrape fetches, clears guest proxy env, blocks IP mutations with 403 PROXYON_DISABLED', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moon-proxyon-lock-'));
    tempDirs.push(dir);

    let proxyScrapeFetchCalled = 0;
    const svc = new IpPoolService({
      dataDir: dir,
      proxyon: 'false',
      allowPrivateGatewaysForTest: true,
      fetchFn: (async () => {
        proxyScrapeFetchCalled++;
        return new Response('http://198.51.100.50:8080', { status: 200 });
      }) as typeof fetch,
      probeOverride: async (upstream) => ({
        reachable: true,
        outboundIp: upstream.protocol === 'direct-host' ? '34.34.244.92' : upstream.ipAddress,
        countryCode: 'TW',
        countryName: 'Taiwan',
        region: 'Taipei',
        org: 'Host ISP',
        latencyMs: 8,
        matchesExpectedIp: true,
        protocolTested: upstream.protocol,
      }),
    });

    await svc.initialize();
    const scrapeRes = await svc.syncProxyScrapeProxies();
    assert.equal(scrapeRes.skippedBecauseLocked, true);
    assert.equal(proxyScrapeFetchCalled, 0);

    const summary = svc.getRegistrySummary();
    assert.equal(summary.proxyon, 'false');
    assert.equal(summary.ipModeLabel, 'IP Mode: Direct Host Egress');
    assert.deepEqual(summary.availableIps, []);
    assert.deepEqual(summary.allRecords, []);
    assert.equal(summary.hostEgress.ip, '34.34.xx.xx');
    assert.equal(svc.getGuestProxyEnvFileContent('vm-locked-1'), '');

    await assert.rejects(
      () =>
        svc.allocateIpForVm({
          vmId: 'vm-locked-1',
          userId: '203.0.113.10',
          clientPublicIp: '203.0.113.10',
          request: { mode: 'random' },
        }),
      (err: unknown) => err instanceof IpPoolError && err.code === 'PROXYON_DISABLED' && err.statusCode === 403
    );

    const assigned = await svc.allocateIpForVm({
      vmId: 'vm-locked-1',
      userId: '203.0.113.10',
      clientPublicIp: '203.0.113.10',
      request: { mode: 'direct_host_egress' },
    });
    assert.equal(assigned.selectionMode, 'direct_host_egress');
    assert.equal(assigned.status, 'DIRECT_HOST_EGRESS');
    assert.equal(assigned.hostEgressMasked, '34.34.xx.xx');
  });

  it('6. API endpoints make proxyon strictly READ-ONLY (403 PROXYON_CONFIG_READONLY), enforce proxyon=false locks, and preserve VM user files', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}/api/v1`;

    const originalProxyon = ipPoolService.getProxyon();
    const vmId = 'vm-moon-win-01';
    const homeDir = path.resolve(process.cwd(), 'data', 'homes', vmId);
    const sentinelFile = path.join(homeDir, '.proxyon-preserve-check.txt');
    const sentinelContent = 'user-data-preserved-across-proxyon-config';

    try {
      fs.mkdirSync(homeDir, { recursive: true });
      fs.writeFileSync(sentinelFile, sentinelContent, 'utf8');

      // GET /network/proxyon is read-only and exposes exact ProxyScrape API URL
      const getInit = await httpJson(baseUrl, 'GET', '/network/proxyon');
      assert.equal(getInit.status, 200);
      assert.equal(getInit.json.success, true);
      assert.equal(getInit.json.readOnly, true);
      assert.equal(getInit.json.proxyScrapeApiUrl, EXACT_PROXYSCRAPE_API);

      // Frontend CANNOT mutate proxyon via PUT or POST
      const putAttempt = await httpJson(baseUrl, 'PUT', '/network/proxyon', { proxyon: 'false' });
      assert.equal(putAttempt.status, 403);
      assert.equal(putAttempt.json.code, 'PROXYON_CONFIG_READONLY');

      const postAttempt = await httpJson(baseUrl, 'POST', '/network/proxyon', { proxyon: 'true' });
      assert.equal(postAttempt.status, 403);
      assert.equal(postAttempt.json.code, 'PROXYON_CONFIG_READONLY');

      // Backend switches to proxyon="false"
      await vmManager.setGlobalProxyon('false', { syncProxyScrape: false });
      assert.equal(vmProxyBridgeManager.getBridge(vmId), undefined);

      const poolLockedRes = await httpJson(baseUrl, 'GET', '/network/ip-pool');
      assert.equal(poolLockedRes.status, 200);
      assert.equal(poolLockedRes.json.proxyon, 'false');
      assert.equal(poolLockedRes.json.ipModeLabel, 'IP Mode: Direct Host Egress');
      assert.deepEqual(poolLockedRes.json.availableIps, []);
      assert.deepEqual(poolLockedRes.json.allRecords, []);

      const connLockedRes = await httpJson(baseUrl, 'GET', '/connection');
      assert.equal(connLockedRes.status, 200);
      assert.equal(connLockedRes.json.proxyon, 'false');
      assert.equal(connLockedRes.json.ipModeLabel, 'IP Mode: Direct Host Egress');

      const lockedCalls = [
        httpJson(baseUrl, 'POST', '/network/providers/sync', {}),
        httpJson(baseUrl, 'POST', '/network/ip-pool/import', { ipAddress: '198.51.100.88', port: 8080 }),
        httpJson(baseUrl, 'POST', '/network/use-my-ip/check', {}),
        httpJson(baseUrl, 'DELETE', '/network/ip-pool/non-existent-id'),
        httpJson(baseUrl, 'POST', `/vms/${vmId}/network/change`, { mode: 'random' }),
        httpJson(baseUrl, 'PATCH', `/vms/${vmId}/network`, { ipAddress: '198.51.100.88' }),
        httpJson(baseUrl, 'DELETE', `/vms/${vmId}/network`),
        httpJson(baseUrl, 'POST', `/vms/${vmId}/network/rollback`, {}),
        httpJson(baseUrl, 'POST', '/reload-ip', { vmId }),
        httpJson(baseUrl, 'POST', `/vms/${vmId}/reload-ip`, {}),
        httpJson(
          baseUrl,
          'POST',
          '/vms',
          {
            osId: 'debian-12',
            name: 'Blocked Proxy Create',
            networkIpConfig: { mode: 'random' },
          },
          { 'x-forwarded-for': '198.51.100.250' }
        ),
      ];
      const lockedResponses = await Promise.all(lockedCalls);
      for (const r of lockedResponses) {
        assert.equal(r.status, 403, `Expected 403 PROXYON_DISABLED, got ${r.status}: ${r.text}`);
        assert.equal(r.json?.code, 'PROXYON_DISABLED');
      }

      // Restore backend proxyon="true"
      await vmManager.setGlobalProxyon('true', { syncProxyScrape: false });
      assert.equal(fs.existsSync(sentinelFile), true);
      assert.equal(fs.readFileSync(sentinelFile, 'utf8'), sentinelContent);
    } finally {
      try {
        if (fs.existsSync(sentinelFile)) fs.unlinkSync(sentinelFile);
      } catch {
        // ignore
      }
      await vmManager.setGlobalProxyon(originalProxyon, { syncProxyScrape: false }).catch(() => null);
      vmProxyBridgeManager.stopAll();
      server.close();
      server.closeAllConnections?.();
    }
  });
});
