import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { URL } from 'node:url';
import { serverLogger } from './logger';

export type ProxyGatewayProtocol = 'direct-host' | 'http' | 'https' | 'socks5' | 'direct-routed';

export interface UpstreamGatewayConfig {
  ipAddress: string;
  port?: number | null;
  protocol: ProxyGatewayProtocol;
  username?: string;
  password?: string;
  token?: string;
}

export interface GatewayProbeResult {
  reachable: boolean;
  outboundIp: string | null;
  countryCode: string | null;
  countryName: string | null;
  region: string | null;
  org: string | null;
  latencyMs: number;
  matchesExpectedIp: boolean;
  protocolTested: ProxyGatewayProtocol;
  error?: string;
}

export interface ActiveVmProxyBridge {
  vmId: string;
  listenHost: string;
  listenPort: number;
  upstreamIp: string;
  upstreamPort: number | null;
  upstreamProtocol: ProxyGatewayProtocol;
  server: http.Server;
  activeSockets: Set<net.Socket>;
}

const DEFAULT_IP_PROBE_ENDPOINTS = [
  { url: 'https://ipinfo.io/json', format: 'ipinfo' as const },
  { url: 'https://api.ipify.org?format=json', format: 'ipify' as const },
];

export function isValidIpv4(ip: string): boolean {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

export function isValidIpAddress(ip: string): boolean {
  const trimmed = ip.trim();
  return net.isIP(trimmed) !== 0;
}

export function isBlockedInternalOrReservedIp(
  ip: string,
  options?: { allowLoopbackOrPrivateForTest?: boolean }
): { blocked: boolean; reason?: string } {
  const clean = ip.trim().toLowerCase();
  if (!clean || net.isIP(clean) === 0) {
    return { blocked: true, reason: 'Địa chỉ IP không đúng định dạng IPv4/IPv6.' };
  }

  if (clean === '0.0.0.0' || clean === '::') {
    return { blocked: true, reason: 'Không cho phép địa chỉ IP không xác định (0.0.0.0 / ::).' };
  }

  // Always block cloud link-local metadata space (169.254.0.0/16 & fe80::/10) to prevent SSRF
  if (clean.startsWith('169.254.') || clean.startsWith('fe80:')) {
    return { blocked: true, reason: 'Bị chặn để bảo vệ Cloud Metadata / Link-local (169.254.0.0/16).' };
  }

  if (isValidIpv4(clean)) {
    const octets = clean.split('.').map(Number);
    // Multicast & experimental 224.0.0.0 - 255.255.255.255
    if (octets[0] >= 224) {
      return { blocked: true, reason: 'Không cho phép dải IP Multicast/Broadcast (>= 224.0.0.0).' };
    }

    if (!options?.allowLoopbackOrPrivateForTest) {
      if (octets[0] === 127) {
        return { blocked: true, reason: 'Không cho phép nhập IP loopback nội bộ (127.0.0.0/8).' };
      }
      // RFC 1918 Private ranges: 10/8, 172.16/12, 192.168/16
      if (
        octets[0] === 10 ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 192 && octets[1] === 168)
      ) {
        return {
          blocked: true,
          reason: 'Không cho phép nhập IP mạng nội bộ RFC 1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) làm Public Gateway.',
        };
      }
      // CGNAT 100.64.0.0/10
      if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) {
        return { blocked: true, reason: 'IP nằm trong dải CGNAT (100.64.0.0/10), không phải Public IP định tuyến được.' };
      }
    }
  } else {
    if (!options?.allowLoopbackOrPrivateForTest && (clean === '::1' || clean.startsWith('fc') || clean.startsWith('fd'))) {
      return { blocked: true, reason: 'Không cho phép IPv6 loopback hoặc Unique Local Address (fc00::/7).' };
    }
  }

  return { blocked: false };
}

