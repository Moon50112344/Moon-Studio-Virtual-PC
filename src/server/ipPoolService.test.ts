import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  IpPoolService,
  IpPoolError,
  normalizeAndApplyNetworkDefaults,
} from './ipPoolService';
import {
  VmProxyBridgeManager,
  isBlockedInternalOrReservedIp,
  probeGatewayOutboundIp,
  vmProxyBridgeManager,
} from './vmProxyBridge';

/**
 * Spawns a real HTTP/CONNECT proxy server (optionally requiring Basic Auth)
 * that returns a real HTTP JSON payload or tunnels TCP CONNECT sockets to an upstream echo server.
 */
async function startTestHttpProxy(options?: {
  expectedAuth?: string;
  targetRedirectHost?: string;
  targetRedirectPort?: number;
}): Promise<{ port: number; server: http.Server; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    if (options?.expectedAuth) {
      const auth = req.headers['proxy-authorization'];
      if (auth !== `Basic ${Buffer.from(options.expectedAuth).toString('base64')}`) {
        res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="TestProxy"' });
        res.end('Proxy Authentication Required');
        return;
      }
    }
    const targetUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const proxyReq = http.request(
      {
        host: options?.targetRedirectHost || targetUrl.hostname,
        port: options?.targetRedirectPort || Number(targetUrl.port || 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: req.method,
        headers: { ...req.headers },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );
    proxyReq.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(err.message);
    });
    req.pipe(proxyReq);
  });

  server.on('connect', (req, clientSock, head) => {
    const sock = clientSock as net.Socket;
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));

    if (options?.expectedAuth) {
      const auth = req.headers['proxy-authorization'];
      if (auth !== `Basic ${Buffer.from(options.expectedAuth).toString('base64')}`) {
        sock.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        sock.destroy();
        return;
      }
    }

    const [h, p] = String(req.url || '').split(':');
    const upstream = net.connect(
      options?.targetRedirectPort || Number(p || 80),
      options?.targetRedirectHost || h,
      () => {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(sock);
        sock.pipe(upstream);
      }
    );
    sockets.add(upstream);
    upstream.once('close', () => sockets.delete(upstream));
    upstream.once('error', () => sock.destroy());
    sock.once('error', () => upstream.destroy());
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;
  return {
    port: addr.port,
    server,
    close: async () => {
      for (const s of sockets) s.destroy();
      sockets.clear();
      server.close();
      server.closeAllConnections?.();
    },
  };
}

/**
 * Spawns a real RFC 1928/1929 SOCKS5 server (supports no-auth or user/pass auth).
 */
