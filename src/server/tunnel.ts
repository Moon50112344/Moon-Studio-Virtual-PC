import { spawn, ChildProcess } from 'node:child_process';
import dns from 'node:dns';
import net from 'node:net';
import fs from 'node:fs';
import { Client as SshClient } from 'ssh2';
import { serverLogger } from './logger';
import { rdpHealthChecker, RdpHealthResult } from './rdpHealth';

export interface RelayProviderConfig {
  id: string;
  label: string;
  host: string;
  port: number;
  publicHost?: string;
  isBackup: boolean;
  kind?: 'bore' | 'ssh-pinggy';
  username?: string;
}

export interface TunnelStatus {
  active: boolean;
  publicHost: string;
  publicPort: number | null;
  publicEndpoint: string;
  publicDomain?: string;
  tunnelMode?: 'bore' | 'ssh-pinggy';
  expiresAt?: string;
  isVerified: boolean;
  status: 'STARTING' | 'CONNECTED' | 'VERIFIED' | 'DISCONNECTED' | 'ERROR';
  lastError?: string;
  rdpVerification?: RdpHealthResult;
  providerId?: string;
  providerLabel?: string;
  isBackupProvider?: boolean;
  refusedProviders?: string[];
}

export function parseRelayProvidersFromEnv(): RelayProviderConfig[] {
  const primaryHost = (process.env.PRIMARY_RELAY_HOST || 'bore.pub').trim() || 'bore.pub';
  const primaryPortRaw = Number(process.env.PRIMARY_RELAY_PORT || 7835);
  const primaryPort =
    Number.isInteger(primaryPortRaw) && primaryPortRaw > 0 && primaryPortRaw <= 65535 ? primaryPortRaw : 7835;
  const primaryPublicHost =
    process.env.PRIMARY_RELAY_PUBLIC_HOST?.trim() || (primaryHost === 'bore.pub' ? '159.223.110.159' : undefined);

  const providers: RelayProviderConfig[] = [
    {
      id: `${primaryHost}:${primaryPort}`,
      label: `Primary Relay (${primaryHost})`,
      host: primaryHost,
      port: primaryPort,
      publicHost: primaryPublicHost,
      isBackup: false,
    },
  ];

  const backupRaw = [process.env.BACKUP_RELAY_HOSTS || '', process.env.BORE_RELAYS || '']
    .filter(Boolean)
    .join(',');

  if (backupRaw.trim()) {
    const entries = backupRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const entry of entries) {
      // Supported syntax: host, host:port, host:port=publicIp, host=publicIp
      const [hostPortPart, explicitPublic] = entry.split('=').map((s) => s.trim());
      const colonIdx = hostPortPart.lastIndexOf(':');
      let host = hostPortPart;
      let port = 7835;
      if (colonIdx > 0) {
        const maybePort = Number(hostPortPart.slice(colonIdx + 1));
        if (Number.isInteger(maybePort) && maybePort > 0 && maybePort <= 65535) {
          host = hostPortPart.slice(0, colonIdx).trim();
          port = maybePort;
        }
      }
      if (!host) continue;
      const id = `${host}:${port}`;
      if (providers.some((p) => p.id === id)) continue;
      providers.push({
        id,
        label: `Backup Relay (${host})`,
        host,
        port,
        publicHost: explicitPublic || undefined,
        isBackup: true,
      });
    }
  }

  return providers;
}

export function parsePinggyProviders(): RelayProviderConfig[] {
  if (process.env.DISABLE_PINGGY_TUNNEL === 'true') {
    return [];
  }
  const hasCustomPrimary = Boolean(
    process.env.PRIMARY_RELAY_HOST?.trim() && process.env.PRIMARY_RELAY_HOST.trim() !== 'bore.pub'
  );
  return [
    {
      id: 'free.pinggy.io:443',
      label: hasCustomPrimary
        ? 'Pinggy TCP Relay (Miễn phí, không cần token, Port 443)'
        : 'Pinggy Primary TCP Relay (Chính thức, miễn phí, không cần token, Port 443)',
      host: 'free.pinggy.io',
      port: 443,
      username: 'tcp',
      kind: 'ssh-pinggy',
      isBackup: hasCustomPrimary,
    },
    {
      id: 'a.pinggy.io:443',
      label: 'Pinggy Backup Relay (Miễn phí, không cần token, Port 443)',
      host: 'a.pinggy.io',
      port: 443,
      username: 'tcp',
      kind: 'ssh-pinggy',
      isBackup: true,
    },
  ];
}

