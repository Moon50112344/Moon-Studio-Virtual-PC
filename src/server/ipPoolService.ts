import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { serverLogger } from './logger';
import { maskIpAddress } from '../utils/ipMask';
import {
  GatewayProbeResult,
  ProxyGatewayProtocol,
  UpstreamGatewayConfig,
  isBlockedInternalOrReservedIp,
  isValidIpAddress,
  probeGatewayOutboundIp,
  resolveCountryNameFromCode,
  vmProxyBridgeManager,
} from './vmProxyBridge';

export type IpSelectionMode = 'random' | 'select_available' | 'use_my_ip' | 'import_my_ip' | 'private_only';
export type IpRecordStatus = 'AVAILABLE' | 'RESERVED' | 'ASSIGNED' | 'EXPIRED' | 'DISABLED';
export type IpType = 'host_egress' | 'datacenter' | 'residential' | 'isp' | 'floating_ip' | 'user_imported' | 'private_subnet_only';
export type RoutingCapability = 'host_nat_only' | 'dedicated_proxy_tunnel' | 'dedicated_interface';

export interface EncryptedVaultPayload {
  iv: string;
  tag: string;
  ciphertext: string;
  keyVersion: number;
}

export interface IpPoolRecord {
  id: string;
  ipAddress: string;
  port: number | null;
  protocol: ProxyGatewayProtocol;
  countryCode: string;
  countryName: string;
  region: string;
  provider: string;
  ipType: IpType;
  routingCapability: RoutingCapability;
  exclusive: boolean;
  status: IpRecordStatus;
  userId: string | null;
  vmId: string | null;
  vmPrivateIp: string | null;
  createdAt: string;
  reservedAt: string | null;
  assignedAt: string | null;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  verifiedOutboundIp: string | null;
  verifiedCountry: string | null;
  verificationError: string | null;
  latencyMs: number | null;
  hasAuth: boolean;
  encryptedAuth: EncryptedVaultPayload | null;
  notes?: string;
}

export interface PublicIpPoolRecord {
  id: string;
  ipAddress: string;
  port: number | null;
  protocol: ProxyGatewayProtocol;
  countryCode: string;
  countryName: string;
  region: string;
  provider: string;
  ipType: IpType;
  routingCapability: RoutingCapability;
  exclusive: boolean;
  status: IpRecordStatus;
  userId: string | null;
  vmId: string | null;
  vmPrivateIp: string | null;
  createdAt: string;
  reservedAt: string | null;
  assignedAt: string | null;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  verifiedOutboundIp: string | null;
  verifiedCountry: string | null;
  verificationError: string | null;
  latencyMs: number | null;
  hasAuth: boolean;
  notes?: string;
}

export interface NetworkIpRequestInput {
  mode?: IpSelectionMode | string | null;
  ipRecordId?: string | null;
  countryCode?: string | null;
  provider?: string | null;
  strictCountry?: boolean | null;
  requireDedicatedIp?: boolean | null;
  autoFallbackOnConflict?: boolean | null;
  leaseDurationMinutes?: number | null;
  useMyIpGatewayPort?: number | null;
  useMyIpProtocol?: ProxyGatewayProtocol | string | null;
  importConfig?: {
    ipAddress?: string | null;
    port?: number | null;
    protocol?: ProxyGatewayProtocol | string | null;
    countryCode?: string | null;
    region?: string | null;
    provider?: string | null;
    ipType?: IpType | string | null;
    username?: string | null;
    password?: string | null;
    token?: string | null;
    notes?: string | null;
  } | null;
}

export interface NormalizedNetworkIpRequest {
  mode: IpSelectionMode;
  ipRecordId: string | null;
  countryCode: string;
  provider: string;
  strictCountry: boolean;
  requireDedicatedIp: boolean;
  autoFallbackOnConflict: boolean;
  leaseDurationMinutes: number | null;
  useMyIpGatewayPort: number | null;
  useMyIpProtocol: ProxyGatewayProtocol;
  defaultProtocol: ProxyGatewayProtocol;
  defaultPort: number | null;
  appliedDefaults: string[];
}

export interface VmNetworkAssignment {
  ipRecordId: string | null;
  selectionMode: IpSelectionMode;
  dedicatedIpAssigned: boolean;
  assignedIp: string;
  assignedPublicIp: string | null;
  assignedPort: number | null;
  protocol: ProxyGatewayProtocol | 'shared-nat' | 'private-isolated';
  countryCode: string;
  countryName: string;
  region: string;
  provider: string;
  ipType: IpType | 'shared_nat_egress';
  routingCapability: RoutingCapability;
  status: 'RESERVED' | 'ASSIGNED' | 'EXPIRED' | 'UNASSIGNED';
  privateIp: string;
  privateSubnetCidr: string;
  privateGatewayIp: string;
  hostEgressIp: string | null;
  hostEgressMasked?: string | null;
  clientPublicIp: string;
  outboundVerifiedIp: string | null;
  outboundVerifiedCountry: string | null;
  outboundMatchesAssigned: boolean;
  bridgePort: number | null;
  assignedAt: string;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  routingNotice: string;
  appliedDefaults: string[];
}

export interface ImportIpPayload {
  ipAddress: string;
  port?: number | null;
  protocol?: ProxyGatewayProtocol | string | null;
  countryCode?: string | null;
  region?: string | null;
  provider?: string | null;
  ipType?: IpType | string | null;
  username?: string | null;
  password?: string | null;
  token?: string | null;
  notes?: string | null;
  leaseDurationMinutes?: number | null;
  userId?: string | null;
}

export interface EditVmIpPayload {
  vmId: string;
  ipAddress?: string | null;
  port?: number | null;
  protocol?: ProxyGatewayProtocol | string | null;
  countryCode?: string | null;
  region?: string | null;
  provider?: string | null;
  username?: string | null;
  password?: string | null;
  token?: string | null;
  notes?: string | null;
  keepExistingCredentials?: boolean;
}

export interface ProbeFnOverride {
  (upstream: UpstreamGatewayConfig): Promise<GatewayProbeResult>;
}

const VALID_MODES = new Set<IpSelectionMode>(['random', 'select_available', 'use_my_ip', 'import_my_ip', 'private_only']);
const VALID_PROTOCOLS = new Set<ProxyGatewayProtocol>(['direct-host', 'http', 'https', 'socks5', 'direct-routed']);

export function defaultPortForProtocol(protocol: ProxyGatewayProtocol): number | null {
  switch (protocol) {
    case 'http':
      return 8080;
    case 'socks5':
      return 1080;
    case 'https':
      return 443;
    case 'direct-host':
    case 'direct-routed':
    default:
      return null;
  }
}

export function normalizeAndApplyNetworkDefaults(
  rawInput?: NetworkIpRequestInput | null
): NormalizedNetworkIpRequest {
  const input = rawInput || {};
  const appliedDefaults: string[] = [];

  let mode: IpSelectionMode = 'random';
  if (typeof input.mode === 'string' && VALID_MODES.has(input.mode.trim() as IpSelectionMode)) {
    mode = input.mode.trim() as IpSelectionMode;
  } else {
    appliedDefaults.push('mode=random');
  }

  const ipRecordId =
    typeof input.ipRecordId === 'string' && input.ipRecordId.trim().length > 0
      ? input.ipRecordId.trim()
      : null;

  let countryCode = 'ANY';
  if (typeof input.countryCode === 'string' && input.countryCode.trim().length > 0) {
    countryCode = input.countryCode.trim().toUpperCase();
  } else {
    appliedDefaults.push('countryCode=ANY');
  }

  let provider = 'ANY';
  if (typeof input.provider === 'string' && input.provider.trim().length > 0) {
    provider = input.provider.trim();
  } else {
    appliedDefaults.push('provider=ANY');
  }

  const strictCountry = typeof input.strictCountry === 'boolean' ? input.strictCountry : false;
  if (typeof input.strictCountry !== 'boolean') {
    appliedDefaults.push('strictCountry=false');
  }

  // Dedicated modes NEVER silently fall back to Host Public IP.
  // Only explicit `mode: 'private_only'` permits operating without a dedicated public IP.
  const requireDedicatedIp = mode !== 'private_only';
  if (typeof input.requireDedicatedIp !== 'boolean') {
    appliedDefaults.push(`requireDedicatedIp=${requireDedicatedIp}`);
  }

  let autoFallbackOnConflict: boolean;
  if (typeof input.autoFallbackOnConflict === 'boolean') {
    autoFallbackOnConflict = input.autoFallbackOnConflict;
  } else {
    autoFallbackOnConflict = mode !== 'select_available';
    appliedDefaults.push(`autoFallbackOnConflict=${autoFallbackOnConflict}`);
  }

  const leaseDurationMinutes =
    typeof input.leaseDurationMinutes === 'number' &&
    Number.isFinite(input.leaseDurationMinutes) &&
    input.leaseDurationMinutes > 0
      ? Math.round(input.leaseDurationMinutes)
      : null;

  const useMyIpGatewayPort =
    typeof input.useMyIpGatewayPort === 'number' &&
    Number.isInteger(input.useMyIpGatewayPort) &&
    input.useMyIpGatewayPort > 0 &&
    input.useMyIpGatewayPort <= 65535
      ? input.useMyIpGatewayPort
      : null;

  let useMyIpProtocol: ProxyGatewayProtocol = 'http';
  if (
    typeof input.useMyIpProtocol === 'string' &&
    VALID_PROTOCOLS.has(input.useMyIpProtocol.trim() as ProxyGatewayProtocol)
  ) {
    useMyIpProtocol = input.useMyIpProtocol.trim() as ProxyGatewayProtocol;
  } else {
    appliedDefaults.push('useMyIpProtocol=http');
  }

  const defaultProtocol: ProxyGatewayProtocol = 'http';
  const defaultPort = defaultPortForProtocol(defaultProtocol);
  appliedDefaults.push(`protocol=${defaultProtocol}`, `port=${defaultPort}`);

  return {
    mode,
    ipRecordId,
    countryCode,
    provider,
    strictCountry,
    requireDedicatedIp,
    autoFallbackOnConflict,
    leaseDurationMinutes,
    useMyIpGatewayPort,
    useMyIpProtocol,
    defaultProtocol,
    defaultPort,
    appliedDefaults,
  };
}