function buildBasicProxyAuthHeader(cfg: UpstreamGatewayConfig): string | undefined {
  if (cfg.username || cfg.password) {
    const token = Buffer.from(`${cfg.username || ''}:${cfg.password || ''}`, 'utf8').toString('base64');
    return `Basic ${token}`;
  }
  if (cfg.token) {
    return `Bearer ${cfg.token}`;
  }
  return undefined;
}

/**
 * Establishes a real RFC 1928 / RFC 1929 SOCKS5 TCP tunnel to targetHost:targetPort via upstream proxy.
 */
export function openSocks5Tunnel(
  upstream: UpstreamGatewayConfig,
  targetHost: string,
  targetPort: number,
  timeoutMs = 30000
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const proxyPort = upstream.port || 1080;
    const sock = net.connect({ host: upstream.ipAddress, port: proxyPort });
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error(`SOCKS5 handshake timeout connecting to ${upstream.ipAddress}:${proxyPort}`));
      }
    }, timeoutMs);

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    };

    sock.once('error', fail);

    const hasUserPass = Boolean(upstream.username || upstream.password);
    let stage: 'greeting' | 'auth' | 'connect' = 'greeting';
    let rx = Buffer.alloc(0);

    sock.once('connect', () => {
      const methods = hasUserPass ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
      sock.write(methods);
    });

    const sendConnectRequest = () => {
      stage = 'connect';
      const ipType = net.isIP(targetHost);
      let addrBuf: Buffer;
      let atyp: number;
      if (ipType === 4) {
        atyp = 0x01;
        addrBuf = Buffer.from(targetHost.split('.').map(Number));
      } else {
        const hostBytes = Buffer.from(targetHost, 'utf8');
        atyp = 0x03;
        addrBuf = Buffer.concat([Buffer.from([hostBytes.length]), hostBytes]);
      }
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(targetPort, 0);
      sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, atyp]), addrBuf, portBuf]));
    };

    sock.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);

      if (stage === 'greeting') {
        if (rx.length < 2) return;
        const ver = rx[0];
        const method = rx[1];
        rx = rx.subarray(2);
        if (ver !== 0x05 || method === 0xff) {
          return fail(new Error(`SOCKS5 proxy rejected authentication methods (method=${method}).`));
        }
        if (method === 0x02) {
          if (!hasUserPass) {
            return fail(new Error('SOCKS5 proxy yêu cầu username/password nhưng không được cung cấp.'));
          }
          stage = 'auth';
          const uBuf = Buffer.from(upstream.username || '', 'utf8');
          const pBuf = Buffer.from(upstream.password || '', 'utf8');
          const authPacket = Buffer.concat([
            Buffer.from([0x01, uBuf.length]),
            uBuf,
            Buffer.from([pBuf.length]),
            pBuf,
          ]);
          sock.write(authPacket);
        } else if (method === 0x00) {
          sendConnectRequest();
        } else {
          return fail(new Error(`Unsupported SOCKS5 auth method ${method}`));
        }
      }

      if (stage === 'auth') {
        if (rx.length < 2) return;
        const status = rx[1];
        rx = rx.subarray(2);
        if (status !== 0x00) {
          return fail(new Error('Xác thực username/password SOCKS5 thất bại.'));
        }
        sendConnectRequest();
      }

      if (stage === 'connect') {
        if (rx.length < 4) return;
        const rep = rx[1];
        const atyp = rx[3];
        let needed = 4;
        if (atyp === 0x01) needed += 4 + 2;
        else if (atyp === 0x04) needed += 16 + 2;
        else if (atyp === 0x03) {
          if (rx.length < 5) return;
          needed += 1 + rx[4] + 2;
        }
        if (rx.length < needed) return;

        if (rep !== 0x00) {
          return fail(new Error(`SOCKS5 CONNECT failed with reply code 0x${rep.toString(16)}`));
        }
        const leftover = rx.subarray(needed);
        settled = true;
        clearTimeout(timer);
        sock.removeAllListeners('data');
        sock.removeListener('error', fail);
        if (leftover.length > 0) {
          sock.unshift(leftover);
        }
        resolve(sock);
      }
    });
  });
}