export function parseAllTunnelProviders(): RelayProviderConfig[] {
  const hasCustomPrimary = Boolean(
    process.env.PRIMARY_RELAY_HOST?.trim() && process.env.PRIMARY_RELAY_HOST.trim() !== 'bore.pub'
  );
  const pinggyProviders = parsePinggyProviders();
  const boreProviders: RelayProviderConfig[] = parseRelayProvidersFromEnv().map((p) => {
    const demoteDefaultBore = !hasCustomPrimary && pinggyProviders.length > 0 && p.id === 'bore.pub:7835';
    return {
      ...p,
      kind: p.kind || ('bore' as const),
      isBackup: demoteDefaultBore ? true : p.isBackup,
      label: demoteDefaultBore ? `Backup Relay (${p.host})` : p.label,
    };
  });

  // Official primary order: Pinggy TCP (:443, zero-token) first, then Bore/env relays as backup
  // unless the operator explicitly overrides PRIMARY_RELAY_HOST.
  const orderedSource = hasCustomPrimary ? [...boreProviders, ...pinggyProviders] : [...pinggyProviders, ...boreProviders];
  const seen = new Set<string>();
  const combined: RelayProviderConfig[] = [];
  for (const p of orderedSource) {
    if (!seen.has(p.id)) {
      seen.add(p.id);
      combined.push(p);
    }
  }
  return combined;
}

export function parsePinggyAllocatedEndpoint(output: string): { host: string; port: number } | null {
  const clean = output.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
  const match =
    clean.match(/tcp:\/\/([a-zA-Z0-9.-]+):(\d{2,5})/i) ||
    clean.match(/Forwarding TCP connections from ([a-zA-Z0-9.-]+):(\d{2,5})/i);
  if (!match) return null;
  const host = match[1].trim();
  const port = Number(match[2]);
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { host, port };
}

export class TunnelInstance {
  public child: ChildProcess | null = null;
  public sshClient: SshClient | null = null;
  public readonly localPort: number;
  public readonly preferredPort?: number | null;
  public publicHost = '';
  public publicDomain = '';
  public publicPort: number | null = null;
  public expiresAt?: string;
  public isVerified = false;
  public status: 'STARTING' | 'CONNECTED' | 'VERIFIED' | 'DISCONNECTED' | 'ERROR' = 'DISCONNECTED';
  public lastError?: string;
  public rdpVerification?: RdpHealthResult;
  public activeProvider: RelayProviderConfig | null = null;
  public refusedProviders: string[] = [];
  private restartTimeout: NodeJS.Timeout | null = null;
  private refreshTimeout: NodeJS.Timeout | null = null;
  private isShuttingDown = false;
  private hasLoggedBlockedNotice = false;
  private portAssignedCallbacks: Array<(port: number | null) => void> = [];
  private failedProviderIdsInCycle: Set<string> = new Set();

  private static relayProbeCache: { checkedAt: number; reachable: boolean; reason?: string } | null = null;
  private static providerProbeCache: Map<string, { checkedAt: number; reachable: boolean; reason?: string }> =
    new Map();
  public static customRelayProbe:
    | ((host: string, port: number) => Promise<{ reachable: boolean; reason?: string }>)
    | null = null;
  public static customRelayProviders: RelayProviderConfig[] | null = null;

  constructor(localPort: number, preferredPort?: number | null) {
    this.localPort = localPort;
    this.preferredPort = preferredPort;
  }

  public static getRelayProviders(): RelayProviderConfig[] {
    if (Array.isArray(TunnelInstance.customRelayProviders) && TunnelInstance.customRelayProviders.length > 0) {
      return TunnelInstance.customRelayProviders.map((p) => ({ ...p }));
    }
    return parseAllTunnelProviders();
  }

  public static resetRelayProbeCache(): void {
    TunnelInstance.relayProbeCache = null;
    TunnelInstance.providerProbeCache.clear();
  }

  public static async probeRelayReachability(
    force = false,
    host = 'bore.pub',
    port = 7835,
    timeoutMs = 2000
  ): Promise<{ reachable: boolean; reason?: string }> {
    const cacheKey = `${host}:${port}`;
    const now = Date.now();
    if (!force) {
      if (host === 'bore.pub' && port === 7835 && TunnelInstance.relayProbeCache) {
        if (now - TunnelInstance.relayProbeCache.checkedAt < 60_000) {
          return TunnelInstance.relayProbeCache;
        }
      }
      const cached = TunnelInstance.providerProbeCache.get(cacheKey);
      if (cached && now - cached.checkedAt < 60_000) {
        return cached;
      }
    }

    let res: { reachable: boolean; reason?: string };
    if (TunnelInstance.customRelayProbe) {
      res = await TunnelInstance.customRelayProbe(host, port);
    } else {
      res = await new Promise<{ reachable: boolean; reason?: string }>((resolve) => {
        const sock = new net.Socket();
        let settled = false;
        const done = (reachable: boolean, reason?: string) => {
          if (settled) return;
          settled = true;
          sock.destroy();
          resolve({ reachable, reason });
        };

        sock.setTimeout(timeoutMs);
        sock.on('connect', () => done(true));
        sock.on('timeout', () =>
          done(false, `Outbound TCP to ${host}:${port} timed out (blocked by container egress firewall).`)
        );
        sock.on('error', (err) =>
          done(false, `Outbound TCP to ${host}:${port} refused or failed (${err.message}).`)
        );

        try {
          sock.connect(port, host);
        } catch (err: unknown) {
          done(false, err instanceof Error ? err.message : String(err));
        }
      });
    }

    const entry = { checkedAt: Date.now(), ...res };
    TunnelInstance.providerProbeCache.set(cacheKey, entry);
    if (host === 'bore.pub' && port === 7835) {
      TunnelInstance.relayProbeCache = entry;
    }
    return entry;
  }