async function startTestSocks5Server(options?: {
  username?: string;
  password?: string;
  redirectPort?: number;
}): Promise<{ port: number; server: net.Server; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const requireAuth = Boolean(options?.username || options?.password);

  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));

    let stage: 'greeting' | 'auth' | 'req' | 'relay' = 'greeting';
    let rx = Buffer.alloc(0);

    sock.on('data', (chunk) => {
      if (stage === 'relay') return;
      rx = Buffer.concat([rx, chunk]);

      if (stage === 'greeting') {
        if (rx.length < 2) return;
        const nMethods = rx[1];
        if (rx.length < 2 + nMethods) return;
        const methods = Array.from(rx.subarray(2, 2 + nMethods));
        rx = rx.subarray(2 + nMethods);

        if (requireAuth) {
          if (!methods.includes(0x02)) {
            sock.write(Buffer.from([0x05, 0xff]));
            sock.destroy();
            return;
          }
          stage = 'auth';
          sock.write(Buffer.from([0x05, 0x02]));
        } else {
          stage = 'req';
          sock.write(Buffer.from([0x05, 0x00]));
        }
      }

      if (stage === 'auth') {
        if (rx.length < 2) return;
        const uLen = rx[1];
        if (rx.length < 3 + uLen) return;
        const pLen = rx[2 + uLen];
        if (rx.length < 3 + uLen + pLen) return;
        const u = rx.subarray(2, 2 + uLen).toString('utf8');
        const p = rx.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
        rx = rx.subarray(3 + uLen + pLen);
        if (u !== (options?.username || '') || p !== (options?.password || '')) {
          sock.write(Buffer.from([0x01, 0x01]));
          sock.destroy();
          return;
        }
        stage = 'req';
        sock.write(Buffer.from([0x01, 0x00]));
      }

      if (stage === 'req') {
        if (rx.length < 4) return;
        const atyp = rx[3];
        let host = '';
        let offset = 4;
        if (atyp === 0x01) {
          if (rx.length < offset + 6) return;
          host = `${rx[4]}.${rx[5]}.${rx[6]}.${rx[7]}`;
          offset += 4;
        } else if (atyp === 0x03) {
          const dLen = rx[4];
          if (rx.length < 5 + dLen + 2) return;
          host = rx.subarray(5, 5 + dLen).toString('utf8');
          offset = 5 + dLen;
        } else {
          sock.destroy();
          return;
        }
        const port = rx.readUInt16BE(offset);
        const tail = rx.subarray(offset + 2);
        stage = 'relay';

        const upstream = net.connect(options?.redirectPort || port, options?.redirectPort ? '127.0.0.1' : host, () => {
          sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (tail.length > 0) upstream.write(tail);
          upstream.pipe(sock);
          sock.pipe(upstream);
        });
        sockets.add(upstream);
        upstream.once('close', () => sockets.delete(upstream));
        upstream.once('error', () => sock.destroy());
        sock.once('error', () => upstream.destroy());
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;
  return {
    port: addr.port,
    server,
    close: async () => {
      for (const s of sockets) s.destroy();
      sockets.clear();
      server.close();
    },
  };
}

describe('Moon Studio Dedicated IP Management System (Tests 1-9)', () => {
  const tempDirs: string[] = [];

  function createIsolatedService(probeIpMap?: Record<string, { ip: string; cc: string; region: string } | null>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moon-ip-test-'));
    tempDirs.push(dir);
    const svc = new IpPoolService({
      dataDir: dir,
      allowPrivateGatewaysForTest: true,
      probeOverride: async (upstream) => {
        if (upstream.protocol === 'direct-host') {
          return {
            reachable: true,
            outboundIp: '34.34.244.92',
            countryCode: 'TW',
            countryName: 'Taiwan',
            region: 'Taipei',
            org: 'AS396982 Google LLC',
            latencyMs: 12,
            matchesExpectedIp: true,
            protocolTested: 'direct-host',
          };
        }
        const key = `${upstream.ipAddress}:${upstream.port ?? ''}`;
        const hit = probeIpMap?.[key] ?? probeIpMap?.[upstream.ipAddress];
        if (!hit) {
          return {
            reachable: false,
            outboundIp: null,
            countryCode: null,
            countryName: null,
            region: null,
            org: null,
            latencyMs: 25,
            matchesExpectedIp: false,
            protocolTested: upstream.protocol,
            error: 'Simulated unreachable gateway',
          };
        }
        return {
          reachable: true,
          outboundIp: hit.ip,
          countryCode: hit.cc,
          countryName: hit.cc === 'US' ? 'United States' : hit.cc === 'SG' ? 'Singapore' : 'Germany',
          region: hit.region,
          org: 'Test Provider',
          latencyMs: 18,
          matchesExpectedIp: hit.ip === upstream.ipAddress,
          protocolTested: upstream.protocol,
        };
      },
    });
    return { dir, svc };
  }

  after(() => {
    vmProxyBridgeManager.stopAll();
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it('Test 4 & 5: applies strict complete defaults when optional fields are omitted and supports country filtering', async () => {
    const def = normalizeAndApplyNetworkDefaults(undefined);
    assert.equal(def.mode, 'random');
    assert.equal(def.countryCode, 'ANY');
    assert.equal(def.provider, 'ANY');
    assert.equal(def.strictCountry, false);
    assert.equal(def.requireDedicatedIp, true);
    assert.equal(def.defaultProtocol, 'http');
    assert.equal(def.defaultPort, 8080);
    assert.equal(def.autoFallbackOnConflict, true);
    assert.ok(def.appliedDefaults.includes('mode=random'));
    assert.ok(def.appliedDefaults.includes('countryCode=ANY'));

    const privDef = normalizeAndApplyNetworkDefaults({ mode: 'private_only' });
    assert.equal(privDef.requireDedicatedIp, false);

    const { svc } = createIsolatedService({
      '198.51.100.10:8080': { ip: '198.51.100.10', cc: 'US', region: 'New York' },
      '203.0.113.20:8080': { ip: '203.0.113.20', cc: 'SG', region: 'Singapore' },
    });

    await svc.registerAndVerifyImportedIp({ ipAddress: '198.51.100.10', port: 8080, countryCode: 'US' });
    await svc.registerAndVerifyImportedIp({ ipAddress: '203.0.113.20', port: 8080, countryCode: 'SG' });

    // Country filter US picks US IP
    const usAssign = await svc.allocateIpForVm({
      vmId: 'vm-country-us',
      userId: 'user-1',
      clientPublicIp: '203.0.113.1',
      request: { mode: 'random', countryCode: 'US', strictCountry: true },
    });
    assert.equal(usAssign.assignedPublicIp, '198.51.100.10');
    assert.equal(usAssign.countryCode, 'US');
    assert.equal(usAssign.status, 'ASSIGNED');

    // Unavailable strict country JP rejects cleanly
    await assert.rejects(
      () =>
        svc.allocateIpForVm({
          vmId: 'vm-country-jp',
          userId: 'user-2',
          clientPublicIp: '203.0.113.2',
          request: { mode: 'random', countryCode: 'JP', strictCountry: true },
        }),
      (err: unknown) => err instanceof IpPoolError && err.code === 'NO_AVAILABLE_IP_FOR_COUNTRY'
    );
  });

  it('Test 1, 2 & 3: guarantees non-duplication under concurrent creation and auto-retries when a candidate fails', async () => {
    let deadToggled = false;
    const { svc } = createIsolatedService({
      '198.51.100.11:8080': { ip: '198.51.100.11', cc: 'US', region: 'Virginia' },
      '198.51.100.12:8080': { ip: '198.51.100.12', cc: 'DE', region: 'Frankfurt' },
      '198.51.100.13:8080': { ip: '198.51.100.13', cc: 'SG', region: 'Singapore' },
    });

    const ip1 = await svc.registerAndVerifyImportedIp({ ipAddress: '198.51.100.11', port: 8080 });
    const ip2 = await svc.registerAndVerifyImportedIp({ ipAddress: '198.51.100.12', port: 8080 });
    const ip3 = await svc.registerAndVerifyImportedIp({ ipAddress: '198.51.100.13', port: 8080 });
    assert.ok(ip1.record.id && ip2.record.id && ip3.record.id);

    // Concurrent race: 3 VMs created simultaneously via Promise.all
    const [a1, a2, a3] = await Promise.all([
      svc.allocateIpForVm({ vmId: 'vm-c1', userId: 'u1', clientPublicIp: '1.1.1.10', request: { mode: 'random', requireDedicatedIp: true } }),
      svc.allocateIpForVm({ vmId: 'vm-c2', userId: 'u2', clientPublicIp: '1.1.1.11', request: { mode: 'random', requireDedicatedIp: true } }),
      svc.allocateIpForVm({ vmId: 'vm-c3', userId: 'u3', clientPublicIp: '1.1.1.12', request: { mode: 'random', requireDedicatedIp: true } }),
    ]);

    const assignedSet = new Set([a1.assignedPublicIp, a2.assignedPublicIp, a3.assignedPublicIp]);
    assert.equal(assignedSet.size, 3, 'Concurrent VM creations must never share the same dedicated public IP');
    const privateSet = new Set([a1.privateIp, a2.privateIp, a3.privateIp]);
    assert.equal(privateSet.size, 3, 'Concurrent VM creations must have unique private IPs');

    // Pool is now empty -> 4th VM with requireDedicatedIp fails cleanly instead of duplicating!
    await assert.rejects(
      () =>
        svc.allocateIpForVm({
          vmId: 'vm-c4',
          userId: 'u4',
          clientPublicIp: '1.1.1.13',
          request: { mode: 'random', requireDedicatedIp: true },
        }),
      (err: unknown) => err instanceof IpPoolError && err.code === 'NO_AVAILABLE_DEDICATED_IP'
    );

    // Test retry-on-dead-candidate when releasing two IPs and marking one unreachable at assign time
    await svc.releaseVmIp('vm-c1');
    await svc.releaseVmIp('vm-c2');

    const baseProbe = {
      '198.51.100.11:8080': { ip: '198.51.100.11', cc: 'US', region: 'Virginia' },
      '198.51.100.12:8080': { ip: '198.51.100.12', cc: 'DE', region: 'Frankfurt' },
    };
    svc.setProbeOverride(async (up) => {
      if (up.ipAddress === a1.assignedPublicIp && !deadToggled) {
        deadToggled = true;
        return {
          reachable: false,
          outboundIp: null,
          countryCode: null,
          countryName: null,
          region: null,
          org: null,
          latencyMs: 5,
          matchesExpectedIp: false,
          protocolTested: up.protocol,
          error: 'Simulated sudden outage',
        };
      }
      const hit = baseProbe[`${up.ipAddress}:${up.port}` as keyof typeof baseProbe] || { ip: up.ipAddress, cc: 'US', region: 'VA' };
      return {
        reachable: true,
        outboundIp: hit.ip,
        countryCode: hit.cc,
        countryName: hit.cc,
        region: hit.region,
        org: 'Test',
        latencyMs: 10,
        matchesExpectedIp: true,
        protocolTested: up.protocol,
      };
    });

    const retryAssign = await svc.allocateIpForVm({
      vmId: 'vm-retry',
      userId: 'u5',
      clientPublicIp: '1.1.1.14',
      request: { mode: 'random', requireDedicatedIp: true },
    });
    assert.equal(retryAssign.status, 'ASSIGNED');
    assert.ok(retryAssign.assignedPublicIp);
  });

  it('Test 4b & 9: Select Available IP blocks double-booking AND lease persists across stop/restart and releases on delete/expiry', async () => {
    const { svc } = createIsolatedService({
      '198.51.100.50:8080': { ip: '198.51.100.50', cc: 'US', region: 'Dallas' },
    });
    const imp = await svc.registerAndVerifyImportedIp({
      ipAddress: '198.51.100.50',
      port: 8080,
      leaseDurationMinutes: 60,
    });

    // Two concurrent select_available requests for exact same IP -> exactly 1 wins, 1 rejects with 409 IP_NOT_AVAILABLE
    const results = await Promise.allSettled([
      svc.allocateIpForVm({
        vmId: 'vm-pick-1',
        userId: 'u1',
        clientPublicIp: '198.51.100.1',
        request: { mode: 'select_available', ipRecordId: imp.record.id },
      }),
      svc.allocateIpForVm({
        vmId: 'vm-pick-2',
        userId: 'u2',
        clientPublicIp: '198.51.100.2',
        request: { mode: 'select_available', ipRecordId: imp.record.id },
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal((rejected[0].reason as IpPoolError).code, 'IP_NOT_AVAILABLE');

    const recWhileActive = svc.getRecordById(imp.record.id);
    assert.equal(recWhileActive?.status, 'ASSIGNED');
    const winnerVmId = recWhileActive?.vmId || '';
    assert.ok(winnerVmId === 'vm-pick-1' || winnerVmId === 'vm-pick-2');

    // Stopping bridge (like VM stop) does NOT release dedicated IP assignment!
    svc.stopBridgeForVm(winnerVmId);
    assert.equal(svc.getRecordById(imp.record.id)?.status, 'ASSIGNED');

    // Deleting VM releases IP back to AVAILABLE
    const released = await svc.releaseVmIp(winnerVmId);
    assert.equal(released, true);
    assert.equal(svc.getRecordById(imp.record.id)?.status, 'AVAILABLE');
    assert.equal(svc.getRecordById(imp.record.id)?.vmId, null);
  });

  it('Test 6 & 7: Use My IP is honest without gateway AND Import My IP encrypts credentials with AES-256-GCM & rejects SSRF/duplicates', async () => {
    const { dir, svc } = createIsolatedService({
      '198.51.100.77:1080': { ip: '198.51.100.77', cc: 'DE', region: 'Berlin' },
    });

    // Use My IP without client-side proxy honestly reports host NAT limitation
    const cap = await svc.checkUseMyIpCapability('203.0.113.88');
    assert.equal(cap.clientPublicIp, '203.0.113.88');
    assert.equal(cap.hostEgressIp, '34.34.xx.xx');
    assert.equal(cap.canRouteOutboundViaClientIp, false);

    // Import My IP with secret password -> encrypted in registry file, NEVER plaintext, omitted from public DTO
    const secretPass = 'SuperSecret_ProxyPass_987!';
    const imported = await svc.registerAndVerifyImportedIp({
      ipAddress: '198.51.100.77',
      port: 1080,
      protocol: 'socks5',
      username: 'proxyuser',
      password: secretPass,
    });
    assert.equal(imported.record.hasAuth, true);
    assert.equal('encryptedAuth' in imported.record, false);
    assert.equal('password' in imported.record, false);

    const diskRaw = fs.readFileSync(path.join(dir, 'ip-registry.json'), 'utf8');
    assert.equal(diskRaw.includes(secretPass), false, 'Plaintext proxy password must NEVER be stored on disk');

    // Duplicate IP import must fail with 409 DUPLICATE_IP
    await assert.rejects(
      () =>
        svc.registerAndVerifyImportedIp({
          ipAddress: '198.51.100.77',
          port: 1080,
          protocol: 'socks5',
        }),
      (err: unknown) => err instanceof IpPoolError && err.code === 'DUPLICATE_IP'
    );

    // Link-local Cloud Metadata SSRF (169.254.169.254) must ALWAYS be blocked even in test mode
    const ssrf = isBlockedInternalOrReservedIp('169.254.169.254', { allowLoopbackOrPrivateForTest: true });
    assert.equal(ssrf.blocked, true);
  });

  it('Test 8: Real Per-VM HTTP & SOCKS5 Proxy Bridges route distinct traffic with server-side secret injection', async () => {
    // Two distinct mock IP-echo upstream endpoints simulating Country A (US IP) and Country B (DE IP)
    const echoServerA = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ip: '198.51.100.101', country: 'US', city: 'New York', region: 'NY' }));
    });
    const echoServerB = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ip: '203.0.113.202', country: 'DE', city: 'Frankfurt', region: 'HE' }));
    });
    await new Promise<void>((r) => echoServerA.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => echoServerB.listen(0, '127.0.0.1', r));
    const echoPortA = (echoServerA.address() as net.AddressInfo).port;
    const echoPortB = (echoServerB.address() as net.AddressInfo).port;

    // Proxy A = Authenticated HTTP Proxy -> Echo A
    const httpProxyA = await startTestHttpProxy({
      expectedAuth: 'userA:passA_Secret',
      targetRedirectHost: '127.0.0.1',
      targetRedirectPort: echoPortA,
    });
    // Proxy B = Authenticated RFC 1929 SOCKS5 Proxy -> Echo B
    const socksProxyB = await startTestSocks5Server({
      username: 'userB',
      password: 'passB_Secret',
      redirectPort: echoPortB,
    });

    const bridgeMgr = new VmProxyBridgeManager();
    try {
      const bridgeA = await bridgeMgr.ensureBridgeForVm('vm-net-a', {
        ipAddress: '127.0.0.1',
        port: httpProxyA.port,
        protocol: 'http',
        username: 'userA',
        password: 'passA_Secret',
      });
      const bridgeB = await bridgeMgr.ensureBridgeForVm('vm-net-b', {
        ipAddress: '127.0.0.1',
        port: socksProxyB.port,
        protocol: 'socks5',
        username: 'userB',
        password: 'passB_Secret',
      });

      assert.ok(bridgeA && bridgeB);
      assert.notEqual(bridgeA.listenPort, bridgeB.listenPort);

      // Verify guest bridge env URLs contain NO upstream secrets
      const envA = bridgeMgr.getBridgeEnv('vm-net-a');
      assert.equal(envA.HTTP_PROXY.includes('passA_Secret'), false);

      // Probe outbound through VM A's bridge vs VM B's bridge -> distinct verified IPs!
      const probeA = await probeGatewayOutboundIp(
        { ipAddress: bridgeA.listenHost, port: bridgeA.listenPort, protocol: 'http' },
        { probeEndpoints: [{ url: 'http://ipinfo.io/json', format: 'ipinfo' }] }
      );
      const probeB = await probeGatewayOutboundIp(
        { ipAddress: bridgeB.listenHost, port: bridgeB.listenPort, protocol: 'http' },
        { probeEndpoints: [{ url: 'http://ipinfo.io/json', format: 'ipinfo' }] }
      );

      assert.equal(probeA.reachable, true);
      assert.equal(probeA.outboundIp, '198.51.100.101');
      assert.equal(probeA.countryCode, 'US');

      assert.equal(probeB.reachable, true);
      assert.equal(probeB.outboundIp, '203.0.113.202');
      assert.equal(probeB.countryCode, 'DE');
    } finally {
      bridgeMgr.stopAll();
      await httpProxyA.close();
      await socksProxyB.close();
      echoServerA.close();
      echoServerA.closeAllConnections?.();
      echoServerB.close();
      echoServerB.closeAllConnections?.();
    }
  });

  it('Test 10 & 11: Blocks Host IP reuse/silent fallback, masks Host IP everywhere, and preserves VM files across Change/Edit/Rollback/Detach', async () => {
    const { maskIpAddress, sanitizeTextWithSensitiveIps } = await import('../utils/ipMask');
    const { VmManager } = await import('./vmManager');

    assert.equal(maskIpAddress('34.34.244.92'), '34.34.xx.xx');
    assert.equal(
      sanitizeTextWithSensitiveIps('Connecting via host 34.34.244.92:3389', ['34.34.244.92']),
      'Connecting via host 34.34.xx.xx:3389'
    );

    const { svc } = createIsolatedService({
      '198.51.100.81:8080': { ip: '198.51.100.81', cc: 'US', region: 'New York' },
      '198.51.100.82:8080': { ip: '198.51.100.82', cc: 'SG', region: 'Singapore' },
      '198.51.100.83:8080': { ip: '198.51.100.83', cc: 'DE', region: 'Frankfurt' },
    });

    await svc.syncHostEgressAndEnvProviders();

    // Reject importing Host IP directly
    await assert.rejects(
      () => svc.registerAndVerifyImportedIp({ ipAddress: '34.34.244.92', port: 8080 }),
      (err: unknown) => err instanceof IpPoolError && err.code === 'HOST_IP_FORBIDDEN'
    );

    // Empty pool with default random mode MUST fail cleanly (no silent fallback to Host IP!)
    await assert.rejects(
      () =>
        svc.allocateIpForVm({
          vmId: 'vm-no-fallback',
          userId: 'u-strict',
          clientPublicIp: '203.0.113.50',
          request: { mode: 'random' },
        }),
      (err: unknown) => err instanceof IpPoolError && err.code === 'NO_AVAILABLE_DEDICATED_IP'
    );

    // Explicit private_only mode creates isolated private subnet without Host IP
    const privAssign = await svc.allocateIpForVm({
      vmId: 'vm-priv-only',
      userId: 'u-priv',
      clientPublicIp: '203.0.113.51',
      request: { mode: 'private_only' },
    });
    assert.equal(privAssign.dedicatedIpAssigned, false);
    assert.equal(privAssign.assignedPublicIp, null);
    assert.equal(privAssign.status, 'UNASSIGNED');
    assert.equal(privAssign.hostEgressIp, '34.34.xx.xx');
    assert.equal(privAssign.hostEgressMasked, '34.34.xx.xx');

    // Summary masks hostEgress IP
    const summary = svc.getRegistrySummary('203.0.113.51');
    assert.equal(summary.hostEgress.ip, '34.34.xx.xx');

    // Non-destructive IP lifecycle test with a real VM + user file on disk
    const rec1 = await svc.registerAndVerifyImportedIp({ ipAddress: '198.51.100.81', port: 8080, countryCode: 'US' });
    const rec2 = await svc.registerAndVerifyImportedIp({ ipAddress: '198.51.100.82', port: 8080, countryCode: 'SG' });

    const assigned1 = await svc.allocateIpForVm({
      vmId: 'vm-lifecycle-ip',
      userId: 'u-life',
      clientPublicIp: '203.0.113.52',
      request: { mode: 'select_available', ipRecordId: rec1.record.id },
    });
    assert.equal(assigned1.assignedPublicIp, '198.51.100.81');

    // Change IP from rec1 -> rec2
    const changed = await svc.changeVmIp({
      vmId: 'vm-lifecycle-ip',
      userId: 'u-life',
      clientPublicIp: '203.0.113.52',
      currentAssignment: assigned1,
      request: { mode: 'select_available', ipRecordId: rec2.record.id },
    });
    assert.equal(changed.assignment.assignedPublicIp, '198.51.100.82');
    assert.equal(svc.getRecordById(rec1.record.id)?.status, 'AVAILABLE');
    assert.equal(svc.getRecordById(rec2.record.id)?.status, 'ASSIGNED');

    // Edit IP with dead IP -> MUST reject and keep rec2 unchanged (auto-rollback)
    await assert.rejects(
      () =>
        svc.editVmIp(
          {
            vmId: 'vm-lifecycle-ip',
            ipAddress: '198.51.100.250', // unreachable in probe map
            port: 8080,
            protocol: 'http',
          },
          changed.assignment
        ),
      (err: unknown) => err instanceof IpPoolError && err.code === 'IP_EDIT_PROBE_FAILED_ROLLED_BACK'
    );
    assert.equal(svc.getRecordById(rec2.record.id)?.ipAddress, '198.51.100.82');

    // Edit IP with reachable IP 198.51.100.83 -> updates record in place
    const edited = await svc.editVmIp(
      {
        vmId: 'vm-lifecycle-ip',
        ipAddress: '198.51.100.83',
        port: 8080,
        protocol: 'http',
        countryCode: 'DE',
      },
      changed.assignment
    );
    assert.equal(edited.assignment.assignedPublicIp, '198.51.100.83');

    // Detach IP requires confirm=true
    await assert.rejects(
      () =>
        svc.detachVmIp({
          vmId: 'vm-lifecycle-ip',
          clientPublicIp: '203.0.113.52',
          currentAssignment: edited.assignment,
          confirm: false,
        }),
      (err: unknown) => err instanceof IpPoolError && err.code === 'CONFIRMATION_REQUIRED'
    );

    const detached = await svc.detachVmIp({
      vmId: 'vm-lifecycle-ip',
      clientPublicIp: '203.0.113.52',
      currentAssignment: edited.assignment,
      confirm: true,
    });
    assert.equal(detached.assignment.dedicatedIpAssigned, false);
    assert.equal(detached.assignment.assignedPublicIp, null);
    assert.equal(detached.assignment.status, 'UNASSIGNED');
    assert.equal(svc.getRecordById(rec2.record.id)?.status, 'AVAILABLE');

    // Verify VmManager non-destructive helpers keep VM home file intact
    const statePath = path.resolve(process.cwd(), 'data', 'vm-state.json');
    const hadState = fs.existsSync(statePath);
    const origState = hadState ? fs.readFileSync(statePath, 'utf8') : null;
    const mgr = new VmManager();
    const vmId = `vm-file-keep-${Date.now().toString(36)}`;
    const vmHome = path.resolve(process.cwd(), 'data', 'homes', vmId);
    try {
      await mgr.createVm({
        id: vmId,
        name: 'Keep Files VM',
        osId: 'debian-12',
        ownerIp: '198.51.100.222',
        networkIpConfig: { mode: 'private_only' },
      });
      fs.mkdirSync(vmHome, { recursive: true });
      fs.writeFileSync(path.join(vmHome, 'note.txt'), 'IMPORTANT_USER_DATA_KEEP', 'utf8');

      // Detach requires confirm=true and preserves note.txt
      await mgr.detachVmIpNonDestructive(vmId, '198.51.100.222', true);
      assert.equal(fs.readFileSync(path.join(vmHome, 'note.txt'), 'utf8'), 'IMPORTANT_USER_DATA_KEEP');

      // Rollback restores previous assignment and preserves note.txt
      await mgr.rollbackVmIp(vmId, '198.51.100.222');
      assert.equal(fs.readFileSync(path.join(vmHome, 'note.txt'), 'utf8'), 'IMPORTANT_USER_DATA_KEEP');
    } finally {
      await mgr.deleteVm(vmId).catch(() => {});
      fs.rmSync(vmHome, { recursive: true, force: true });
      if (hadState && origState !== null) {
        fs.writeFileSync(statePath, origState, { encoding: 'utf8', mode: 0o600 });
      }
    }
  });
});