/**
 * Establishes a real RFC 9110 HTTP/HTTPS CONNECT tunnel through an upstream HTTP/HTTPS proxy.
 */
export function openHttpConnectTunnel(
  upstream: UpstreamGatewayConfig,
  targetHost: string,
  targetPort: number,
  timeoutMs = 30000
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const proxyPort = upstream.port || (upstream.protocol === 'https' ? 443 : 8080);
    const sock: net.Socket =
      upstream.protocol === 'https'
        ? tls.connect({ host: upstream.ipAddress, port: proxyPort, rejectUnauthorized: false })
        : net.connect({ host: upstream.ipAddress, port: proxyPort });

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error(`HTTP CONNECT timeout to ${upstream.ipAddress}:${proxyPort}`));
      }
    }, timeoutMs);

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(err);
    };

    sock.once('error', fail);

    const onReady = () => {
      const authority = `${targetHost}:${targetPort}`;
      const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, 'Proxy-Connection: Keep-Alive'];
      const auth = buildBasicProxyAuthHeader(upstream);
      if (auth) {
        lines.push(`Proxy-Authorization: ${auth}`);
      }
      lines.push('', '');
      sock.write(lines.join('\r\n'));
    };

    if (upstream.protocol === 'https') {
      sock.once('secureConnect', onReady);
    } else {
      sock.once('connect', onReady);
    }

    let rx = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      const headerEnd = rx.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        if (rx.length > 16384) {
          fail(new Error('HTTP CONNECT response header exceeded 16KB'));
        }
        return;
      }

      const headerText = rx.subarray(0, headerEnd).toString('utf8');
      const statusLine = headerText.split('\r\n')[0] || '';
      const statusCode = Number(statusLine.split(' ')[1] || 0);
      if (statusCode < 200 || statusCode >= 300) {
        return fail(new Error(`Upstream proxy returned HTTP ${statusCode || statusLine} on CONNECT`));
      }

      const leftover = rx.subarray(headerEnd + 4);
      settled = true;
      clearTimeout(timer);
      sock.removeAllListeners('data');
      sock.removeListener('error', fail);
      if (leftover.length > 0) {
        sock.unshift(leftover);
      }
      resolve(sock);
    });
  });
}

function decodeChunkedBody(buf: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd === -1) break;
    const sizeHex = buf.subarray(offset, lineEnd).toString('ascii').split(';')[0].trim();
    const size = parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size <= 0) break;
    offset = lineEnd + 2;
    parts.push(buf.subarray(offset, Math.min(offset + size, buf.length)));
    offset += size + 2;
  }
  return Buffer.concat(parts);
}