  private resolvePortWaiters(port: number | null): void {
    const waiters = this.portAssignedCallbacks;
    this.portAssignedCallbacks = [];
    for (const cb of waiters) {
      try {
        cb(port);
      } catch {
        // ignore
      }
    }
  }

  private getOrderedProviders(options?: { preferBackup?: boolean; avoidProviderId?: string }): RelayProviderConfig[] {
    const all = TunnelInstance.getRelayProviders();
    if (all.length <= 1) return all;

    let ordered = [...all];
    if (options?.preferBackup) {
      const backups = ordered.filter((p) => p.isBackup);
      const primaries = ordered.filter((p) => !p.isBackup);
      ordered = [...backups, ...primaries];
    }
    if (options?.avoidProviderId) {
      const others = ordered.filter((p) => p.id !== options.avoidProviderId);
      const avoided = ordered.filter((p) => p.id === options.avoidProviderId);
      ordered = [...others, ...avoided];
    }
    return ordered;
  }

  private async selectReachableProvider(options?: {
    forceProbe?: boolean;
    preferBackup?: boolean;
    avoidProviderId?: string;
  }): Promise<RelayProviderConfig | null> {
    const candidates = this.getOrderedProviders(options);
    const refused: string[] = [];

    for (const provider of candidates) {
      if (this.failedProviderIdsInCycle.has(provider.id)) {
        refused.push(`${provider.id} (refused in active failover cycle)`);
        continue;
      }
      const probe = await TunnelInstance.probeRelayReachability(
        Boolean(options?.forceProbe),
        provider.host,
        provider.port
      );
      if (probe.reachable) {
        this.refusedProviders = refused;
        return provider;
      }
      refused.push(`${provider.id}: ${probe.reason || 'unreachable'}`);
    }

    this.refusedProviders = refused;
    return null;
  }