export class IpPoolError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(code: string, statusCode: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class IpPoolService {
  private registryPath: string;
  private vaultKeyPath: string;
  private vaultKey: Buffer | null = null;
  private records: Map<string, IpPoolRecord> = new Map();
  private vmSlotMap: Map<string, number> = new Map();
  private mutexTail: Promise<void> = Promise.resolve();
  private hostEgressInfo: {
    ip: string | null;
    countryCode: string | null;
    countryName: string | null;
    region: string | null;
    org: string | null;
    probedAt: string | null;
  } = {
    ip: null,
    countryCode: null,
    countryName: null,
    region: null,
    org: null,
    probedAt: null,
  };
  private probeOverride: ProbeFnOverride | null = null;
  private allowPrivateGatewaysForTest = false;
  private expiryReaperInterval: NodeJS.Timeout | null = null;

  constructor(options?: {
    dataDir?: string;
    probeOverride?: ProbeFnOverride;
    allowPrivateGatewaysForTest?: boolean;
  }) {
    const dataDir = options?.dataDir || path.resolve(process.cwd(), 'data');
    try {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    } catch {
      // ignore
    }
    this.registryPath = path.join(dataDir, 'ip-registry.json');
    this.vaultKeyPath = path.join(dataDir, '.ip-vault.key');
    this.probeOverride = options?.probeOverride || null;
    this.allowPrivateGatewaysForTest =
      Boolean(options?.allowPrivateGatewaysForTest) || process.env.ALLOW_LOCAL_PROXY_FOR_TEST === 'true';

    this.loadRegistry();
  }

  public setProbeOverride(fn: ProbeFnOverride | null): void {
    this.probeOverride = fn;
  }

  public setAllowPrivateGatewaysForTest(allow: boolean): void {
    this.allowPrivateGatewaysForTest = allow;
  }

  private getOrCreateVaultKey(): Buffer {
    if (this.vaultKey) return this.vaultKey;
    const envSecret = process.env.IP_VAULT_SECRET?.trim();
    let passphrase: string;
    if (envSecret && envSecret.length >= 16) {
      passphrase = envSecret;
    } else if (fs.existsSync(this.vaultKeyPath)) {
      passphrase = fs.readFileSync(this.vaultKeyPath, 'utf8').trim();
    } else {
      passphrase = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(this.vaultKeyPath, passphrase, { encoding: 'utf8', mode: 0o600 });
    }
    serverLogger.registerSecret(passphrase);
    this.vaultKey = crypto.scryptSync(passphrase, 'moon-studio-ip-vault-v1', 32);
    return this.vaultKey;
  }

  public encryptAuthSecret(secretObj: { username?: string; password?: string; token?: string }): EncryptedVaultPayload | null {
    const clean = {
      ...(secretObj.username ? { username: secretObj.username } : {}),
      ...(secretObj.password ? { password: secretObj.password } : {}),
      ...(secretObj.token ? { token: secretObj.token } : {}),
    };
    if (!clean.username && !clean.password && !clean.token) {
      return null;
    }
    if (clean.password) serverLogger.registerSecret(clean.password);
    if (clean.token) serverLogger.registerSecret(clean.token);

    const key = this.getOrCreateVaultKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(clean), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
      keyVersion: 1,
    };
  }

  public decryptAuthSecret(payload: EncryptedVaultPayload | null): { username?: string; password?: string; token?: string } {
    if (!payload) return {};
    const key = this.getOrCreateVaultKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    const dec = Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, 'base64')), decipher.final()]);
    const parsed = JSON.parse(dec.toString('utf8')) as { username?: string; password?: string; token?: string };
    if (parsed.password) serverLogger.registerSecret(parsed.password);
    if (parsed.token) serverLogger.registerSecret(parsed.token);
    return parsed;
  }

  private async runProbe(upstream: UpstreamGatewayConfig): Promise<GatewayProbeResult> {
    if (this.probeOverride) {
      return this.probeOverride(upstream);
    }
    return probeGatewayOutboundIp(upstream, { timeoutMs: 4500 });
  }

  public withAllocationLock<T>(task: () => Promise<T>): Promise<T> {
    const prev = this.mutexTail;
    let release!: () => void;
    this.mutexTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(task).finally(() => release());
  }

  private loadRegistry(): void {
    try {
      if (!fs.existsSync(this.registryPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.registryPath, 'utf8'));
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.records) ? raw.records : [];
      let strippedLegacyHostIp = false;
      for (const item of list) {
        if (item && typeof item.id === 'string' && typeof item.ipAddress === 'string') {
          if (item.id === 'ip-host-egress-primary' || item.ipType === 'host_egress') {
            strippedLegacyHostIp = true;
            serverLogger.registerSensitiveHostIp(item.ipAddress);
            continue;
          }
          this.records.set(item.id, item as IpPoolRecord);
        }
      }
      if (raw?.slots && typeof raw.slots === 'object') {
        for (const [vmId, slot] of Object.entries(raw.slots)) {
          if (typeof slot === 'number' && Number.isInteger(slot) && slot >= 1) {
            this.vmSlotMap.set(vmId, slot);
          }
        }
      }
      if (strippedLegacyHostIp) {
        this.saveRegistry();
      }
    } catch (err) {
      serverLogger.warn('IPPool', `Failed to load IP registry cleanly: ${err}`);
    }
  }

  private saveRegistry(): void {
    try {
      const payload = {
        version: 1,
        updatedAt: new Date().toISOString(),
        slots: Object.fromEntries(this.vmSlotMap.entries()),
        records: Array.from(this.records.values()),
      };
      const tmpPath = `${this.registryPath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, this.registryPath);
    } catch (err) {
      serverLogger.error('IPPool', `Failed to persist IP registry: ${err}`);
    }
  }

  public toPublicRecord(rec: IpPoolRecord): PublicIpPoolRecord {
    const { encryptedAuth: _omitted, ...safe } = rec;
    return safe;
  }

  public allocatePrivateSubnetForVm(vmId: string): {
    privateIp: string;
    privateGatewayIp: string;
    privateSubnetCidr: string;
  } {
    let slot = this.vmSlotMap.get(vmId);
    if (!slot) {
      const usedSlots = new Set(this.vmSlotMap.values());
      slot = 1;
      while (usedSlots.has(slot)) {
        slot++;
      }
      this.vmSlotMap.set(vmId, slot);
      this.saveRegistry();
    }
    const thirdOctet = Math.floor((slot - 1) / 60);
    const fourthBase = ((slot - 1) % 60) * 4;
    const prefix = `10.200.${thirdOctet}`;
    return {
      privateSubnetCidr: `${prefix}.${fourthBase}/30`,
      privateGatewayIp: `${prefix}.${fourthBase + 1}`,
      privateIp: `${prefix}.${fourthBase + 2}`,
    };
  }

  public releasePrivateSubnetForVm(vmId: string): void {
    if (this.vmSlotMap.delete(vmId)) {
      this.saveRegistry();
    }
  }

  public async initialize(): Promise<void> {
    await this.syncHostEgressAndEnvProviders();
    this.startExpiryReaper();
  }

  public startExpiryReaper(): void {
    if (this.expiryReaperInterval) return;
    this.expiryReaperInterval = setInterval(() => {
      void this.reapExpiredLeases();
    }, 30000);
    this.expiryReaperInterval.unref?.();
  }

  public stopExpiryReaper(): void {
    if (this.expiryReaperInterval) {
      clearInterval(this.expiryReaperInterval);
      this.expiryReaperInterval = null;
    }
  }

  public async reapExpiredLeases(): Promise<number> {
    return this.withAllocationLock(async () => {
      const now = Date.now();
      let changed = 0;
      for (const rec of this.records.values()) {
        if ((rec.status === 'RESERVED' || rec.status === 'ASSIGNED') && rec.expiresAt) {
          const exp = Date.parse(rec.expiresAt);
          if (Number.isFinite(exp) && exp <= now) {
            rec.status = 'EXPIRED';
            rec.vmId = null;
            rec.userId = null;
            rec.vmPrivateIp = null;
            rec.reservedAt = null;
            rec.assignedAt = null;
            changed++;
            serverLogger.info('IPPool', `Lease expired for IP ${rec.ipAddress} [${rec.id}] -> EXPIRED`);
          }
        }
      }
      if (changed > 0) {
        this.saveRegistry();
      }
      return changed;
    });
  }

  public async syncHostEgressAndEnvProviders(): Promise<{
    hostEgressIp: string | null;
    hostEgressMasked: string | null;
    syncedCount: number;
    providersChecked: string[];
  }> {
    const providersChecked: string[] = ['host-egress'];
    let syncedCount = 0;

    // 1. Real Host Egress Probe — strictly internal for masking & collision checks; NEVER inserted into VM IP pool!
    const hostProbe = await this.runProbe({ ipAddress: '127.0.0.1', protocol: 'direct-host' });
    if (hostProbe.reachable && hostProbe.outboundIp) {
      serverLogger.registerSensitiveHostIp(hostProbe.outboundIp);
      this.hostEgressInfo = {
        ip: hostProbe.outboundIp,
        countryCode: hostProbe.countryCode || 'UNKNOWN',
        countryName: hostProbe.countryName || resolveCountryNameFromCode(hostProbe.countryCode),
        region: hostProbe.region || 'Cloud Container Region',
        org: hostProbe.org || 'Host Network Egress',
        probedAt: new Date().toISOString(),
      };
    }

    // Ensure no legacy host_egress record ever lingers in pool
    await this.withAllocationLock(async () => {
      let removed = false;
      for (const [id, rec] of this.records.entries()) {
        if (id === 'ip-host-egress-primary' || rec.ipType === 'host_egress' || (this.hostEgressInfo.ip && rec.ipAddress === this.hostEgressInfo.ip)) {
          this.records.delete(id);
          removed = true;
        }
      }
      if (removed) this.saveRegistry();
    });

    // 2. Optional Static Operator Pool (DEDICATED_IP_POOL_JSON)
    const staticPoolJson = process.env.DEDICATED_IP_POOL_JSON?.trim();
    if (staticPoolJson) {
      providersChecked.push('env-pool');
      try {
        const items = JSON.parse(staticPoolJson);
        if (Array.isArray(items)) {
          for (const rawItem of items) {
            if (!rawItem?.ipAddress) continue;
            const added = await this.upsertProviderIpRecord({
              idPrefix: 'env',
              ipAddress: String(rawItem.ipAddress),
              port: rawItem.port !== undefined ? Number(rawItem.port) : null,
              protocol: rawItem.protocol || 'http',
              countryCode: rawItem.countryCode || 'UNKNOWN',
              region: rawItem.region || 'Configured Pool',
              provider: rawItem.provider || 'env-pool',
              ipType: rawItem.ipType || 'datacenter',
              username: rawItem.username,
              password: rawItem.password,
              token: rawItem.token,
            });
            if (added) syncedCount++;
          }
        }
      } catch (err) {
        serverLogger.warn('IPPool', `Invalid DEDICATED_IP_POOL_JSON: ${err}`);
      }
    }

    // 3. Optional Real Webshare Proxy API Sync
    const webshareKey = process.env.WEBSHARE_API_KEY?.trim();
    if (webshareKey) {
      serverLogger.registerSecret(webshareKey);
      providersChecked.push('webshare');
      try {
        const res = await fetch('https://proxy.webshare.io/api/v2/proxy/list/?mode=direct&page_size=100', {
          headers: { Authorization: `Token ${webshareKey}` },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Array<{
              id?: string;
              proxy_address?: string;
              port?: number;
              username?: string;
              password?: string;
              valid?: boolean;
              country_code?: string;
              city_name?: string;
            }>;
          };
          for (const item of data.results || []) {
            if (!item.proxy_address || item.valid === false) continue;
            const added = await this.upsertProviderIpRecord({
              idPrefix: 'ws',
              ipAddress: item.proxy_address,
              port: item.port || 80,
              protocol: 'http',
              countryCode: item.country_code || 'UNKNOWN',
              region: item.city_name || item.country_code || 'Webshare DC',
              provider: 'webshare',
              ipType: 'datacenter',
              username: item.username,
              password: item.password,
            });
            if (added) syncedCount++;
          }
        } else {
          serverLogger.warn('IPPool', `Webshare sync HTTP ${res.status}`);
        }
      } catch (err) {
        serverLogger.warn('IPPool', `Webshare sync failed: ${err}`);
      }
    }

    // 4. Optional Real Hetzner Cloud Floating IPs Sync
    const hetznerToken = process.env.HETZNER_API_TOKEN?.trim();
    if (hetznerToken) {
      serverLogger.registerSecret(hetznerToken);
      providersChecked.push('hetzner-cloud');
      try {
        const res = await fetch('https://api.hetzner.cloud/v1/floating_ips', {
          headers: { Authorization: `Bearer ${hetznerToken}` },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            floating_ips?: Array<{
              id?: number;
              ip?: string;
              type?: string;
              blocked?: boolean;
              home_location?: {
                country?: string;
                city?: string;
                name?: string;
              };
            }>;
          };
          for (const fip of data.floating_ips || []) {
            if (!fip.ip || fip.blocked || fip.type !== 'ipv4') continue;
            const added = await this.upsertProviderIpRecord({
              idPrefix: 'hz',
              ipAddress: fip.ip,
              port: null,
              protocol: 'direct-routed',
              countryCode: fip.home_location?.country || 'DE',
              region: fip.home_location?.city || fip.home_location?.name || 'Hetzner',
              provider: 'hetzner-cloud',
              ipType: 'floating_ip',
            });
            if (added) syncedCount++;
          }
        } else {
          serverLogger.warn('IPPool', `Hetzner Floating IP sync HTTP ${res.status}`);
        }
      } catch (err) {
        serverLogger.warn('IPPool', `Hetzner Floating IP sync failed: ${err}`);
      }
    }

    const maskedHost = this.hostEgressInfo.ip ? maskIpAddress(this.hostEgressInfo.ip) : null;
    return {
      hostEgressIp: maskedHost,
      hostEgressMasked: maskedHost,
      syncedCount,
      providersChecked,
    };
  }

  private async upsertProviderIpRecord(cfg: {
    idPrefix: string;
    ipAddress: string;
    port: number | null;
    protocol: ProxyGatewayProtocol;
    countryCode: string;
    region: string;
    provider: string;
    ipType: IpType;
    username?: string;
    password?: string;
    token?: string;
  }): Promise<boolean> {
    const cleanIp = cfg.ipAddress.trim();
    if (!isValidIpAddress(cleanIp)) return false;
    if (this.hostEgressInfo.ip && cleanIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()) {
      return false;
    }

    return this.withAllocationLock(async () => {
      const existing = Array.from(this.records.values()).find(
        (r) =>
          r.ipAddress.toLowerCase() === cleanIp.toLowerCase() &&
          (r.port ?? null) === (cfg.port ?? null) &&
          r.status !== 'EXPIRED'
      );
      if (existing) return false;

      const cc = (cfg.countryCode || 'UNKNOWN').trim().toUpperCase();
      const encryptedAuth = this.encryptAuthSecret({
        username: cfg.username,
        password: cfg.password,
        token: cfg.token,
      });
      const id = `ip-${cfg.idPrefix}-${crypto.randomBytes(6).toString('hex')}`;
      const now = new Date().toISOString();
      this.records.set(id, {
        id,
        ipAddress: cleanIp,
        port: cfg.port,
        protocol: cfg.protocol,
        countryCode: cc,
        countryName: resolveCountryNameFromCode(cc),
        region: cfg.region,
        provider: cfg.provider,
        ipType: cfg.ipType,
        routingCapability: cfg.protocol === 'direct-host' ? 'host_nat_only' : 'dedicated_proxy_tunnel',
        exclusive: true,
        status: 'AVAILABLE',
        userId: null,
        vmId: null,
        vmPrivateIp: null,
        createdAt: now,
        reservedAt: null,
        assignedAt: null,
        expiresAt: null,
        lastVerifiedAt: null,
        verifiedOutboundIp: null,
        verifiedCountry: null,
        verificationError: null,
        latencyMs: null,
        hasAuth: Boolean(encryptedAuth),
        encryptedAuth,
      });
      this.saveRegistry();
      return true;
    });
  }

  public async registerAndVerifyImportedIp(payload: ImportIpPayload): Promise<{
    record: PublicIpPoolRecord;
    probe: GatewayProbeResult;
    appliedDefaults: string[];
  }> {
    const appliedDefaults: string[] = [];
    const cleanIp = typeof payload.ipAddress === 'string' ? payload.ipAddress.trim() : '';
    if (!cleanIp || !isValidIpAddress(cleanIp)) {
      throw new IpPoolError('INVALID_IP_FORMAT', 400, 'Địa chỉ IP không đúng định dạng IPv4/IPv6 hợp lệ.');
    }

    if (this.hostEgressInfo.ip && cleanIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()) {
      throw new IpPoolError(
        'HOST_IP_FORBIDDEN',
        409,
        `Không thể sử dụng Public IP của Host (${maskIpAddress(cleanIp)}) làm IP riêng của VM.`
      );
    }

    const ssrfCheck = isBlockedInternalOrReservedIp(cleanIp, {
      allowLoopbackOrPrivateForTest: this.allowPrivateGatewaysForTest,
    });
    if (ssrfCheck.blocked) {
      throw new IpPoolError('BLOCKED_IP_RANGE', 400, ssrfCheck.reason || 'Địa chỉ IP bị từ chối bởi chính sách bảo mật.');
    }

    let protocol: ProxyGatewayProtocol = 'http';
    if (typeof payload.protocol === 'string' && payload.protocol.trim()) {
      const candidateProto = payload.protocol.trim().toLowerCase() as ProxyGatewayProtocol;
      if (!VALID_PROTOCOLS.has(candidateProto) || candidateProto === 'direct-host') {
        throw new IpPoolError(
          'INVALID_PROTOCOL',
          400,
          `Giao thức không hợp lệ: '${payload.protocol}'. Hỗ trợ: http, https, socks5, direct-routed.`
        );
      }
      protocol = candidateProto;
    } else {
      appliedDefaults.push('protocol=http');
    }

    let port: number | null;
    if (payload.port !== undefined && payload.port !== null && String(payload.port).trim() !== '') {
      const parsedPort = Number(payload.port);
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new IpPoolError('INVALID_PORT', 400, 'Cổng proxy/gateway phải nằm trong khoảng 1–65535.');
      }
      port = parsedPort;
    } else {
      port = defaultPortForProtocol(protocol);
      appliedDefaults.push(`port=${port ?? 'none'}`);
    }

    const provider =
      typeof payload.provider === 'string' && payload.provider.trim() ? payload.provider.trim() : 'user-imported';
    if (!payload.provider?.trim()) appliedDefaults.push('provider=user-imported');

    const ipType: IpType =
      payload.ipType === 'datacenter' ||
      payload.ipType === 'residential' ||
      payload.ipType === 'isp' ||
      payload.ipType === 'floating_ip'
        ? payload.ipType
        : 'user_imported';

    // 1. Pre-check duplicate IP before wasting external handshake
    await this.withAllocationLock(async () => {
      const dup = Array.from(this.records.values()).find(
        (r) =>
          r.ipAddress.toLowerCase() === cleanIp.toLowerCase() &&
          (r.port ?? null) === (port ?? null) &&
          r.status !== 'EXPIRED'
      );
      if (dup) {
        throw new IpPoolError(
          'DUPLICATE_IP',
          409,
          `IP ${cleanIp}${port ? `:${port}` : ''} đã tồn tại trong hệ thống (trạng thái: ${dup.status}). Không được phép nhập trùng IP.`,
          { existingId: dup.id, status: dup.status }
        );
      }
    });

    // 2. Real Connectivity & Outbound IP Verification BEFORE saving!
    const upstream: UpstreamGatewayConfig = {
      ipAddress: cleanIp,
      port,
      protocol,
      username: payload.username?.trim() || undefined,
      password: payload.password || undefined,
      token: payload.token?.trim() || undefined,
    };
    const probe = await this.runProbe(upstream);
    if (!probe.reachable || !probe.outboundIp) {
      throw new IpPoolError(
        'IP_VERIFICATION_FAILED',
        422,
        `Không thể kết nối và xác thực IP ${cleanIp}${port ? `:${port}` : ''} qua ${protocol.toUpperCase()}: ${probe.error || 'Gateway unreachable'}. Hệ thống từ chối lưu IP không hoạt động.`,
        { probe }
      );
    }
    if (
      this.hostEgressInfo.ip &&
      probe.outboundIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()
    ) {
      throw new IpPoolError(
        'HOST_IP_ISOLATION_FAILED',
        422,
        `Gateway ${cleanIp}${port ? `:${port}` : ''} có IP đầu ra trùng với Host Egress (${maskIpAddress(this.hostEgressInfo.ip)}). Hệ thống từ chối để bảo đảm cách ly IP riêng cho VM.`
      );
    }

    const verifiedCountry =
      probe.countryCode ||
      (typeof payload.countryCode === 'string' && payload.countryCode.trim()
        ? payload.countryCode.trim().toUpperCase()
        : 'UNKNOWN');
    if (!probe.countryCode && !payload.countryCode?.trim()) {
      appliedDefaults.push('countryCode=UNKNOWN');
    }

    const verifiedRegion =
      probe.region ||
      (typeof payload.region === 'string' && payload.region.trim() ? payload.region.trim() : 'Verified Gateway');

    // Encrypt credentials immediately using AES-256-GCM; NEVER store plaintext passwords or tokens
    const encryptedAuth = this.encryptAuthSecret({
      username: payload.username?.trim() || undefined,
      password: payload.password || undefined,
      token: payload.token?.trim() || undefined,
    });

    const expiresAt =
      typeof payload.leaseDurationMinutes === 'number' &&
      Number.isFinite(payload.leaseDurationMinutes) &&
      payload.leaseDurationMinutes > 0
        ? new Date(Date.now() + payload.leaseDurationMinutes * 60_000).toISOString()
        : null;

    const record = await this.withAllocationLock(async () => {
      // Atomic re-check inside lock to defeat concurrent duplicate import race
      const dup = Array.from(this.records.values()).find(
        (r) =>
          r.ipAddress.toLowerCase() === cleanIp.toLowerCase() &&
          (r.port ?? null) === (port ?? null) &&
          r.status !== 'EXPIRED'
      );
      if (dup) {
        throw new IpPoolError(
          'DUPLICATE_IP',
          409,
          `IP ${cleanIp}${port ? `:${port}` : ''} vừa được đăng ký đồng thời (trạng thái: ${dup.status}).`,
          { existingId: dup.id, status: dup.status }
        );
      }

      const now = new Date().toISOString();
      const rec: IpPoolRecord = {
        id: `ip-imp-${crypto.randomBytes(6).toString('hex')}`,
        ipAddress: cleanIp,
        port,
        protocol,
        countryCode: verifiedCountry,
        countryName: resolveCountryNameFromCode(verifiedCountry),
        region: verifiedRegion,
        provider,
        ipType,
        routingCapability: protocol === 'direct-routed' ? 'dedicated_interface' : 'dedicated_proxy_tunnel',
        exclusive: true,
        status: 'AVAILABLE',
        userId: null,
        vmId: null,
        vmPrivateIp: null,
        createdAt: now,
        reservedAt: null,
        assignedAt: null,
        expiresAt,
        lastVerifiedAt: now,
        verifiedOutboundIp: probe.outboundIp,
        verifiedCountry: probe.countryCode,
        verificationError: null,
        latencyMs: probe.latencyMs,
        hasAuth: Boolean(encryptedAuth),
        encryptedAuth,
        notes: payload.notes?.trim() || undefined,
      };
      this.records.set(rec.id, rec);
      this.saveRegistry();
      return rec;
    });

    serverLogger.info(
      'IPPool',
      `Imported & verified dedicated IP ${record.ipAddress}${record.port ? `:${record.port}` : ''} (${record.protocol}, ${record.countryCode}, outbound=${probe.outboundIp}, hasAuth=${record.hasAuth})`
    );

    return {
      record: this.toPublicRecord(record),
      probe,
      appliedDefaults,
    };
  }

  private getMaskedHostIp(): string | null {
    return this.hostEgressInfo.ip ? maskIpAddress(this.hostEgressInfo.ip) : null;
  }

  private sanitizeClientIpForDisplay(clientPublicIp: string): string {
    const clean = (clientPublicIp || '').trim() || '127.0.0.1';
    if (this.hostEgressInfo.ip && clean.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()) {
      return maskIpAddress(clean);
    }
    return clean;
  }

  private maskIfMatchesHost(ip: string | null | undefined): string | null {
    if (!ip) return null;
    if (this.hostEgressInfo.ip && ip.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()) {
      return maskIpAddress(ip);
    }
    return ip;
  }

  public buildPrivateIsolatedAssignment(
    vmId: string,
    clientPublicIp: string,
    subnet?: { privateIp: string; privateGatewayIp: string; privateSubnetCidr: string },
    expiresIso: string | null = null,
    appliedDefaults: string[] = ['mode=private_only'],
    routingNotice?: string
  ): VmNetworkAssignment {
    const sub = subnet || this.allocatePrivateSubnetForVm(vmId);
    const maskedHost = this.getMaskedHostIp();
    const safeClientIp = this.sanitizeClientIpForDisplay(clientPublicIp);
    const nowIso = new Date().toISOString();

    return {
      ipRecordId: null,
      selectionMode: 'private_only',
      dedicatedIpAssigned: false,
      assignedIp: sub.privateIp,
      assignedPublicIp: null,
      assignedPort: null,
      protocol: 'private-isolated',
      countryCode: 'PRIVATE',
      countryName: 'Isolated Private Subnet',
      region: sub.privateSubnetCidr,
      provider: 'moon-private-subnet',
      ipType: 'private_subnet_only',
      routingCapability: 'host_nat_only',
      status: 'UNASSIGNED',
      privateIp: sub.privateIp,
      privateSubnetCidr: sub.privateSubnetCidr,
      privateGatewayIp: sub.privateGatewayIp,
      hostEgressIp: maskedHost,
      hostEgressMasked: maskedHost,
      clientPublicIp: safeClientIp,
      outboundVerifiedIp: null,
      outboundVerifiedCountry: null,
      outboundMatchesAssigned: false,
      bridgePort: null,
      assignedAt: nowIso,
      expiresAt: expiresIso,
      lastVerifiedAt: null,
      routingNotice:
        routingNotice ||
        `VM hoạt động trên Private Subnet cô lập (${sub.privateIp}, ${sub.privateSubnetCidr}) và chưa gán Public IP riêng. Hệ thống tuyệt đối không dùng Public IP của Host (${maskedHost || 'masked'}) làm IP của VM.`,
      appliedDefaults,
    };
  }

  public async checkUseMyIpCapability(
    clientPublicIp: string,
    options?: { gatewayPort?: number | null; protocol?: ProxyGatewayProtocol | string | null }
  ): Promise<{
    clientPublicIp: string;
    hostEgressIp: string | null;
    hostEgressMasked: string | null;
    clientMatchesHostEgress: boolean;
    canRouteOutboundViaClientIp: boolean;
    verifiedOutboundIp: string | null;
    latencyMs: number | null;
    routingCapability: RoutingCapability;
    explanation: string;
  }> {
    if (!this.hostEgressInfo.ip) {
      await this.syncHostEgressAndEnvProviders();
    }
    const rawHostIp = this.hostEgressInfo.ip;
    const maskedHostIp = this.getMaskedHostIp();
    const clientMatchesHost = Boolean(rawHostIp && clientPublicIp.toLowerCase() === rawHostIp.toLowerCase());
    const safeClientIp = this.sanitizeClientIpForDisplay(clientPublicIp);

    // If user specified an active proxy port on their IP, verify if the host can actually tunnel outbound through it
    const port = options?.gatewayPort;
    const proto = (options?.protocol && VALID_PROTOCOLS.has(options.protocol as ProxyGatewayProtocol)
      ? options.protocol
      : 'http') as ProxyGatewayProtocol;

    if (!clientMatchesHost && port && Number.isInteger(port) && port > 0 && port <= 65535 && proto !== 'direct-host') {
      const blocked = isBlockedInternalOrReservedIp(clientPublicIp, {
        allowLoopbackOrPrivateForTest: this.allowPrivateGatewaysForTest,
      });
      if (!blocked.blocked) {
        const probe = await this.runProbe({
          ipAddress: clientPublicIp,
          port,
          protocol: proto,
        });
        const outboundMatchesHost = Boolean(
          rawHostIp && probe.outboundIp && probe.outboundIp.toLowerCase() === rawHostIp.toLowerCase()
        );
        if (probe.reachable && probe.outboundIp && !outboundMatchesHost) {
          return {
            clientPublicIp: safeClientIp,
            hostEgressIp: maskedHostIp,
            hostEgressMasked: maskedHostIp,
            clientMatchesHostEgress: clientMatchesHost,
            canRouteOutboundViaClientIp: probe.outboundIp === clientPublicIp,
            verifiedOutboundIp: probe.outboundIp,
            latencyMs: probe.latencyMs,
            routingCapability: 'dedicated_proxy_tunnel',
            explanation:
              probe.outboundIp === clientPublicIp
                ? `Đã xác thực proxy gateway ${proto.toUpperCase()} trên IP của bạn (${safeClientIp}:${port}). Lưu lượng outbound của VM sẽ đi qua IP này.`
                : `Kết nối được gateway ${safeClientIp}:${port}, nhưng outbound IP đo được là ${probe.outboundIp} (khác IP client ${safeClientIp}).`,
          };
        }
        return {
          clientPublicIp: safeClientIp,
          hostEgressIp: maskedHostIp,
          hostEgressMasked: maskedHostIp,
          clientMatchesHostEgress: clientMatchesHost,
          canRouteOutboundViaClientIp: false,
          verifiedOutboundIp: null,
          latencyMs: probe.latencyMs,
          routingCapability: 'host_nat_only',
          explanation: outboundMatchesHost
            ? `Cổng ${safeClientIp}:${port} định tuyến trùng về Host Egress (${maskedHostIp || 'masked'}) nên bị từ chối để bảo đảm cách ly IP.`
            : `Không thể kết nối proxy ${proto.toUpperCase()} tại ${safeClientIp}:${port} (${probe.error || 'timeout'}). Không thể dùng IP client làm outbound gateway.`,
        };
      }
    }

    return {
      clientPublicIp: safeClientIp,
      hostEgressIp: maskedHostIp,
      hostEgressMasked: maskedHostIp,
      clientMatchesHostEgress: clientMatchesHost,
      canRouteOutboundViaClientIp: false,
      verifiedOutboundIp: null,
      latencyMs: null,
      routingCapability: 'host_nat_only',
      explanation: clientMatchesHost
        ? `IP kết nối hiện trùng với vùng Host Egress (${maskedHostIp || 'masked'}). Hệ thống cấm cấp IP của Host làm IP riêng cho VM.`
        : `Phát hiện IP của bạn là ${safeClientIp}, trong khi hạ tầng container có Host Egress (${maskedHostIp || 'masked'}). VM không thể mạo danh IP nguồn của bạn trừ khi bạn mở cổng Proxy/Tunnel hợp lệ hoặc dùng tab "Import My IP".`,
    };
  }

  /**
   * Atomically reserves and verifies a dedicated IP for a VM,
   * NEVER returning or silently falling back to Host Public IP.
   */
  public async allocateIpForVm(params: {
    vmId: string;
    userId: string;
    clientPublicIp: string;
    request?: NetworkIpRequestInput | null;
    excludeRecordIds?: string[];
  }): Promise<VmNetworkAssignment> {
    await this.reapExpiredLeases();
    if (!this.hostEgressInfo.ip) {
      await this.syncHostEgressAndEnvProviders();
    }

    const norm = normalizeAndApplyNetworkDefaults(params.request);
    const subnet = this.allocatePrivateSubnetForVm(params.vmId);
    const expiresIso = norm.leaseDurationMinutes
      ? new Date(Date.now() + norm.leaseDurationMinutes * 60_000).toISOString()
      : null;

    // Explicit Private Subnet mode (no Dedicated Public IP, no Host Public IP assigned)
    if (norm.mode === 'private_only') {
      vmProxyBridgeManager.stopBridgeForVm(params.vmId);
      return this.buildPrivateIsolatedAssignment(
        params.vmId,
        params.clientPublicIp,
        subnet,
        expiresIso,
        norm.appliedDefaults
      );
    }

    // Mode 4: Import My IP inline during VM creation or IP change
    if (norm.mode === 'import_my_ip') {
      const imp = params.request?.importConfig;
      if (!imp?.ipAddress) {
        this.releasePrivateSubnetForVm(params.vmId);
        throw new IpPoolError(
          'IMPORT_IP_REQUIRED',
          400,
          'Chế độ "Import My IP" yêu cầu cung cấp địa chỉ IP hoặc sử dụng nút xác thực trước khi tạo VM.'
        );
      }
      let imported: { record: PublicIpPoolRecord; probe: GatewayProbeResult; appliedDefaults: string[] };
      try {
        imported = await this.registerAndVerifyImportedIp({
          ipAddress: imp.ipAddress,
          port: imp.port,
          protocol: imp.protocol,
          countryCode: imp.countryCode,
          region: imp.region,
          provider: imp.provider,
          ipType: imp.ipType,
          username: imp.username,
          password: imp.password,
          token: imp.token,
          notes: imp.notes,
          leaseDurationMinutes: norm.leaseDurationMinutes,
          userId: params.userId,
        });
      } catch (err) {
        this.releasePrivateSubnetForVm(params.vmId);
        throw err;
      }

      return this.lockAndClaimSpecificRecord({
        recordId: imported.record.id,
        vmId: params.vmId,
        userId: params.userId,
        clientPublicIp: params.clientPublicIp,
        selectionMode: 'import_my_ip',
        subnet,
        expiresIso,
        appliedDefaults: [...norm.appliedDefaults, ...imported.appliedDefaults],
      });
    }

    // Mode 3: Use My IP (ONLY succeeds when user IP has a verified reachable gateway that does not route via Host Egress)
    if (norm.mode === 'use_my_ip') {
      const cap = await this.checkUseMyIpCapability(params.clientPublicIp, {
        gatewayPort: norm.useMyIpGatewayPort,
        protocol: norm.useMyIpProtocol,
      });

      if (cap.canRouteOutboundViaClientIp && norm.useMyIpGatewayPort) {
        const impRes = await this.registerAndVerifyImportedIp({
          ipAddress: params.clientPublicIp,
          port: norm.useMyIpGatewayPort,
          protocol: norm.useMyIpProtocol,
          provider: 'client-use-my-ip',
          ipType: 'user_imported',
          leaseDurationMinutes: norm.leaseDurationMinutes,
          userId: params.userId,
        });
        return this.lockAndClaimSpecificRecord({
          recordId: impRes.record.id,
          vmId: params.vmId,
          userId: params.userId,
          clientPublicIp: params.clientPublicIp,
          selectionMode: 'use_my_ip',
          subnet,
          expiresIso,
          appliedDefaults: norm.appliedDefaults,
        });
      }

      this.releasePrivateSubnetForVm(params.vmId);
      throw new IpPoolError(
        'USE_MY_IP_NOT_ROUTABLE',
        422,
        cap.explanation
      );
    }

    // Mode 2: Select Available IP
    if (norm.mode === 'select_available') {
      if (!norm.ipRecordId) {
        this.releasePrivateSubnetForVm(params.vmId);
        throw new IpPoolError('IP_SELECTION_REQUIRED', 400, 'Vui lòng chọn một IP khả dụng trong danh sách.');
      }

      try {
        return await this.lockAndClaimSpecificRecord({
          recordId: norm.ipRecordId,
          vmId: params.vmId,
          userId: params.userId,
          clientPublicIp: params.clientPublicIp,
          selectionMode: 'select_available',
          subnet,
          expiresIso,
          appliedDefaults: norm.appliedDefaults,
        });
      } catch (err) {
        if (
          norm.autoFallbackOnConflict &&
          err instanceof IpPoolError &&
          (err.code === 'IP_NOT_AVAILABLE' || err.code === 'IP_UNREACHABLE')
        ) {
          serverLogger.warn('IPPool', `Selected IP ${norm.ipRecordId} conflicted/failed; retrying another dedicated IP from pool.`);
          // Fall through strictly to Random Dedicated IP pool (NEVER falls back to Host IP)
        } else {
          this.releasePrivateSubnetForVm(params.vmId);
          throw err;
        }
      }
    }

    // Mode 1: Random IP (Default) — STRICTLY dedicated pool only, ZERO fallback to Host Public IP
    const triedIds = new Set<string>(params.excludeRecordIds || []);
    while (true) {
      const candidate = await this.withAllocationLock(async () => {
        const allAvail = Array.from(this.records.values()).filter(
          (r) =>
            r.status === 'AVAILABLE' &&
            r.ipType !== 'host_egress' &&
            (!this.hostEgressInfo.ip || r.ipAddress.toLowerCase() !== this.hostEgressInfo.ip.toLowerCase()) &&
            !triedIds.has(r.id)
        );
        let pool = allAvail;
        if (norm.countryCode !== 'ANY') {
          const byCountry = pool.filter((r) => r.countryCode.toUpperCase() === norm.countryCode);
          if (byCountry.length > 0) {
            pool = byCountry;
          } else if (norm.strictCountry) {
            throw new IpPoolError(
              'NO_AVAILABLE_IP_FOR_COUNTRY',
              409,
              `Không có IP khả dụng cho quốc gia '${norm.countryCode}'.`
            );
          } else {
            norm.appliedDefaults.push(`countryFallback=${norm.countryCode}->ANY`);
          }
        }
        if (norm.provider !== 'ANY') {
          const byProv = pool.filter((r) => r.provider.toLowerCase() === norm.provider.toLowerCase());
          if (byProv.length > 0) pool = byProv;
        }

        if (pool.length === 0) return null;

        const picked = pool[crypto.randomInt(0, pool.length)];
        picked.status = 'RESERVED';
        picked.vmId = params.vmId;
        picked.userId = params.userId;
        picked.vmPrivateIp = subnet.privateIp;
        picked.reservedAt = new Date().toISOString();
        this.saveRegistry();
        return picked;
      });

      if (!candidate) {
        break;
      }

      triedIds.add(candidate.id);
      const auth = this.decryptAuthSecret(candidate.encryptedAuth);
      const probe = await this.runProbe({
        ipAddress: candidate.ipAddress,
        port: candidate.port,
        protocol: candidate.protocol,
        ...auth,
      });

      const hitsHostEgress = Boolean(
        this.hostEgressInfo.ip &&
        probe.outboundIp &&
        probe.outboundIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()
      );

      if (probe.reachable && probe.outboundIp && !hitsHostEgress) {
        return this.finalizeVerifiedReservation(
          candidate.id,
          params.vmId,
          params.userId,
          params.clientPublicIp,
          'random',
          subnet,
          expiresIso,
          probe,
          norm.appliedDefaults
        );
      }

      await this.withAllocationLock(async () => {
        const rec = this.records.get(candidate.id);
        if (rec && rec.vmId === params.vmId) {
          rec.status = 'DISABLED';
          rec.vmId = null;
          rec.userId = null;
          rec.vmPrivateIp = null;
          rec.reservedAt = null;
          rec.verificationError = hitsHostEgress
            ? 'Gateway outbound IP matched host egress (isolated/rejected)'
            : probe.error || 'Failed live connectivity check';
          rec.lastVerifiedAt = new Date().toISOString();
          this.saveRegistry();
        }
      });
      serverLogger.warn(
        'IPPool',
        `Candidate IP ${candidate.ipAddress} [${candidate.id}] failed verification (${hitsHostEgress ? 'matched host egress' : probe.error}); retrying another available IP...`,
        params.vmId
      );
    }

    // Strict Non-Fallback Policy: Never substitute Host Public IP!
    this.releasePrivateSubnetForVm(params.vmId);
    throw new IpPoolError(
      'NO_AVAILABLE_DEDICATED_IP',
      409,
      'Hiện không còn Public IP riêng khả dụng trong pool để cấp cho VM (hệ thống từ chối gán IP của Host để bảo đảm cách ly). Hãy mở "IP Configuration" để Import IP/Proxy hoặc chuyển sang chế độ Private Subnet (10.200.x.2).'
    );
  }

  private async lockAndClaimSpecificRecord(params: {
    recordId: string;
    vmId: string;
    userId: string;
    clientPublicIp: string;
    selectionMode: IpSelectionMode;
    subnet: { privateIp: string; privateGatewayIp: string; privateSubnetCidr: string };
    expiresIso: string | null;
    appliedDefaults: string[];
  }): Promise<VmNetworkAssignment> {
    const reserved = await this.withAllocationLock(async () => {
      const rec = this.records.get(params.recordId);
      if (!rec) {
        throw new IpPoolError('IP_NOT_FOUND', 404, `Không tìm thấy IP '${params.recordId}' trong hệ thống.`);
      }
      if (
        rec.ipType === 'host_egress' ||
        (this.hostEgressInfo.ip && rec.ipAddress.toLowerCase() === this.hostEgressInfo.ip.toLowerCase())
      ) {
        throw new IpPoolError(
          'HOST_IP_FORBIDDEN',
          409,
          `IP ${maskIpAddress(rec.ipAddress)} là IP của Host nên bị cấm gán cho VM.`
        );
      }
      if (rec.status !== 'AVAILABLE') {
        throw new IpPoolError(
          'IP_NOT_AVAILABLE',
          409,
          `IP ${rec.ipAddress} [${rec.id}] hiện không khả dụng (trạng thái: ${rec.status}${rec.vmId ? `, đang gắn với ${rec.vmId}` : ''}).`,
          { status: rec.status, ipRecordId: rec.id }
        );
      }
      rec.status = 'RESERVED';
      rec.vmId = params.vmId;
      rec.userId = params.userId;
      rec.vmPrivateIp = params.subnet.privateIp;
      rec.reservedAt = new Date().toISOString();
      this.saveRegistry();
      return rec;
    });

    const auth = this.decryptAuthSecret(reserved.encryptedAuth);
    const probe = await this.runProbe({
      ipAddress: reserved.ipAddress,
      port: reserved.port,
      protocol: reserved.protocol,
      ...auth,
    });

    const hitsHostEgress = Boolean(
      this.hostEgressInfo.ip &&
      probe.outboundIp &&
      probe.outboundIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()
    );

    if (!probe.reachable || !probe.outboundIp || hitsHostEgress) {
      await this.withAllocationLock(async () => {
        const rec = this.records.get(reserved.id);
        if (rec && rec.vmId === params.vmId) {
          rec.status = 'DISABLED';
          rec.vmId = null;
          rec.userId = null;
          rec.vmPrivateIp = null;
          rec.reservedAt = null;
          rec.verificationError = hitsHostEgress
            ? 'Gateway outbound IP matched host egress'
            : probe.error || 'Selected IP failed connectivity check';
          rec.lastVerifiedAt = new Date().toISOString();
          this.saveRegistry();
        }
      });
      throw new IpPoolError(
        hitsHostEgress ? 'HOST_IP_ISOLATION_FAILED' : 'IP_UNREACHABLE',
        422,
        hitsHostEgress
          ? `IP ${reserved.ipAddress} thoát mạng trùng Host Egress nên đã bị từ chối.`
          : `IP ${reserved.ipAddress} không phản hồi khi kiểm tra kết nối: ${probe.error || 'unreachable'}.`
      );
    }

    return this.finalizeVerifiedReservation(
      reserved.id,
      params.vmId,
      params.userId,
      params.clientPublicIp,
      params.selectionMode,
      params.subnet,
      params.expiresIso,
      probe,
      params.appliedDefaults
    );
  }

  private async finalizeVerifiedReservation(
    recordId: string,
    vmId: string,
    _userId: string,
    clientPublicIp: string,
    selectionMode: IpSelectionMode,
    subnet: { privateIp: string; privateGatewayIp: string; privateSubnetCidr: string },
    expiresIso: string | null,
    probe: GatewayProbeResult,
    appliedDefaults: string[]
  ): Promise<VmNetworkAssignment> {
    const rec = await this.withAllocationLock(async () => {
      const target = this.records.get(recordId);
      if (!target || target.vmId !== vmId) {
        throw new IpPoolError('IP_RESERVATION_LOST', 409, 'Reservation IP đã thay đổi trong lúc xác thực.');
      }
      const now = new Date().toISOString();
      target.status = 'ASSIGNED';
      target.assignedAt = now;
      if (expiresIso && !target.expiresAt) {
        target.expiresAt = expiresIso;
      }
      if (probe.countryCode && target.countryCode === 'UNKNOWN') {
        target.countryCode = probe.countryCode;
        target.countryName = probe.countryName || resolveCountryNameFromCode(probe.countryCode);
      }
      if (probe.region && target.region === 'Configured Pool') {
        target.region = probe.region;
      }
      target.lastVerifiedAt = now;
      target.verifiedOutboundIp = probe.outboundIp;
      target.verifiedCountry = probe.countryCode;
      target.verificationError = null;
      target.latencyMs = probe.latencyMs;
      this.saveRegistry();
      return target;
    });

    // Spin up per-VM local bridge when protocol uses a proxy tunnel
    let bridgePort: number | null = null;
    if (rec.protocol === 'http' || rec.protocol === 'https' || rec.protocol === 'socks5') {
      const auth = this.decryptAuthSecret(rec.encryptedAuth);
      const bridge = await vmProxyBridgeManager.ensureBridgeForVm(vmId, {
        ipAddress: rec.ipAddress,
        port: rec.port,
        protocol: rec.protocol,
        ...auth,
      });
      bridgePort = bridge?.listenPort ?? null;
    } else {
      vmProxyBridgeManager.stopBridgeForVm(vmId);
    }

    const outboundMatches = Boolean(probe.outboundIp && probe.outboundIp === rec.ipAddress);
    const maskedHost = this.getMaskedHostIp();
    const safeClientIp = this.sanitizeClientIpForDisplay(clientPublicIp);
    const safeOutbound = this.maskIfMatchesHost(probe.outboundIp);
    const notice =
      rec.routingCapability === 'dedicated_proxy_tunnel'
        ? `Đã gán Dedicated IP ${rec.ipAddress}${rec.port ? `:${rec.port}` : ''} (${rec.protocol.toUpperCase()} · ${rec.countryCode}) qua local bridge 127.0.0.1:${bridgePort}. Outbound IP thật: ${safeOutbound || rec.ipAddress}.`
        : `Đã gán Dedicated IP ${rec.ipAddress} (${rec.countryCode} · ${rec.provider}).`;

    return {
      ipRecordId: rec.id,
      selectionMode,
      dedicatedIpAssigned: true,
      assignedIp: rec.ipAddress,
      assignedPublicIp: rec.ipAddress,
      assignedPort: rec.port,
      protocol: rec.protocol,
      countryCode: rec.countryCode,
      countryName: rec.countryName,
      region: rec.region,
      provider: rec.provider,
      ipType: rec.ipType,
      routingCapability: rec.routingCapability,
      status: 'ASSIGNED',
      privateIp: subnet.privateIp,
      privateSubnetCidr: subnet.privateSubnetCidr,
      privateGatewayIp: subnet.privateGatewayIp,
      hostEgressIp: maskedHost,
      hostEgressMasked: maskedHost,
      clientPublicIp: safeClientIp,
      outboundVerifiedIp: safeOutbound,
      outboundVerifiedCountry: probe.countryCode,
      outboundMatchesAssigned: outboundMatches,
      bridgePort,
      assignedAt: rec.assignedAt || new Date().toISOString(),
      expiresAt: rec.expiresAt,
      lastVerifiedAt: rec.lastVerifiedAt,
      routingNotice: notice,
      appliedDefaults,
    };
  }

  /**
   * Non-destructive Change IP: reserves + verifies the NEW IP FIRST while keeping VM disk,
   * home directory, and old IP intact; automatically rolls back if the new IP cannot be allocated/verified.
   */
  public async changeVmIp(params: {
    vmId: string;
    userId: string;
    clientPublicIp: string;
    request?: NetworkIpRequestInput | null;
    currentAssignment?: VmNetworkAssignment | null;
  }): Promise<{
    assignment: VmNetworkAssignment;
    previousRecordId: string | null;
    previousPublicIp: string | null;
  }> {
    const oldRecordId = params.currentAssignment?.ipRecordId || null;
    const oldPublicIp = params.currentAssignment?.assignedPublicIp || null;
    const norm = normalizeAndApplyNetworkDefaults(params.request);
    const subnet = this.allocatePrivateSubnetForVm(params.vmId);

    // Switching explicitly to Private Subnet Only releases any old dedicated IP back to pool without touching VM data
    if (norm.mode === 'private_only') {
      if (oldRecordId) {
        await this.releaseSpecificRecordForVm(oldRecordId, params.vmId);
      }
      vmProxyBridgeManager.stopBridgeForVm(params.vmId);
      return {
        assignment: this.buildPrivateIsolatedAssignment(
          params.vmId,
          params.clientPublicIp,
          subnet,
          null,
          norm.appliedDefaults
        ),
        previousRecordId: oldRecordId,
        previousPublicIp: oldPublicIp,
      };
    }

    // Allocate & verify replacement IP BEFORE touching oldRecordId (so failure leaves existing IP intact!)
    const excludeIds = oldRecordId && norm.mode === 'random' ? [oldRecordId] : [];
    const nextAssignment = await this.allocateIpForVm({
      vmId: params.vmId,
      userId: params.userId,
      clientPublicIp: params.clientPublicIp,
      request: params.request,
      excludeRecordIds: excludeIds,
    });

    if (oldRecordId && oldRecordId !== nextAssignment.ipRecordId) {
      await this.releaseSpecificRecordForVm(oldRecordId, params.vmId);
    }

    serverLogger.info(
      'IPPool',
      `Non-destructive Change IP for VM ${params.vmId}: ${oldPublicIp || subnet.privateIp} -> ${nextAssignment.assignedPublicIp || nextAssignment.privateIp}`,
      params.vmId
    );

    return {
      assignment: nextAssignment,
      previousRecordId: oldRecordId,
      previousPublicIp: oldPublicIp,
    };
  }

  /**
   * Non-destructive Edit IP: updates gateway/port/protocol/metadata/credentials for a VM's active IP,
   * probing connectivity BEFORE committing. On probe failure, preserves old working config (auto-rollback).
   */
  public async editVmIp(
    payload: EditVmIpPayload,
    currentAssignment?: VmNetworkAssignment | null
  ): Promise<{
    record: PublicIpPoolRecord;
    assignment: VmNetworkAssignment;
    probe: GatewayProbeResult;
  }> {
    const rec =
      (currentAssignment?.ipRecordId ? this.records.get(currentAssignment.ipRecordId) : undefined) ||
      Array.from(this.records.values()).find((r) => r.vmId === payload.vmId);

    if (!rec) {
      throw new IpPoolError(
        'VM_HAS_NO_DEDICATED_IP',
        404,
        'VM hiện chưa gắn Dedicated Public IP nào để chỉnh sửa. Hãy dùng "Đổi / Gán IP mới" hoặc "Import My IP".'
      );
    }

    const nextIp =
      typeof payload.ipAddress === 'string' && payload.ipAddress.trim()
        ? payload.ipAddress.trim()
        : rec.ipAddress;
    if (!isValidIpAddress(nextIp)) {
      throw new IpPoolError('INVALID_IP_FORMAT', 400, 'Địa chỉ IP mới không đúng định dạng IPv4/IPv6.');
    }
    if (this.hostEgressInfo.ip && nextIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()) {
      throw new IpPoolError(
        'HOST_IP_FORBIDDEN',
        409,
        `Không thể gán Host Public IP (${maskIpAddress(nextIp)}) làm IP riêng của VM.`
      );
    }
    const ssrf = isBlockedInternalOrReservedIp(nextIp, {
      allowLoopbackOrPrivateForTest: this.allowPrivateGatewaysForTest,
    });
    if (ssrf.blocked) {
      throw new IpPoolError('BLOCKED_IP_RANGE', 400, ssrf.reason || 'Địa chỉ IP bị từ chối bởi chính sách bảo mật.');
    }

    let nextProto = rec.protocol;
    if (typeof payload.protocol === 'string' && payload.protocol.trim()) {
      const candidate = payload.protocol.trim().toLowerCase() as ProxyGatewayProtocol;
      if (!VALID_PROTOCOLS.has(candidate) || candidate === 'direct-host') {
        throw new IpPoolError('INVALID_PROTOCOL', 400, `Giao thức '${payload.protocol}' không hợp lệ.`);
      }
      nextProto = candidate;
    }

    let nextPort = rec.port;
    if (payload.port !== undefined) {
      if (payload.port === null || String(payload.port).trim() === '') {
        nextPort = defaultPortForProtocol(nextProto);
      } else {
        const parsed = Number(payload.port);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
          throw new IpPoolError('INVALID_PORT', 400, 'Cổng proxy/gateway phải trong khoảng 1–65535.');
        }
        nextPort = parsed;
      }
    }

    // Duplicate check against other active records
    const dup = Array.from(this.records.values()).find(
      (other) =>
        other.id !== rec.id &&
        other.ipAddress.toLowerCase() === nextIp.toLowerCase() &&
        (other.port ?? null) === (nextPort ?? null) &&
        other.status !== 'EXPIRED'
    );
    if (dup) {
      throw new IpPoolError(
        'DUPLICATE_IP',
        409,
        `IP ${nextIp}${nextPort ? `:${nextPort}` : ''} đã tồn tại trong pool [${dup.id}].`
      );
    }

    const existingAuth = this.decryptAuthSecret(rec.encryptedAuth);
    const hasNewCreds = Boolean(payload.username?.trim() || payload.password || payload.token?.trim());
    const nextAuth = hasNewCreds
      ? {
          username: payload.username?.trim() || existingAuth.username,
          password: payload.password || existingAuth.password,
          token: payload.token?.trim() || existingAuth.token,
        }
      : payload.keepExistingCredentials === false
      ? {}
      : existingAuth;

    // Probe edited target BEFORE mutating stored record or stopping live bridge (automatic rollback if probe fails)
    const probe = await this.runProbe({
      ipAddress: nextIp,
      port: nextPort,
      protocol: nextProto,
      ...nextAuth,
    });

    const hitsHostEgress = Boolean(
      this.hostEgressInfo.ip &&
      probe.outboundIp &&
      probe.outboundIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()
    );

    if (!probe.reachable || !probe.outboundIp || hitsHostEgress) {
      throw new IpPoolError(
        hitsHostEgress ? 'HOST_IP_ISOLATION_FAILED' : 'IP_EDIT_PROBE_FAILED_ROLLED_BACK',
        422,
        hitsHostEgress
          ? `Cấu hình IP sau khi sửa thoát mạng trùng Host Egress (${this.getMaskedHostIp()}). Đã tự động rollback về IP cũ ${rec.ipAddress}.`
          : `Kiểm tra IP mới ${nextIp}${nextPort ? `:${nextPort}` : ''} thất bại (${probe.error || 'unreachable'}). Đã tự động giữ nguyên IP hoạt động trước đó (${rec.ipAddress}).`
      );
    }

    const nextCountry =
      (typeof payload.countryCode === 'string' && payload.countryCode.trim()
        ? payload.countryCode.trim().toUpperCase()
        : null) ||
      probe.countryCode ||
      rec.countryCode;
    const nextRegion =
      (typeof payload.region === 'string' && payload.region.trim() ? payload.region.trim() : null) ||
      probe.region ||
      rec.region;
    const nextProvider =
      typeof payload.provider === 'string' && payload.provider.trim() ? payload.provider.trim() : rec.provider;
    const nextEncrypted = this.encryptAuthSecret(nextAuth);

    const updatedRec = await this.withAllocationLock(async () => {
      const target = this.records.get(rec.id);
      if (!target) {
        throw new IpPoolError('IP_NOT_FOUND', 404, 'Bản ghi IP đã bị xóa.');
      }
      target.ipAddress = nextIp;
      target.port = nextPort;
      target.protocol = nextProto;
      target.countryCode = nextCountry;
      target.countryName = resolveCountryNameFromCode(nextCountry);
      target.region = nextRegion;
      target.provider = nextProvider;
      target.routingCapability = nextProto === 'direct-routed' ? 'dedicated_interface' : 'dedicated_proxy_tunnel';
      target.hasAuth = Boolean(nextEncrypted);
      target.encryptedAuth = nextEncrypted;
      target.lastVerifiedAt = new Date().toISOString();
      target.verifiedOutboundIp = probe.outboundIp;
      target.verifiedCountry = probe.countryCode;
      target.verificationError = null;
      target.latencyMs = probe.latencyMs;
      if (typeof payload.notes === 'string') {
        target.notes = payload.notes.trim() || undefined;
      }
      this.saveRegistry();
      return target;
    });

    const subnet = this.allocatePrivateSubnetForVm(payload.vmId);
    const assignment = await this.finalizeVerifiedReservation(
      updatedRec.id,
      payload.vmId,
      updatedRec.userId || '127.0.0.1',
      currentAssignment?.clientPublicIp || updatedRec.userId || '127.0.0.1',
      currentAssignment?.selectionMode || 'select_available',
      subnet,
      updatedRec.expiresAt,
      probe,
      ['edited=true']
    );

    serverLogger.info(
      'IPPool',
      `Edited IP for VM ${payload.vmId}: ${updatedRec.ipAddress}${updatedRec.port ? `:${updatedRec.port}` : ''} (${updatedRec.countryCode})`,
      payload.vmId
    );

    return {
      record: this.toPublicRecord(updatedRec),
      assignment,
      probe,
    };
  }

  /**
   * Non-destructive Delete / Release IP from a VM:
   * requires confirm=true when a dedicated IP is assigned, releases the IP back to AVAILABLE,
   * keeps VM private subnet + disk + home files untouched.
   */
  public async detachVmIp(params: {
    vmId: string;
    clientPublicIp: string;
    confirm?: boolean;
    currentAssignment?: VmNetworkAssignment | null;
  }): Promise<{
    assignment: VmNetworkAssignment;
    releasedRecordId: string | null;
    releasedIp: string | null;
  }> {
    const rec =
      (params.currentAssignment?.ipRecordId ? this.records.get(params.currentAssignment.ipRecordId) : undefined) ||
      Array.from(this.records.values()).find((r) => r.vmId === params.vmId);

    if (rec && !params.confirm) {
      throw new IpPoolError(
        'CONFIRMATION_REQUIRED',
        400,
        `IP ${rec.ipAddress} đang gắn với VM ${params.vmId}. Gửi confirm=true để xác nhận gỡ IP (dữ liệu VM vẫn được giữ nguyên).`,
        { ipRecordId: rec.id, ipAddress: rec.ipAddress }
      );
    }

    const releasedIp = rec?.ipAddress || null;
    const releasedRecordId = rec?.id || null;
    if (rec) {
      await this.releaseSpecificRecordForVm(rec.id, params.vmId);
    }
    vmProxyBridgeManager.stopBridgeForVm(params.vmId);
    const subnet = this.allocatePrivateSubnetForVm(params.vmId);
    const assignment = this.buildPrivateIsolatedAssignment(
      params.vmId,
      params.clientPublicIp,
      subnet,
      null,
      ['detached=true'],
      `Đã gỡ Dedicated IP (${releasedIp || 'none'}) khỏi VM mà không làm mất dữ liệu. VM hiện chạy trên Private Subnet cô lập ${subnet.privateIp}.`
    );

    serverLogger.info('IPPool', `Detached dedicated IP from VM ${params.vmId} cleanly (VM files preserved).`, params.vmId);
    return { assignment, releasedRecordId, releasedIp };
  }

  public async deletePoolRecord(recordId: string): Promise<{ deleted: boolean; ipAddress?: string }> {
    return this.withAllocationLock(async () => {
      const rec = this.records.get(recordId);
      if (!rec) {
        throw new IpPoolError('IP_NOT_FOUND', 404, `Không tìm thấy IP '${recordId}' trong pool.`);
      }
      if (rec.status === 'ASSIGNED' || rec.status === 'RESERVED') {
        throw new IpPoolError(
          'IP_IN_USE',
          409,
          `IP ${rec.ipAddress} đang được gắn cho VM ${rec.vmId || ''}. Hãy gỡ khỏi VM trước khi xóa khỏi pool.`,
          { vmId: rec.vmId, status: rec.status }
        );
      }
      this.records.delete(recordId);
      this.saveRegistry();
      return { deleted: true, ipAddress: rec.ipAddress };
    });
  }

  private async releaseSpecificRecordForVm(recordId: string, vmId: string): Promise<void> {
    await this.withAllocationLock(async () => {
      const rec = this.records.get(recordId);
      if (rec && rec.vmId === vmId) {
        rec.status = 'AVAILABLE';
        rec.vmId = null;
        rec.userId = null;
        rec.vmPrivateIp = null;
        rec.reservedAt = null;
        rec.assignedAt = null;
        this.saveRegistry();
      }
    });
  }

  public async ensureBridgeForAssignedVm(vmId: string, assignment?: VmNetworkAssignment | null): Promise<number | null> {
    if (!assignment?.ipRecordId) {
      vmProxyBridgeManager.stopBridgeForVm(vmId);
      return null;
    }
    const rec = this.records.get(assignment.ipRecordId);
    if (!rec || rec.vmId !== vmId || (rec.status !== 'ASSIGNED' && rec.status !== 'RESERVED')) {
      return null;
    }
    if (rec.protocol === 'http' || rec.protocol === 'https' || rec.protocol === 'socks5') {
      const auth = this.decryptAuthSecret(rec.encryptedAuth);
      const bridge = await vmProxyBridgeManager.ensureBridgeForVm(vmId, {
        ipAddress: rec.ipAddress,
        port: rec.port,
        protocol: rec.protocol,
        ...auth,
      });
      if (bridge) {
        assignment.bridgePort = bridge.listenPort;
      }
      return bridge?.listenPort ?? null;
    }
    return null;
  }

  public stopBridgeForVm(vmId: string): void {
    vmProxyBridgeManager.stopBridgeForVm(vmId);
  }

  public getGuestProxyEnvFileContent(vmId: string): string {
    const env = vmProxyBridgeManager.getBridgeEnv(vmId);
    if (!env.MOON_VM_PROXY_URL) return '';
    // Only write loopback proxy bridge URL — NEVER write upstream credentials to guest files
    return [
      `export HTTP_PROXY="${env.HTTP_PROXY}"`,
      `export HTTPS_PROXY="${env.HTTPS_PROXY}"`,
      `export ALL_PROXY="${env.ALL_PROXY}"`,
      `export http_proxy="${env.http_proxy}"`,
      `export https_proxy="${env.https_proxy}"`,
      `export all_proxy="${env.all_proxy}"`,
      `export NO_PROXY="${env.NO_PROXY}"`,
      `export no_proxy="${env.no_proxy}"`,
      `export MOON_VM_PROXY_URL="${env.MOON_VM_PROXY_URL}"`,
      '',
    ].join('\n');
  }

  public async verifyLiveVmOutboundIp(vmId: string): Promise<{
    verified: boolean;
    vmId: string;
    assignedIp: string | null;
    outboundIp: string | null;
    matchesHostEgress: boolean;
    hostEgressMasked: string | null;
    countryCode: string | null;
    countryName: string | null;
    region: string | null;
    latencyMs: number;
    viaBridgePort: number | null;
    matchesAssigned: boolean;
    error?: string;
    checkedAt: string;
  }> {
    if (!this.hostEgressInfo.ip) {
      await this.syncHostEgressAndEnvProviders();
    }
    const rec = Array.from(this.records.values()).find((r) => r.vmId === vmId);
    const bridge = vmProxyBridgeManager.getBridge(vmId);
    let probe: GatewayProbeResult;

    if (bridge) {
      probe = await this.runProbe({
        ipAddress: bridge.listenHost,
        port: bridge.listenPort,
        protocol: 'http',
      });
    } else if (rec && (rec.protocol === 'http' || rec.protocol === 'https' || rec.protocol === 'socks5')) {
      const auth = this.decryptAuthSecret(rec.encryptedAuth);
      probe = await this.runProbe({
        ipAddress: rec.ipAddress,
        port: rec.port,
        protocol: rec.protocol,
        ...auth,
      });
    } else {
      probe = await this.runProbe({
        ipAddress: '127.0.0.1',
        protocol: 'direct-host',
      });
    }

    const matchesHostEgress = Boolean(
      this.hostEgressInfo.ip &&
      probe.outboundIp &&
      probe.outboundIp.toLowerCase() === this.hostEgressInfo.ip.toLowerCase()
    );

    const checkedAt = new Date().toISOString();
    if (rec && probe.reachable && probe.outboundIp && !matchesHostEgress) {
      await this.withAllocationLock(async () => {
        const cur = this.records.get(rec.id);
        if (cur) {
          cur.lastVerifiedAt = checkedAt;
          cur.verifiedOutboundIp = probe.outboundIp;
          cur.verifiedCountry = probe.countryCode;
          cur.latencyMs = probe.latencyMs;
          cur.verificationError = null;
          this.saveRegistry();
        }
      });
    }

    const matchesAssigned = Boolean(
      !matchesHostEgress && probe.outboundIp && rec && probe.outboundIp.toLowerCase() === rec.ipAddress.toLowerCase()
    );
    const maskedHost = this.getMaskedHostIp();
    const safeOutbound = matchesHostEgress ? maskedHost : probe.outboundIp;

    return {
      verified: Boolean(probe.reachable && probe.outboundIp),
      vmId,
      assignedIp: rec?.ipAddress || null,
      outboundIp: safeOutbound,
      matchesHostEgress,
      hostEgressMasked: maskedHost,
      countryCode: probe.countryCode,
      countryName: probe.countryName,
      region: probe.region,
      latencyMs: probe.latencyMs,
      viaBridgePort: bridge?.listenPort ?? null,
      matchesAssigned,
      error: matchesHostEgress
        ? `Lưu lượng hiện đang đi qua Host NAT (${maskedHost || 'masked'}); VM chưa gắn proxy/tunnel riêng.`
        : probe.error,
      checkedAt,
    };
  }

  /**
   * Releases any IP held by a VM cleanly when that VM is deleted or allocation is rolled back.
   * Never deletes active lease while VM is simply Stopped/Restarting!
   */
  public async releaseVmIp(vmId: string): Promise<boolean> {
    vmProxyBridgeManager.stopBridgeForVm(vmId);
    this.releasePrivateSubnetForVm(vmId);
    return this.withAllocationLock(async () => {
      let released = false;
      for (const rec of this.records.values()) {
        if (rec.vmId === vmId) {
          rec.status = 'AVAILABLE';
          rec.vmId = null;
          rec.userId = null;
          rec.vmPrivateIp = null;
          rec.reservedAt = null;
          rec.assignedAt = null;
          released = true;
          serverLogger.info('IPPool', `Released IP ${rec.ipAddress} [${rec.id}] from deleted VM ${vmId} -> AVAILABLE`, vmId);
        }
      }
      if (released) {
        this.saveRegistry();
      }
      return released;
    });
  }

  public getRegistrySummary(clientIp?: string): {
    availableIps: PublicIpPoolRecord[];
    allRecords: PublicIpPoolRecord[];
    countries: Array<{ code: string; name: string; availableCount: number; totalCount: number }>;
    providers: string[];
    stats: {
      total: number;
      available: number;
      reserved: number;
      assigned: number;
      expired: number;
      disabled: number;
    };
    hostEgress: {
      ip: string | null;
      masked: boolean;
      countryCode: string | null;
      countryName: string | null;
      region: string | null;
      org: string | null;
    };
    clientIp: string;
    defaults: NormalizedNetworkIpRequest;
  } {
    const all = Array.from(this.records.values())
      .filter((r) => r.ipType !== 'host_egress' && r.id !== 'ip-host-egress-primary')
      .map((r) => this.toPublicRecord(r));
    const availableIps = all.filter((r) => r.status === 'AVAILABLE');

    const countryMap = new Map<string, { code: string; name: string; availableCount: number; totalCount: number }>();
    const providerSet = new Set<string>();
    const stats = {
      total: all.length,
      available: 0,
      reserved: 0,
      assigned: 0,
      expired: 0,
      disabled: 0,
    };

    for (const r of all) {
      if (r.status === 'AVAILABLE') stats.available++;
      else if (r.status === 'RESERVED') stats.reserved++;
      else if (r.status === 'ASSIGNED') stats.assigned++;
      else if (r.status === 'EXPIRED') stats.expired++;
      else if (r.status === 'DISABLED') stats.disabled++;

      providerSet.add(r.provider);
      const cc = (r.countryCode || 'UNKNOWN').toUpperCase();
      const entry = countryMap.get(cc) || {
        code: cc,
        name: r.countryName || resolveCountryNameFromCode(cc),
        availableCount: 0,
        totalCount: 0,
      };
      entry.totalCount++;
      if (r.status === 'AVAILABLE') entry.availableCount++;
      countryMap.set(cc, entry);
    }

    const maskedHost = this.getMaskedHostIp();
    const safeClientIp = this.sanitizeClientIpForDisplay(clientIp || '127.0.0.1');

    return {
      availableIps,
      allRecords: all,
      countries: Array.from(countryMap.values()).sort((a, b) => b.availableCount - a.availableCount),
      providers: Array.from(providerSet),
      stats,
      hostEgress: {
        ip: maskedHost,
        masked: Boolean(maskedHost),
        countryCode: this.hostEgressInfo.countryCode,
        countryName: this.hostEgressInfo.countryName,
        region: this.hostEgressInfo.region,
        org: this.hostEgressInfo.org,
      },
      clientIp: safeClientIp,
      defaults: normalizeAndApplyNetworkDefaults({}),
    };
  }

  public getRecordById(id: string): PublicIpPoolRecord | null {
    const rec = this.records.get(id);
    if (!rec || rec.ipType === 'host_egress' || rec.id === 'ip-host-egress-primary') return null;
    return this.toPublicRecord(rec);
  }

  public getRecordForVm(vmId: string): PublicIpPoolRecord | null {
    const rec = Array.from(this.records.values()).find(
      (r) => r.vmId === vmId && r.ipType !== 'host_egress' && r.id !== 'ip-host-egress-primary'
    );
    return rec ? this.toPublicRecord(rec) : null;
  }
}

export const ipPoolService = new IpPoolService();