async function fetchJsonThroughGateway(
  upstream: UpstreamGatewayConfig,
  targetUrl: string,
  timeoutMs = 5500
): Promise<Record<string, unknown>> {
  const parsed = new URL(targetUrl);
  const isHttps = parsed.protocol === 'https:';
  const port = Number(parsed.port || (isHttps ? 443 : 80));

  // Direct container / host-egress check uses Node's active runtime egress
  if (upstream.protocol === 'direct-host' || upstream.protocol === 'direct-routed') {
    const res = await fetch(targetUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      throw new Error(`Probe endpoint ${targetUrl} returned HTTP ${res.status}`);
    }
    return (await res.json()) as Record<string, unknown>;
  }

  let tunnelSocket: net.Socket;
  if (upstream.protocol === 'socks5') {
    tunnelSocket = await openSocks5Tunnel(upstream, parsed.hostname, port, timeoutMs);
  } else {
    tunnelSocket = await openHttpConnectTunnel(upstream, parsed.hostname, port, timeoutMs);
  }

  // Send raw HTTP/1.1 directly on the established proxy tunnel (or TLS over tunnel)
  // so Node.js globalAgent can NEVER silently bypass the proxy tunnel!
  return new Promise((resolve, reject) => {
    let done = false;
    const finishSocket: net.Socket = isHttps
      ? tls.connect({ socket: tunnelSocket, servername: parsed.hostname, rejectUnauthorized: true })
      : tunnelSocket;

    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        finishSocket.destroy();
        reject(new Error(`Probe timeout reading ${targetUrl} through ${upstream.ipAddress}`));
      }
    }, timeoutMs);

    const fail = (err: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      finishSocket.destroy();
      reject(err);
    };

    const chunks: Buffer[] = [];
    const sendHttpRequest = () => {
      if (done) return;
      const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
      const rawReq = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${parsed.host}`,
        'User-Agent: MoonStudio-IP-Verifier/1.0',
        'Accept: application/json',
        'Connection: close',
        '',
        '',
      ].join('\r\n');
      finishSocket.write(rawReq);
    };

    finishSocket.once('error', fail);
    if (isHttps) {
      finishSocket.once('secureConnect', sendHttpRequest);
    } else {
      sendHttpRequest();
    }

    finishSocket.on('data', (c: Buffer) => chunks.push(c));
    finishSocket.on('end', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        const raw = Buffer.concat(chunks);
        const headerEnd = raw.indexOf('\r\n\r\n');
        if (headerEnd === -1) {
          return reject(new Error(`Empty or malformed HTTP response through ${upstream.ipAddress}`));
        }
        const headerText = raw.subarray(0, headerEnd).toString('utf8');
        const statusLine = headerText.split('\r\n')[0] || '';
        const statusCode = Number(statusLine.split(' ')[1] || 0);
        if (statusCode < 200 || statusCode >= 400) {
          return reject(new Error(`HTTP ${statusCode || statusLine} from probe ${parsed.hostname}`));
        }
        let bodyBuf: Buffer = raw.subarray(headerEnd + 4);
        if (/transfer-encoding:\s*chunked/i.test(headerText)) {
          bodyBuf = decodeChunkedBody(bodyBuf);
        }
        const body = bodyBuf.toString('utf8').trim();
        resolve(JSON.parse(body) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      } finally {
        finishSocket.destroy();
      }
    });
  });
}

const REGION_DISPLAY_NAMES =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;

export function resolveCountryNameFromCode(countryCode?: string | null): string {
  if (!countryCode || countryCode === 'ANY') return 'Auto / Any Country';
  const code = countryCode.trim().toUpperCase();
  try {
    const resolved = REGION_DISPLAY_NAMES?.of(code);
    if (resolved) return resolved;
  } catch {
    // ignore invalid code
  }
  return code;
}

/**
 * Probes real connectivity, latency, actual outbound public IP, and Geo metadata
 * through the specified upstream gateway or container egress.
 */
export async function probeGatewayOutboundIp(
  upstream: UpstreamGatewayConfig,
  options?: {
    probeEndpoints?: Array<{ url: string; format: 'ipinfo' | 'ipify' }>;
    timeoutMs?: number;
  }
): Promise<GatewayProbeResult> {
  const startedAt = Date.now();
  const endpoints = options?.probeEndpoints?.length ? options.probeEndpoints : DEFAULT_IP_PROBE_ENDPOINTS;
  const timeoutMs = options?.timeoutMs ?? 5000;
  let lastError = '';

  for (const ep of endpoints) {
    try {
      const json = await fetchJsonThroughGateway(upstream, ep.url, timeoutMs);
      const rawIp = typeof json.ip === 'string' ? json.ip.trim() : '';
      if (!rawIp || net.isIP(rawIp) === 0) {
        lastError = `Invalid IP payload from ${ep.url}`;
        continue;
      }
      const countryCode =
        typeof json.country === 'string' && json.country.trim()
          ? json.country.trim().toUpperCase()
          : typeof json.countryCode === 'string' && json.countryCode.trim()
          ? json.countryCode.trim().toUpperCase()
          : null;
      const countryName =
        typeof json.country_name === 'string' && json.country_name.trim()
          ? json.country_name.trim()
          : resolveCountryNameFromCode(countryCode);
      const regionParts = [json.city, json.region].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
      const region = regionParts.length > 0 ? regionParts.join(', ') : null;
      const org = typeof json.org === 'string' ? json.org.trim() : null;
      const latencyMs = Math.max(1, Date.now() - startedAt);
      const matchesExpectedIp =
        upstream.protocol === 'direct-host' ? true : rawIp.toLowerCase() === upstream.ipAddress.trim().toLowerCase();

      return {
        reachable: true,
        outboundIp: rawIp,
        countryCode,
        countryName,
        region,
        org,
        latencyMs,
        matchesExpectedIp,
        protocolTested: upstream.protocol,
      };
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    reachable: false,
    outboundIp: null,
    countryCode: null,
    countryName: null,
    region: null,
    org: null,
    latencyMs: Math.max(1, Date.now() - startedAt),
    matchesExpectedIp: false,
    protocolTested: upstream.protocol,
    error: lastError || 'Không thể kết nối tới gateway / kiểm tra Outbound IP.',
  };
}

/**
 * Manages per-VM local loopback HTTP/CONNECT proxy bridges (`127.0.0.1:<bridgePort>`)
 * so that browser, terminal, curl, and Wine inside a VM exit through that VM's dedicated
 * upstream gateway with encrypted credentials injected exclusively in Node server memory.
 */
export class VmProxyBridgeManager {
  private bridges: Map<string, ActiveVmProxyBridge> = new Map();

  public getBridge(vmId: string): ActiveVmProxyBridge | undefined {
    return this.bridges.get(vmId);
  }

  public getBridgeEnv(vmId: string): Record<string, string> {
    const bridge = this.bridges.get(vmId);
    if (!bridge) return {};
    const proxyUrl = `http://${bridge.listenHost}:${bridge.listenPort}`;
    return {
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      ALL_PROXY: proxyUrl,
      http_proxy: proxyUrl,
      https_proxy: proxyUrl,
      all_proxy: proxyUrl,
      NO_PROXY: 'localhost,127.0.0.1,::1,10.0.0.0/8,169.254.0.0/16',
      no_proxy: 'localhost,127.0.0.1,::1,10.0.0.0/8,169.254.0.0/16',
      MOON_VM_PROXY_URL: proxyUrl,
    };
  }

  public async ensureBridgeForVm(vmId: string, upstream: UpstreamGatewayConfig): Promise<ActiveVmProxyBridge | null> {
    // Only spin up a local authenticated forwarder when upstream actually proxies traffic
    if (upstream.protocol === 'direct-host' || upstream.protocol === 'direct-routed') {
      this.stopBridgeForVm(vmId);
      return null;
    }

    const existing = this.bridges.get(vmId);
    if (
      existing &&
      existing.upstreamIp === upstream.ipAddress &&
      existing.upstreamPort === (upstream.port ?? null) &&
      existing.upstreamProtocol === upstream.protocol
    ) {
      return existing;
    }

    if (existing) {
      this.stopBridgeForVm(vmId);
    }

    const activeSockets = new Set<net.Socket>();
    const server = http.createServer((clientReq, clientRes) => {
      this.handlePlainHttpForward(upstream, clientReq, clientRes);
    });

    server.on('connect', (req, clientSocket, head) => {
      const sock = clientSocket as net.Socket;
      activeSockets.add(sock);
      sock.once('close', () => activeSockets.delete(sock));
      this.handleConnectTunnel(upstream, req.url || '', sock, head, activeSockets);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const addr = server.address() as net.AddressInfo;
    const bridge: ActiveVmProxyBridge = {
      vmId,
      listenHost: '127.0.0.1',
      listenPort: addr.port,
      upstreamIp: upstream.ipAddress,
      upstreamPort: upstream.port ?? null,
      upstreamProtocol: upstream.protocol,
      server,
      activeSockets,
    };
    this.bridges.set(vmId, bridge);
    serverLogger.info(
      'ProxyBridge',
      `Started isolated local egress bridge 127.0.0.1:${bridge.listenPort} -> ${upstream.protocol}://${upstream.ipAddress}:${upstream.port || 'default'} for VM ${vmId}`,
      vmId
    );
    return bridge;
  }

  private handlePlainHttpForward(
    upstream: UpstreamGatewayConfig,
    clientReq: http.IncomingMessage,
    clientRes: http.ServerResponse
  ): void {
    try {
      const reqUrl = clientReq.url || '/';
      const parsed = new URL(reqUrl.startsWith('http') ? reqUrl : `http://${clientReq.headers.host || 'localhost'}${reqUrl}`);
      const targetPort = Number(parsed.port || 80);

      if (upstream.protocol === 'socks5') {
        openSocks5Tunnel(upstream, parsed.hostname, targetPort, 30000)
          .then((tunnelSock) => {
            const tunnelAgent = new http.Agent({ keepAlive: false });
            (tunnelAgent as http.Agent & { createConnection: () => net.Socket }).createConnection = () => tunnelSock;
            const proxyReq = http.request(
              {
                hostname: parsed.hostname,
                port: targetPort,
                path: `${parsed.pathname}${parsed.search}`,
                method: clientReq.method,
                headers: { ...clientReq.headers, host: parsed.host },
                agent: tunnelAgent,
              },
              (proxyRes) => {
                clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
                proxyRes.pipe(clientRes);
              }
            );
            proxyReq.on('error', (err) => {
              if (!clientRes.headersSent) clientRes.writeHead(502);
              clientRes.end(`Proxy error: ${err.message}`);
            });
            clientReq.pipe(proxyReq);
          })
          .catch((err) => {
            if (!clientRes.headersSent) clientRes.writeHead(502);
            clientRes.end(`SOCKS5 upstream error: ${err instanceof Error ? err.message : String(err)}`);
          });
        return;
      }

      const upstreamPort = upstream.port || (upstream.protocol === 'https' ? 443 : 8080);
      const headers: Record<string, string | string[] | undefined> = { ...clientReq.headers };
      delete headers['proxy-connection'];
      const authHeader = buildBasicProxyAuthHeader(upstream);
      if (authHeader) {
        headers['proxy-authorization'] = authHeader;
      }

      const reqFn = upstream.protocol === 'https' ? https.request : http.request;
      const upstreamReq = reqFn(
        {
          host: upstream.ipAddress,
          port: upstreamPort,
          method: clientReq.method,
          path: parsed.toString(),
          headers,
          ...(upstream.protocol === 'https' ? { rejectUnauthorized: false } : {}),
        },
        (upstreamRes) => {
          clientRes.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
          upstreamRes.pipe(clientRes);
        }
      );
      upstreamReq.on('error', (err) => {
        if (!clientRes.headersSent) clientRes.writeHead(502);
        clientRes.end(`HTTP upstream error: ${err.message}`);
      });
      clientReq.pipe(upstreamReq);
    } catch (err) {
      if (!clientRes.headersSent) clientRes.writeHead(400);
      clientRes.end(`Bad proxy request: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleConnectTunnel(
    upstream: UpstreamGatewayConfig,
    authority: string,
    clientSocket: net.Socket,
    head: Buffer,
    activeSockets: Set<net.Socket>
  ): Promise<void> {
    const lastColon = authority.lastIndexOf(':');
    const targetHost = lastColon > 0 ? authority.slice(0, lastColon) : authority;
    const targetPort = lastColon > 0 ? Number(authority.slice(lastColon + 1)) || 443 : 443;

    try {
      const upstreamSock =
        upstream.protocol === 'socks5'
          ? await openSocks5Tunnel(upstream, targetHost, targetPort, 30000)
          : await openHttpConnectTunnel(upstream, targetHost, targetPort, 30000);

      activeSockets.add(upstreamSock);
      upstreamSock.once('close', () => activeSockets.delete(upstreamSock));

      clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: MoonStudio-VMBridge\r\n\r\n');
      if (head && head.length > 0) {
        upstreamSock.write(head);
      }

      upstreamSock.pipe(clientSocket);
      clientSocket.pipe(upstreamSock);

      const closeBoth = () => {
        if (!upstreamSock.destroyed) upstreamSock.destroy();
        if (!clientSocket.destroyed) clientSocket.destroy();
      };
      upstreamSock.once('error', closeBoth);
      clientSocket.once('error', closeBoth);
    } catch (err) {
      if (!clientSocket.destroyed) {
        clientSocket.write(
          `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n\r\nBridge upstream failure: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        clientSocket.destroy();
      }
    }
  }

  public stopBridgeForVm(vmId: string): void {
    const bridge = this.bridges.get(vmId);
    if (!bridge) return;
    this.bridges.delete(vmId);
    for (const sock of bridge.activeSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    bridge.activeSockets.clear();
    try {
      bridge.server.close();
      bridge.server.closeAllConnections?.();
    } catch {
      // ignore
    }
    try {
      const safeId = vmId.replace(/[^a-zA-Z0-9._-]/g, '_');
      const envFile = path.resolve(process.cwd(), 'data/homes', safeId, '.moon-net.env');
      if (fs.existsSync(envFile)) {
        const content = fs.readFileSync(envFile, 'utf8');
        if (content.includes(`:${bridge.listenPort}"`) || content.includes(`:${bridge.listenPort}\n`)) {
          fs.unlinkSync(envFile);
        }
      }
    } catch {
      // non-fatal cleanup
    }
  }

  public stopAll(): void {
    for (const vmId of Array.from(this.bridges.keys())) {
      this.stopBridgeForVm(vmId);
    }
  }
}

export const vmProxyBridgeManager = new VmProxyBridgeManager();

export async function probeHttpsUrlViaBridge(
  bridgePort: number,
  targetUrl: string,
  timeoutMs = 45000
): Promise<{ ok: boolean; statusCode: number; error?: string }> {
  const parsed = new URL(targetUrl);
  const targetPort = Number(parsed.port || 443);
  try {
    const tunnelSock = await openHttpConnectTunnel(
      { ipAddress: '127.0.0.1', port: bridgePort, protocol: 'http' },
      parsed.hostname,
      targetPort,
      timeoutMs > 0 ? timeoutMs : 30000
    );
    return await new Promise((resolve) => {
      let settled = false;
      const done = (res: { ok: boolean; statusCode: number; error?: string }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        try {
          tlsSock.destroy();
        } catch {
          // ignore
        }
        resolve(res);
      };
      const tlsSock = tls.connect({
        socket: tunnelSock,
        servername: parsed.hostname,
        rejectUnauthorized: true,
      });
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              done({ ok: false, statusCode: 0, error: `Timeout reaching ${parsed.hostname} via bridge :${bridgePort}` });
            }, timeoutMs)
          : null;
      tlsSock.once('error', (err) => {
        done({ ok: false, statusCode: 0, error: err.message });
      });
      tlsSock.once('secureConnect', () => {
        const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
        tlsSock.write(
          `GET ${reqPath} HTTP/1.1\r\nHost: ${parsed.host}\r\nUser-Agent: MoonStudio-RobloxPreflight/1.0\r\nConnection: close\r\n\r\n`
        );
      });
      let headBuf = Buffer.alloc(0);
      tlsSock.on('data', (chunk: Buffer) => {
        headBuf = Buffer.concat([headBuf, chunk]);
        const lineEnd = headBuf.indexOf('\r\n');
        if (lineEnd !== -1) {
          const statusLine = headBuf.subarray(0, lineEnd).toString('utf8');
          const code = Number(statusLine.split(' ')[1] || 0);
          done({
            ok: code >= 200 && code < 400,
            statusCode: code,
            error: code >= 200 && code < 400 ? undefined : `HTTP ${code}`,
          });
        }
      });
      tlsSock.on('end', () => {
        if (!settled) {
          done({ ok: false, statusCode: 0, error: 'Empty response from target via bridge' });
        }
      });
    });
  } catch (err) {
    return { ok: false, statusCode: 0, error: err instanceof Error ? err.message : String(err) };
  }
}