  private async resolveProviderPublicHost(provider: RelayProviderConfig): Promise<string> {
    if (provider.publicHost) return provider.publicHost;
    if (provider.host === 'bore.pub') return '159.223.110.159';
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(provider.host)) return provider.host;
    try {
      const lookedUp = await dns.promises.lookup(provider.host, { family: 4 });
      if (lookedUp?.address) return lookedUp.address;
    } catch {
      // fallback to hostname directly
    }
    return provider.host;
  }

  public async start(options?: {
    forceProbe?: boolean;
    preferBackup?: boolean;
    avoidProviderId?: string;
    resetCycle?: boolean;
  }): Promise<TunnelStatus> {
    if ((this.child && !this.child.killed || this.sshClient) && (this.publicPort || this.status === 'STARTING')) {
      return this.getStatus();
    }

    if (options?.resetCycle !== false) {
      this.failedProviderIdsInCycle.clear();
    }

    this.isShuttingDown = false;
    this.status = 'STARTING';

    const selectedProvider = await this.selectReachableProvider(options);
    if (!selectedProvider) {
      this.activeProvider = null;
      this.status = 'DISCONNECTED';
      this.publicPort = null;
      this.publicHost = '';
      this.isVerified = false;
      this.lastError =
        this.refusedProviders[0] || 'Outbound TCP to public relay providers (bore.pub:7835) is blocked or refused.';
      if (!this.hasLoggedBlockedNotice) {
        this.hasLoggedBlockedNotice = true;
        serverLogger.info(
          'TunnelInstance',
          `Public TCP relays unreachable for local port ${this.localPort} (${this.lastError}); operating cleanly in Backup Host Egress & Cloud Web Shell mode.`
        );
      }
      this.resolvePortWaiters(null);
      if (!this.isShuttingDown) {
        if (this.restartTimeout) clearTimeout(this.restartTimeout);
        this.restartTimeout = setTimeout(() => {
          this.start().catch(() => {});
        }, 300_000);
        this.restartTimeout.unref();
      }
      return this.getStatus();
    }

    this.activeProvider = selectedProvider;
    this.hasLoggedBlockedNotice = false;

    if (selectedProvider.kind === 'ssh-pinggy') {
      await this.startSshPinggyTunnel(selectedProvider);
      return this.getStatus();
    }

    let borePath = fs.existsSync('/usr/local/bin/bore')
      ? '/usr/local/bin/bore'
      : fs.existsSync('/usr/bin/bore')
      ? '/usr/bin/bore'
      : null;

    if (!borePath) {
      serverLogger.info('TunnelInstance', 'External bore binary not found, downloading bore-cli...');
      try {
        const { execSync } = await import('node:child_process');
        execSync(
          'curl -sSL https://github.com/ekzhang/bore/releases/download/v0.5.2/bore-v0.5.2-x86_64-unknown-linux-musl.tar.gz | tar -xz -C /usr/local/bin && chmod +x /usr/local/bin/bore',
          { stdio: 'pipe' }
        );
        if (fs.existsSync('/usr/local/bin/bore')) {
          borePath = '/usr/local/bin/bore';
        }
      } catch (downloadErr) {
        serverLogger.warn('TunnelInstance', `Bore download failed: ${downloadErr}`);
      }
    }

    if (!borePath) {
      this.status = 'DISCONNECTED';
      this.lastError = 'No external tunnel binary available.';
      serverLogger.warn('TunnelInstance', 'No external tunnel binary available.');
      this.resolvePortWaiters(null);
      return this.getStatus();
    }

    this.status = 'STARTING';
    this.lastError = undefined;
    const toTarget =
      selectedProvider.port === 7835 ? selectedProvider.host : `${selectedProvider.host}:${selectedProvider.port}`;
    const args = ['local', `${this.localPort}`, '--to', toTarget];
    if (this.preferredPort) {
      args.push('--port', `${this.preferredPort}`);
    }

    serverLogger.info(
      'TunnelInstance',
      `Launching ${selectedProvider.isBackup ? 'backup' : 'primary'} tunnel: local ${this.localPort} -> ${toTarget} ${this.preferredPort ? `(preferred port ${this.preferredPort})` : '(requesting dynamic new port)'}`
    );

    this.child = spawn(borePath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child.unref();

    this.child.stdout?.on('data', (chunk) => {
      this.parseTunnelOutput(chunk.toString());
    });

    this.child.stderr?.on('data', (chunk) => {
      this.parseTunnelOutput(chunk.toString());
    });

    this.child.on('error', (err) => {
      this.status = 'ERROR';
      this.lastError = err.message;
      this.publicPort = null;
      this.publicHost = '';
      this.resolvePortWaiters(null);
      serverLogger.info('TunnelInstance', `Tunnel broker notice for port ${this.localPort}: ${err.message}`);
    });

    this.child.on('exit', () => {
      const hadPreferredPort = Boolean(this.preferredPort);
      const exitedProvider = this.activeProvider;
      const connectionBlocked = Boolean(
        this.lastError && /could not connect|timed out|connection refused|banned|rate limit|unauthorized|rejected/i.test(this.lastError)
      );
      this.status = 'DISCONNECTED';
      this.publicPort = null;
      this.publicHost = '';
      this.isVerified = false;
      this.child = null;

      if (connectionBlocked && exitedProvider) {
        const cacheEntry = {
          checkedAt: Date.now(),
          reachable: false,
          reason: this.lastError,
        };
        TunnelInstance.providerProbeCache.set(exitedProvider.id, cacheEntry);
        if (exitedProvider.host === 'bore.pub' && exitedProvider.port === 7835) {
          TunnelInstance.relayProbeCache = cacheEntry;
        }
        this.failedProviderIdsInCycle.add(exitedProvider.id);
      }

      if (!this.isShuttingDown) {
        const remainingProviders = TunnelInstance.getRelayProviders().filter(
          (p) => !this.failedProviderIdsInCycle.has(p.id)
        );
        if (connectionBlocked && remainingProviders.length > 0) {
          serverLogger.info(
            'TunnelInstance',
            `Provider ${exitedProvider?.id || 'primary'} refused or failed (${this.lastError}). Failing over to backup relay...`
          );
          (this as { preferredPort?: number | null }).preferredPort = null;
          this.start({ forceProbe: true, preferBackup: true, resetCycle: false }).catch(() => {});
          return;
        }

        if (hadPreferredPort && !connectionBlocked) {
          serverLogger.info('TunnelInstance', `Preferred port ${this.preferredPort} unavailable or exited. Falling back to dynamic port.`);
          (this as { preferredPort?: number | null }).preferredPort = null;
        } else {
          this.resolvePortWaiters(null);
        }
        const retryDelayMs = connectionBlocked ? 300_000 : 1500;
        this.restartTimeout = setTimeout(() => {
          this.start().catch(() => {});
        }, retryDelayMs);
        this.restartTimeout.unref();
      } else {
        this.resolvePortWaiters(null);
      }
    });

    return this.getStatus();
  }

  private async startSshPinggyTunnel(provider: RelayProviderConfig): Promise<void> {
    this.status = 'STARTING';
    this.lastError = undefined;
    this.expiresAt = undefined;

    if (this.refreshTimeout) {
      clearTimeout(this.refreshTimeout);
      this.refreshTimeout = null;
    }

    serverLogger.info(
      'TunnelInstance',
      `Launching zero-token SSH reverse TCP tunnel via ${provider.host}:${provider.port} for local port ${this.localPort}...`
    );

    const conn = new SshClient();
    this.sshClient = conn;
    let allocated = false;
    let handledExit = false;

    const handleDisconnect = (reason?: string) => {
      if (handledExit) return;
      handledExit = true;
      if (this.refreshTimeout) {
        clearTimeout(this.refreshTimeout);
        this.refreshTimeout = null;
      }
      if (this.sshClient === conn) {
        this.sshClient = null;
      }
      try {
        conn.removeAllListeners();
        conn.end();
      } catch {
        // ignore
      }

      if (reason && !allocated) {
        this.lastError = reason;
      }
      this.status = 'DISCONNECTED';
      this.publicPort = null;
      this.publicHost = '';
      this.publicDomain = '';
      this.expiresAt = undefined;
      this.isVerified = false;

      if (!this.isShuttingDown) {
        if (!allocated) {
          const cacheEntry = {
            checkedAt: Date.now(),
            reachable: false,
            reason: reason || `SSH tunnel to ${provider.host}:${provider.port} failed before allocation.`,
          };
          TunnelInstance.providerProbeCache.set(provider.id, cacheEntry);
          this.failedProviderIdsInCycle.add(provider.id);
          const remaining = TunnelInstance.getRelayProviders().filter(
            (p) => !this.failedProviderIdsInCycle.has(p.id)
          );
          if (remaining.length > 0) {
            this.start({ forceProbe: true, preferBackup: true, resetCycle: false }).catch(() => {});
            return;
          }
          this.resolvePortWaiters(null);
        }
        const retryMs = allocated ? 2000 : 120_000;
        this.restartTimeout = setTimeout(() => {
          this.start().catch(() => {});
        }, retryMs);
        this.restartTimeout.unref();
      } else {
        this.resolvePortWaiters(null);
      }
    };

    const allocTimer = setTimeout(() => {
      if (!allocated) {
        handleDisconnect(`Timed out waiting for ${provider.host}:${provider.port} to allocate a public TCP port.`);
      }
    }, 15_000);
    allocTimer.unref();

    conn.on('tcp connection', (_info, accept, reject) => {
      if (!Number.isInteger(this.localPort) || this.localPort <= 0 || this.localPort > 65535) {
        try { reject(); } catch { /* ignore */ }
        return;
      }
      let stream;
      try {
        stream = accept();
      } catch {
        return;
      }
      const localSock = net.connect({ host: '127.0.0.1', port: this.localPort });
      const teardown = () => {
        try { localSock.destroy(); } catch { /* ignore */ }
        try { stream.destroy(); } catch { /* ignore */ }
      };
      localSock.on('error', teardown);
      stream.on('error', teardown);
      stream.on('close', () => {
        try { localSock.destroy(); } catch { /* ignore */ }
      });
      localSock.on('close', () => {
        try { stream.destroy(); } catch { /* ignore */ }
      });
      stream.pipe(localSock).pipe(stream);
    });

    conn.on('keyboard-interactive', (_name, _instr, _lang, _prompts, finish) => {
      finish(['']);
    });

    conn.on('ready', () => {
      if (this.isShuttingDown || this.sshClient !== conn) {
        try { conn.end(); } catch { /* ignore */ }
        return;
      }
      conn.forwardIn('0.0.0.0', 0, (err) => {
        if (err && !allocated) {
          clearTimeout(allocTimer);
          handleDisconnect(`forwardIn failed on ${provider.host}: ${err.message}`);
        }
      });
      conn.shell((err, stream) => {
        if (err) {
          if (!allocated) {
            clearTimeout(allocTimer);
            handleDisconnect(`shell failed on ${provider.host}: ${err.message}`);
          }
          return;
        }
        let banner = '';
        stream.on('data', async (chunk: Buffer) => {
          banner += chunk.toString('utf8');
          if (allocated) return;
          const parsed = parsePinggyAllocatedEndpoint(banner);
          if (!parsed) return;
          allocated = true;
          clearTimeout(allocTimer);

          let resolvedHost = parsed.host;
          try {
            const lookedUp = await dns.promises.lookup(parsed.host, { family: 4 });
            if (lookedUp?.address) {
              resolvedHost = lookedUp.address;
            }
          } catch {
            // Keep hostname if DNS lookup fails
          }

          if (this.isShuttingDown || this.sshClient !== conn) {
            try { conn.end(); } catch { /* ignore */ }
            return;
          }

          this.publicHost = resolvedHost;
          this.publicDomain = parsed.host;
          this.publicPort = parsed.port;
          this.status = 'CONNECTED';
          this.isVerified = false;
          this.lastError = undefined;
          // Free Pinggy sessions expire after 60 minutes; auto-refresh at 55 minutes
          this.expiresAt = new Date(Date.now() + 59 * 60 * 1000).toISOString();

          serverLogger.info(
            'TunnelInstance',
            `Public zero-token TCP endpoint allocated via ${provider.host}: ${this.publicHost}:${this.publicPort} -> 127.0.0.1:${this.localPort}`
          );

          this.resolvePortWaiters(parsed.port);
          this.verifyExternalEndpoint().catch(() => {});

          if (this.refreshTimeout) clearTimeout(this.refreshTimeout);
          this.refreshTimeout = setTimeout(() => {
            if (!this.isShuttingDown && this.sshClient === conn) {
              serverLogger.info(
                'TunnelInstance',
                `Refreshing anonymous ${provider.host} tunnel before 60-minute expiry for local port ${this.localPort}...`
              );
              this.reload().catch(() => {});
            }
          }, 55 * 60 * 1000);
          this.refreshTimeout.unref();
        });
        stream.on('error', () => {
          // ignore stream-level errors; conn events handle teardown
        });
      });
    });

    conn.on('error', (err) => {
      clearTimeout(allocTimer);
      handleDisconnect(`SSH relay ${provider.host}:${provider.port} error: ${err.message}`);
    });

    conn.on('close', () => {
      clearTimeout(allocTimer);
      handleDisconnect(`SSH relay ${provider.host}:${provider.port} closed.`);
    });

    try {
      conn.connect({
        host: provider.host,
        port: provider.port,
        username: provider.username || 'tcp',
        password: '',
        tryKeyboard: true,
        readyTimeout: 10_000,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 3,
        hostVerifier: () => true,
      });
    } catch (err) {
      clearTimeout(allocTimer);
      handleDisconnect(err instanceof Error ? err.message : String(err));
    }
  }

  public async reload(options?: { preferBackup?: boolean; avoidProviderId?: string }): Promise<TunnelStatus> {
    serverLogger.info('TunnelInstance', `Reloading tunnel check for local port ${this.localPort}...`);
    const previousProviderId = this.activeProvider?.id;
    this.stop();
    try {
      const { execSync } = await import('node:child_process');
      execSync(`pkill -9 -f "bore local ${this.localPort}" || true`, { stdio: 'ignore' });
    } catch {
      // ignore
    }
    (this as { preferredPort?: number | null }).preferredPort = null;
    this.publicPort = null;
    this.publicHost = '';
    this.isVerified = false;
    this.status = 'DISCONNECTED';
    this.hasLoggedBlockedNotice = false;
    this.failedProviderIdsInCycle.clear();

    const selectedProvider = await this.selectReachableProvider({
      forceProbe: true,
      preferBackup: options?.preferBackup,
      avoidProviderId: options?.avoidProviderId || (options?.preferBackup ? previousProviderId : undefined),
    });

    if (!selectedProvider) {
      this.activeProvider = null;
      this.lastError =
        this.refusedProviders[0] || 'Outbound TCP to bore.pub:7835 is blocked by firewall.';
      this.hasLoggedBlockedNotice = true;
      serverLogger.info(
        'TunnelInstance',
        `Public TCP relays unreachable during reload (${this.lastError}); using real host egress & local RDP.`
      );
      return this.getStatus();
    }

    await new Promise((r) => setTimeout(r, 400));
    await this.start({
      forceProbe: false,
      preferBackup: options?.preferBackup,
      avoidProviderId: options?.avoidProviderId || (options?.preferBackup ? previousProviderId : undefined),
    });
    await this.waitForPort(12000);
    return this.getStatus();
  }

  public async waitForPort(timeoutMs = 6000): Promise<number | null> {
    if (this.publicPort) return this.publicPort;
    if (!this.child && this.status === 'DISCONNECTED' && this.lastError) {
      return null;
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve(this.publicPort);
      }, timeoutMs);

      this.portAssignedCallbacks.push((port) => {
        clearTimeout(timer);
        resolve(port);
      });
    });
  }

  public parseTunnelOutput(output: string): void {
    // Strip ANSI escape sequences emitted by bore_cli formatting
    const cleanOutput = output.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
    const lines = cleanOutput.split(/\r?\n/);

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (/\b(error|could not connect|caused by|timed out|connection refused|failed|banned|rate limit|rejected|unauthorized)\b/i.test(line)) {
        this.lastError = line;
        serverLogger.info('TunnelInstance', `Tunnel output notice for port ${this.localPort}: ${line}`);
        continue;
      }

      if (/already in use/i.test(line)) {
        serverLogger.info('TunnelInstance', `Port ${this.preferredPort || 'requested'} already in use. Switching to dynamic port.`);
        (this as { preferredPort?: number | null }).preferredPort = null;
      }

      const portMatch =
        line.match(/remote_port\s*=\s*(\d+)/i) ||
        line.match(/listening at\s+([^:\s]+):(\d+)/i);

      if (portMatch) {
        const parsedHost = portMatch[2] ? portMatch[1] : undefined;
        const portStr = portMatch[2] || portMatch[1];
        const port = parseInt(portStr, 10);
        const provider = this.activeProvider;
        const controlPort = provider?.port || 7835;
        // Skip relay control plane port, never treat it as forwarded RDP remote port
        if (Number.isInteger(port) && port > 0 && port <= 65535 && port !== controlPort && port !== 7835 && port !== this.publicPort) {
          const domain = provider?.host || parsedHost || 'bore.pub';
          const resolvedHost =
            provider?.publicHost ||
            (domain === 'bore.pub'
              ? '159.223.110.159'
              : /^(?:\d{1,3}\.){3}\d{1,3}$/.test(domain)
              ? domain
              : domain);

          this.publicPort = port;
          this.publicHost = resolvedHost;
          this.publicDomain = domain;
          this.status = 'CONNECTED';
          this.isVerified = false;
          this.lastError = undefined;

          if (!provider?.publicHost && domain !== 'bore.pub' && !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(domain)) {
            this.resolveProviderPublicHost({
              id: `${domain}:${controlPort}`,
              label: provider?.label || domain,
              host: domain,
              port: controlPort,
              isBackup: Boolean(provider?.isBackup),
            })
              .then((ip) => {
                if (this.publicPort === port && ip) {
                  this.publicHost = ip;
                }
              })
              .catch(() => {});
          }

          serverLogger.info(
            'TunnelInstance',
            `Public TCP endpoint allocated for local port ${this.localPort}: ${this.publicHost}:${this.publicPort} (provider: ${this.publicDomain}, port: ${this.publicPort})`
          );

          this.resolvePortWaiters(port);

          // Verify endpoint asynchronously
          this.verifyExternalEndpoint().catch(() => {});
        }
      }
    }
  }

  public async verifyExternalEndpoint(): Promise<boolean> {
    const host = this.publicHost;
    const port = this.publicPort;
    if (
      !host ||
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port <= 0 ||
      port > 65535 ||
      !Number.isInteger(this.localPort) ||
      this.localPort <= 0 ||
      this.localPort > 65535
    ) {
      this.isVerified = false;
      return false;
    }

    // 1. Verify local target port accepts X.224 RDP handshake BEFORE trusting remote relay
    const localCheck = await rdpHealthChecker.checkRdp('127.0.0.1', this.localPort, 2000);
    if (!localCheck.connected || !localCheck.rdpNegotiated) {
      this.isVerified = false;
      this.status = 'CONNECTED';
      this.rdpVerification = {
        connected: false,
        latencyMs: localCheck.latencyMs,
        rdpNegotiated: false,
        statusMessage: `Local target 127.0.0.1:${this.localPort} is not responding with X.224 RDP yet.`,
        error: localCheck.error,
      };
      return false;
    }

    // Abort cleanly if tunnel disconnected while local probe was running
    if (this.publicPort !== port || this.publicHost !== host) {
      this.isVerified = false;
      return false;
    }

    // 2. Verify public relay socket & end-to-end X.224 RDP handshake through tunnel
    const socketOk = await this.testSocket(host, port, 5500);
    if (!socketOk) {
      this.isVerified = false;
      if (this.publicPort === port) {
        this.status = 'CONNECTED';
      }
      this.rdpVerification = {
        connected: false,
        latencyMs: 0,
        rdpNegotiated: false,
        statusMessage: `Public endpoint ${host}:${port} did not accept TCP connection.`,
        error: 'PUBLIC_SOCKET_UNREACHABLE',
      };
      return false;
    }

    if (this.publicPort !== port || this.publicHost !== host) {
      this.isVerified = false;
      return false;
    }

    try {
      const result = await rdpHealthChecker.checkRdp(host, port, 6500);
      this.rdpVerification = result;
      if (result.connected && result.rdpNegotiated && this.publicPort === port && this.publicHost === host) {
        this.isVerified = true;
        this.status = 'VERIFIED';
        return true;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.rdpVerification = {
        connected: false,
        latencyMs: 0,
        rdpNegotiated: false,
        statusMessage: `Public RDP handshake failed: ${msg}`,
        error: msg,
      };
    }

    this.isVerified = false;
    if (this.publicPort === port) {
      this.status = 'CONNECTED';
    }
    return false;
  }

  private testSocket(host: string, port: number, timeoutMs = 3000): Promise<boolean> {
    if (!host || typeof port !== 'number' || !Number.isInteger(port) || port <= 0 || port > 65535) {
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      const sock = new net.Socket();
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        sock.destroy();
        resolve(ok);
      };

      sock.setTimeout(timeoutMs);
      sock.on('connect', () => done(true));
      sock.on('timeout', () => done(false));
      sock.on('error', () => done(false));

      try {
        sock.connect(port, host);
      } catch {
        done(false);
      }
    });
  }

  public getStatus(): TunnelStatus {
    const port = this.publicPort;
    const endpoint = port && this.publicHost
      ? `${this.publicHost}:${port}`
      : 'Chưa cấu hình tunnel công khai (Direct TCP bị chặn bởi Cloud Firewall)';
    return {
      active: (this.status === 'CONNECTED' || this.status === 'VERIFIED') && Boolean(this.publicPort),
      publicHost: this.publicHost,
      publicPort: this.publicPort,
      publicEndpoint: endpoint,
      publicDomain: this.publicDomain || undefined,
      tunnelMode: this.activeProvider?.kind,
      expiresAt: this.expiresAt,
      isVerified: this.isVerified,
      status: this.status,
      lastError: this.lastError,
      rdpVerification: this.rdpVerification,
      providerId: this.activeProvider?.id,
      providerLabel: this.activeProvider?.label,
      isBackupProvider: Boolean(this.activeProvider?.isBackup),
      refusedProviders: this.refusedProviders.length > 0 ? [...this.refusedProviders] : undefined,
    };
  }

  public stop(): void {
    this.isShuttingDown = true;
    if (this.restartTimeout) {
      clearTimeout(this.restartTimeout);
      this.restartTimeout = null;
    }
    if (this.refreshTimeout) {
      clearTimeout(this.refreshTimeout);
      this.refreshTimeout = null;
    }
    if (this.sshClient) {
      try {
        this.sshClient.removeAllListeners();
        this.sshClient.end();
        this.sshClient.destroy();
      } catch {
        // ignore
      }
      this.sshClient = null;
    }
    if (this.child) {
      try {
        this.child.stdout?.destroy();
        this.child.stderr?.destroy();
        this.child.kill('SIGKILL');
      } catch {
        // ignore
      }
      this.child = null;
    }
    this.status = 'DISCONNECTED';
  }
}

export class TunnelManager {
  private defaultTunnel: TunnelInstance;
  private vmTunnels: Map<string, TunnelInstance> = new Map();

  constructor(defaultLocalPort = 3389) {
    // Default tunnel uses preferredPort 41735 for backwards-compatibility with existing Debian 12 clients
    this.defaultTunnel = new TunnelInstance(defaultLocalPort, 41735);
  }

  public async start(): Promise<void> {
    await this.defaultTunnel.start();
  }

  public async startTunnelForVm(
    vmId: string,
    localPort: number,
    options?: { preferNewPort?: boolean; preferBackup?: boolean }
  ): Promise<TunnelStatus> {
    if (vmId === 'vm-moon-win-01' && localPort === this.defaultTunnel.localPort && !this.vmTunnels.has(vmId)) {
      await this.defaultTunnel.start({ preferBackup: options?.preferBackup });
      await this.defaultTunnel.waitForPort(12000);
      return this.defaultTunnel.getStatus();
    }
    let instance = this.vmTunnels.get(vmId);
    if (!instance || instance.localPort !== localPort) {
      if (instance) {
        instance.stop();
      }
      // For Windows 7 or preferNewPort, NEVER use 41735! Request a brand new dynamic port
      const preferredPort = options?.preferNewPort ? null : vmId === 'vm-moon-win-01' ? 41735 : null;
      instance = new TunnelInstance(localPort, preferredPort);
      this.vmTunnels.set(vmId, instance);
    }

    await instance.start({ preferBackup: options?.preferBackup });
    await instance.waitForPort(12000);
    return instance.getStatus();
  }

  public getStatus(vmId?: string): TunnelStatus {
    if (vmId && this.vmTunnels.has(vmId)) {
      return this.vmTunnels.get(vmId)!.getStatus();
    }
    if (vmId && vmId !== 'vm-moon-win-01') {
      return {
        active: false,
        publicHost: '',
        publicPort: null,
        publicEndpoint: 'Chưa cấu hình tunnel công khai (Direct TCP bị chặn bởi Cloud Firewall)',
        isVerified: false,
        status: 'DISCONNECTED',
      };
    }
    return this.defaultTunnel.getStatus();
  }

  public async reloadTunnel(
    vmId?: string,
    localPort?: number,
    options?: { preferBackup?: boolean; avoidProviderId?: string }
  ): Promise<TunnelStatus> {
    if (vmId && this.vmTunnels.has(vmId)) {
      const existing = this.vmTunnels.get(vmId)!;
      return await existing.reload(options);
    } else if (vmId && vmId === 'vm-moon-win-01' && (!localPort || localPort === this.defaultTunnel.localPort)) {
      return await this.defaultTunnel.reload(options);
    } else if (vmId && localPort) {
      const newInst = new TunnelInstance(localPort, null);
      this.vmTunnels.set(vmId, newInst);
      return await newInst.reload(options);
    }
    return await this.defaultTunnel.reload(options);
  }

  public async verifyExternalEndpoint(vmId?: string): Promise<boolean> {
    if (vmId && this.vmTunnels.has(vmId)) {
      return this.vmTunnels.get(vmId)!.verifyExternalEndpoint();
    }
    return this.defaultTunnel.verifyExternalEndpoint();
  }

  public stop(vmId?: string): void {
    if (vmId && this.vmTunnels.has(vmId)) {
      this.vmTunnels.get(vmId)!.stop();
      this.vmTunnels.delete(vmId);
      return;
    }
    this.defaultTunnel.stop();
    for (const inst of this.vmTunnels.values()) {
      inst.stop();
    }
    this.vmTunnels.clear();
  }
}

export const tunnelManager = new TunnelManager(3389);
