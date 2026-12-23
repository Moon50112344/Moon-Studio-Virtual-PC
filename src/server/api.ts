import fs from 'node:fs';
import net from 'node:net';
import { Router, Request, Response } from 'express';
import { vmManager } from './vmManager';
import { hypervisor } from './hypervisor';
import { serverLogger, LogLevel, LogEntry } from './logger';
import { probeHostInfrastructure } from './infrastructure';
import { rdpSessionMonitor } from './rdpSessionMonitor';
import { imageManager, SupportedOsId, isSupportedOsId } from './imageManager';
import { vmMetricsCollector } from './metrics';
import multer from 'multer';
import { fileTransferService } from './fileTransfer';
import { appStoreService } from './appStoreService';
import { extractClientIp, checkIpMachineQuota, isVmOwnedByIp, getOwnedVmForIp } from './ipQuota';
import { vncDesktopService } from './vncService';
import { vmAudioService } from './audioService';
import { rfbControlManager } from './rfbControl';
import { sanitizePublicRecord } from './credentialPolicy';
import {
  ipPoolService,
  IpPoolError,
  normalizeAndApplyNetworkDefaults,
} from './ipPoolService';
import { vmProxyBridgeManager } from './vmProxyBridge';
import { maskIpAddress } from '../utils/ipMask';

function sanitizeDisplayIp(ip: string): string {
  const clean = (ip || '').trim() || '127.0.0.1';
  const sensitive = serverLogger.getSensitiveHostIps();
  if (sensitive.some((s) => s.toLowerCase() === clean.toLowerCase())) {
    return maskIpAddress(clean);
  }
  return clean;
}

const upload = multer({
  dest: '/tmp/uploads/',
  limits: { fileSize: 500 * 1024 * 1024 }, // 500MB limit
});

export const apiRouter = Router();

const SHARE_SECURITY_WARNING =
  'CẢNH BÁO BẢO MẬT: Bất kỳ ai có liên kết chia sẻ này đều có thể xem và điều khiển trực tiếp màn hình noVNC, bàn phím, chuột, âm thanh và tải tệp vào máy ảo của bạn. Chỉ gửi cho người đáng tin cậy và thu hồi liên kết ngay sau khi xong việc.';

function extractShareToken(req: Request): string {
  const q = req.query?.share;
  if (typeof q === 'string' && q.trim()) return q.trim();
  const h = req.headers['x-share-token'];
  if (typeof h === 'string' && h.trim()) return h.trim();
  if (req.body && typeof req.body.share === 'string' && req.body.share.trim()) {
    return req.body.share.trim();
  }
  return '';
}

function authorizeVmAccess(
  req: Request,
  res: Response,
  vmId: string,
  options?: { requireOwner?: boolean }
) {
  const vm = vmManager.getVm(vmId);
  if (!vm) {
    res.status(404).json({ success: false, error: 'VM not found' });
    return null;
  }
  const clientIp = extractClientIp(req);
  const isOwner = isVmOwnedByIp(vm, clientIp);
  const shareToken = extractShareToken(req);
  const hasValidShare = !isOwner && Boolean(shareToken && vmManager.validateShareToken(vm.id, shareToken));

  if (!isOwner && !hasValidShare) {
    res.status(403).json({
      success: false,
      code: 'IP_OWNERSHIP_FORBIDDEN',
      clientIp,
      ownerIp: vm.ownerIp || '127.0.0.1',
      error: `Địa chỉ IP ${clientIp} không có quyền truy cập máy ảo '${vm.name}' [${vm.id}] của IP khác (1 IP / 1 máy riêng).`,
    });
    return null;
  }

  if (options?.requireOwner && !isOwner) {
    res.status(403).json({
      success: false,
      code: 'SHARE_OWNER_ONLY',
      error: 'Phiên chia sẻ chỉ cho phép điều khiển màn hình và chạy ứng dụng. Thao tác quản trị (xóa, chia sẻ, tắt/tái tạo máy) chỉ dành cho chủ sở hữu.',
    });
    return null;
  }

  return {
    vm,
    clientIp,
    isOwner,
    shareToken: hasValidShare ? shareToken : '',
    accessMode: (isOwner ? 'owner' : 'shared_guest') as 'owner' | 'shared_guest',
  };
}

function requireOwnedVm(req: Request, res: Response, vmId: string) {
  const auth = authorizeVmAccess(req, res, vmId, { requireOwner: true });
  return auth ? auth.vm : null;
}

function resolveScopedVmId(
  req: Request,
  res: Response,
  explicitVmId?: string,
  options?: { requireOwner?: boolean }
): { resolved: boolean; vmId?: string } {
  const trimmed = typeof explicitVmId === 'string' ? explicitVmId.trim() : '';
  if (trimmed) {
    const auth = authorizeVmAccess(req, res, trimmed, options);
    if (!auth) return { resolved: false };
    return { resolved: true, vmId: auth.vm.id };
  }

  const clientIp = extractClientIp(req);
  const owned = getOwnedVmForIp(vmManager.getAllVms(), clientIp);
  if (owned) {
    return { resolved: true, vmId: owned.id };
  }

  const shareToken = extractShareToken(req);
  if (shareToken) {
    const sharedVm = vmManager.getAllVms().find((v) => vmManager.validateShareToken(v.id, shareToken));
    if (sharedVm) {
      if (options?.requireOwner) {
        res.status(403).json({
          success: false,
          code: 'SHARE_OWNER_ONLY',
          error: 'Phiên chia sẻ không được phép thực hiện thao tác quản trị này.',
        });
        return { resolved: false };
      }
      return { resolved: true, vmId: sharedVm.id };
    }
  }

  if (clientIp === '127.0.0.1') {
    return { resolved: true, vmId: undefined };
  }

  res.status(403).json({
    success: false,
    code: 'VM_REQUIRED',
    clientIp,
    error: `Địa chỉ IP ${clientIp} hiện chưa có máy ảo riêng. Vui lòng khởi tạo máy ảo trước khi thao tác tệp hoặc ứng dụng.`,
  });
  return { resolved: false };
}

function requireProxyonEnabled(res: Response, actionLabel: string): boolean {
  if (ipPoolService.getProxyon() !== 'true') {
    res.status(403).json({
      success: false,
      code: 'PROXYON_DISABLED',
      proxyon: 'false',
      error: `proxyon=false: Không thể thực hiện "${actionLabel}" vì hệ thống đang khóa chuyển đổi IP (IP Mode: Direct Host Egress).`,
    });
    return false;
  }
  return true;
}

/**
 * Main User Connection Endpoint (Section VIII & VI)
 * Strictly isolated per client IP: 1 IP / 1 dedicated machine.
 */
apiRouter.get('/connection', async (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const safeClientIp = sanitizeDisplayIp(clientIp);
  const rawQuota = checkIpMachineQuota(vmManager.getAllVms(), clientIp, 1);
  const ipQuota = { ...rawQuota, clientIp: safeClientIp };
  const poolSummary = ipPoolService.getRegistrySummary(clientIp);
  const info = vmManager.getPublicConnectionInfo(clientIp, req.get('host'));
  if (!info) {
    return res.json({
      success: true,
      hasMachine: false,
      proxyon: poolSummary.proxyon,
      proxyonSource: poolSummary.proxyonSource,
      proxyonConfigError: poolSummary.proxyonConfigError,
      ipModeLabel: poolSummary.ipModeLabel,
      proxyScrapeApiUrl: poolSummary.proxyScrapeApiUrl,
      hostEgress: poolSummary.hostEgress,
      warnings: poolSummary.warnings,
      clientIp: safeClientIp,
      ipQuota,
      ipAddress: '',
      port: 3389,
      username: '',
      password: '',
      status: 'Unallocated',
      novncUrl: '/novnc.html',
      networkNotice:
        poolSummary.proxyon === 'false'
          ? `IP Mode: Direct Host Egress (${poolSummary.hostEgress.ip || 'masked'}). Proxy đã tắt (proxyon=false).`
          : `IP ${safeClientIp} hiện chưa có máy ảo riêng (0/1). Hãy khởi tạo máy ảo riêng hoặc cấu hình proxy trước khi tạo VM.`,
    });
  }

  return res.json({
    success: true,
    hasMachine: true,
    proxyon: info.proxyon,
    proxyonSource: poolSummary.proxyonSource,
    proxyonConfigError: poolSummary.proxyonConfigError,
    ipModeLabel: info.ipModeLabel,
    proxyScrapeApiUrl: poolSummary.proxyScrapeApiUrl,
    hostEgress: poolSummary.hostEgress,
    warnings: poolSummary.warnings,
    clientIp: safeClientIp,
    ipAddress: info.ipAddress,
    realEgressIp: info.realEgressIp,
    ingressHost: info.ingressHost,
    port: info.port,
    publicEndpoint: info.publicEndpoint,
    connectionAddress: info.connectionAddress,
    novncUrl: `/novnc.html?vmId=${encodeURIComponent(info.vmId)}`,
    ipQuota,
    username: info.username,
    password: info.password,
    status: info.status,
    lifecycleState: info.lifecycleState,
    lifecycleLabel: info.lifecycleLabel,
    vmId: info.vmId,
    osId: info.osId,
    osName: info.osName,
    isVerified: info.isVerified,
    directTcpBlocked: info.directTcpBlocked,
    tunnelStatus: info.tunnelStatus,
    autoCreatingTunnel: Boolean(info.autoCreatingTunnel),
    ipProvider: info.ipProvider,
    isBackupProvider: info.isBackupProvider,
    refusedProviders: info.refusedProviders,
    installCompleted: info.installCompleted,
    bootMode: info.bootMode,
    hardwareProfile: info.hardwareProfile,
    oomDetected: info.oomDetected,
    remediation: info.remediation,
    securityWarning: info.securityWarning,
    failureReason: info.failureReason,
    statusMessage: info.statusMessage,
    networkAssignment: info.networkAssignment || null,
    hasNetworkBackup: Boolean(info.hasNetworkBackup),
    networkNotice: info.networkNotice,
  });
});

/**
 * Global proxyon Configuration Endpoint — READ-ONLY (configured strictly via backend env/config)
 */
apiRouter.get('/network/proxyon', (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const summary = ipPoolService.getRegistrySummary(clientIp);
  return res.json({
    success: true,
    proxyon: summary.proxyon,
    source: summary.proxyonSource,
    configError: summary.proxyonConfigError,
    readOnly: true,
    ipModeLabel: summary.ipModeLabel,
    proxyScrapeApiUrl: summary.proxyScrapeApiUrl,
    proxyScrapeUrl: summary.proxyScrapeUrl,
    hostEgress: summary.hostEgress,
    warnings: summary.warnings,
  });
});

function handleRejectFrontendProxyonMutation(_req: Request, res: Response) {
  return res.status(403).json({
    success: false,
    code: 'PROXYON_CONFIG_READONLY',
    proxyon: ipPoolService.getProxyon(),
    error:
      'Biến proxyon chỉ được cấu hình ở backend (.env / environment config). Frontend không được phép thay đổi giá trị này.',
  });
}

apiRouter.put('/network/proxyon', handleRejectFrontendProxyonMutation);
apiRouter.post('/network/proxyon', handleRejectFrontendProxyonMutation);

/**
 * Network & Dedicated IP Pool Discovery Endpoint (Never exposes secrets)
 */
apiRouter.get('/network/ip-pool', async (req: Request, res: Response) => {
  try {
    if (ipPoolService.getProxyon() === 'true') {
      await ipPoolService.reapExpiredLeases();
    }
    const clientIp = extractClientIp(req);
    const summary = ipPoolService.getRegistrySummary(clientIp);
    const countryFilter = typeof req.query.country === 'string' ? req.query.country.trim().toUpperCase() : '';
    const protocolFilter = typeof req.query.protocol === 'string' ? req.query.protocol.trim().toLowerCase() : '';
    let availableIps =
      countryFilter && countryFilter !== 'ANY'
        ? summary.availableIps.filter((r) => r.countryCode.toUpperCase() === countryFilter)
        : summary.availableIps;
    if (protocolFilter && protocolFilter !== 'any') {
      availableIps = availableIps.filter((r) => r.protocol.toLowerCase() === protocolFilter);
    }

    return res.json({
      success: true,
      proxyon: summary.proxyon,
      proxyonSource: summary.proxyonSource,
      proxyonConfigError: summary.proxyonConfigError,
      ipModeLabel: summary.ipModeLabel,
      proxyScrapeApiUrl: summary.proxyScrapeApiUrl,
      proxyScrapeUrl: summary.proxyScrapeUrl,
      warnings: summary.warnings,
      clientIp: summary.clientIp,
      availableIps,
      allRecords: summary.allRecords,
      countries: summary.countries,
      providers: summary.providers,
      protocols: summary.protocols,
      stats: summary.stats,
      hostEgress: summary.hostEgress,
      defaults: summary.defaults,
    });
  } catch (err: unknown) {
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Sync configured Host Egress, ProxyScrape Free Proxies & Real IP Providers
 */
apiRouter.post('/network/providers/sync', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Đồng bộ Proxy / IP Pool')) return;
  try {
    const clientIp = extractClientIp(req);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawTimeout = body.timeout !== undefined ? Number(body.timeout) : undefined;
    const rawSsl =
      typeof body.ssl === 'string' && ['yes', 'no', 'all'].includes(body.ssl.toLowerCase())
        ? (body.ssl.toLowerCase() as 'yes' | 'no' | 'all')
        : undefined;
    const rawAnonymity =
      typeof body.anonymity === 'string' &&
      ['elite', 'anonymous', 'transparent', 'all'].includes(body.anonymity.toLowerCase())
        ? (body.anonymity.toLowerCase() as 'elite' | 'anonymous' | 'transparent' | 'all')
        : undefined;
    const syncResult = await ipPoolService.syncHostEgressAndEnvProviders({
      includeProxyScrape: typeof body.includeProxyScrape === 'boolean' ? body.includeProxyScrape : true,
      protocol: typeof body.protocol === 'string' ? body.protocol : undefined,
      countryCode: typeof body.countryCode === 'string' ? body.countryCode : undefined,
      timeout: Number.isFinite(rawTimeout) && (rawTimeout as number) > 0 ? rawTimeout : undefined,
      ssl: rawSsl,
      anonymity: rawAnonymity,
    });
    const summary = ipPoolService.getRegistrySummary(clientIp);
    return res.json({
      success: true,
      proxyon: summary.proxyon,
      ...syncResult,
      stats: summary.stats,
      availableIps: summary.availableIps,
      countries: summary.countries,
      providers: summary.providers,
      protocols: summary.protocols,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
      });
    }
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Import & Verify User Dedicated IP / Proxy Gateway (Encrypts auth with AES-256-GCM; rejects duplicates & dead gateways)
 */
apiRouter.post('/network/ip-pool/import', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Import My IP')) return;
  try {
    const clientIp = extractClientIp(req);
    const body = req.body || {};
    const result = await ipPoolService.registerAndVerifyImportedIp({
      ipAddress: typeof body.ipAddress === 'string' ? body.ipAddress : '',
      port: body.port !== undefined && body.port !== '' ? Number(body.port) : undefined,
      protocol: typeof body.protocol === 'string' ? body.protocol : undefined,
      countryCode: typeof body.countryCode === 'string' ? body.countryCode : undefined,
      region: typeof body.region === 'string' ? body.region : undefined,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      ipType: typeof body.ipType === 'string' ? body.ipType : undefined,
      username: typeof body.username === 'string' ? body.username : undefined,
      password: typeof body.password === 'string' ? body.password : undefined,
      token: typeof body.token === 'string' ? body.token : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      leaseDurationMinutes:
        body.leaseDurationMinutes !== undefined ? Number(body.leaseDurationMinutes) : undefined,
      userId: clientIp,
    });

    return res.status(201).json({
      success: true,
      record: result.record,
      probe: result.probe,
      appliedDefaults: result.appliedDefaults,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: err.message,
        ...(err.details ? { details: err.details } : {}),
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Check "Use My IP" capability honestly (distinguishes client IP vs host egress vs routable client gateway)
 */
apiRouter.post('/network/use-my-ip/check', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Use My IP')) return;
  try {
    const clientIp = extractClientIp(req);
    const body = req.body || {};
    const gatewayPort =
      body.gatewayPort !== undefined && body.gatewayPort !== '' ? Number(body.gatewayPort) : undefined;
    const protocol = typeof body.protocol === 'string' ? body.protocol : undefined;
    const result = await ipPoolService.checkUseMyIpCapability(clientIp, {
      gatewayPort,
      protocol,
    });
    return res.json({ success: true, ...result });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Delete a pool IP record (only when not currently assigned/reserved to an active VM)
 */
apiRouter.delete('/network/ip-pool/:recordId', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Xóa IP khỏi Pool')) return;
  try {
    const result = await ipPoolService.deletePoolRecord(req.params.recordId);
    return res.json({ success: true, ...result });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
        ...(err.details ? { details: err.details } : {}),
      });
    }
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Per-IP single-machine quota check (1 active VM per client IP until deleted)
 */
apiRouter.get('/ip-quota', (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const quota = checkIpMachineQuota(vmManager.getAllVms(), clientIp, 1);
  return res.json({ success: true, ...quota, clientIp: sanitizeDisplayIp(quota.clientIp) });
});

/**
 * Real-time VM vCPU & Memory Metrics Endpoint
 * Used by Recharts component to render live utilization charts
 */
apiRouter.get('/vm/metrics', (req: Request, res: Response) => {
  const vmId = req.query.vmId as string | undefined;
  const metrics = vmMetricsCollector.getMetrics(vmId);
  return res.json(metrics);
});

/**
 * Operating System Catalog Endpoint (Section IV)
 * Returns supported OS definitions: Debian 12, Windows 10, and Windows 7
 */
apiRouter.get('/os-list', (_req: Request, res: Response) => {
  const catalog = imageManager.getOsCatalog();
  return res.json({ success: true, osList: catalog });
});

/**
 * ISO & Image Status Endpoint (Section VI)
 */
apiRouter.get('/images', (_req: Request, res: Response) => {
  const images = imageManager.getAllImageStatuses();
  return res.json({ success: true, autoDownloader: 'dockurr/windows', images });
});

apiRouter.post('/images/:osId/download', (req: Request, res: Response) => {
  const { osId } = req.params;
  if (!isSupportedOsId(osId)) {
    return res.status(400).json({ success: false, error: `Invalid osId '${osId}'` });
  }
  if (osId === 'debian-12') {
    return res.status(400).json({ success: false, error: 'Debian 12 runs natively on container host and does not require ISO download.' });
  }
  const result = imageManager.startBackgroundDownload(osId);
  if (result.error) {
    return res.status(422).json({
      success: false,
      error: result.error,
      image: result.status,
    });
  }
  return res.status(result.started ? 202 : 200).json({
    success: true,
    started: result.started,
    alreadyRunning: result.alreadyRunning,
    image: result.status,
  });
});

apiRouter.post('/images/:osId/abort', (req: Request, res: Response) => {
  const { osId } = req.params;
  if (!isSupportedOsId(osId)) {
    return res.status(400).json({ success: false, error: `Invalid osId '${osId}'` });
  }
  const aborted = imageManager.abortActiveDownload(osId);
  return res.json({
    success: true,
    aborted,
    image: imageManager.getImageStatus(osId),
  });
});

apiRouter.post('/images/:osId/verify', async (req: Request, res: Response) => {
  const { osId } = req.params;
  if (!isSupportedOsId(osId)) {
    return res.status(400).json({ success: false, error: `Invalid osId '${osId}'` });
  }
  const status = await imageManager.verifyLocalIso(osId);
  return res.json({
    success: status.checksumStatus !== 'MISMATCH',
    image: status,
  });
});

apiRouter.delete('/images/:osId', (req: Request, res: Response) => {
  const { osId } = req.params;
  if (!isSupportedOsId(osId)) {
    return res.status(400).json({ success: false, error: `Invalid osId '${osId}'` });
  }
  if (osId === 'debian-12') {
    return res.status(400).json({ success: false, error: 'Cannot delete Debian 12 native host marker.' });
  }
  const activeUsingIso = vmManager.getAllVms().some(
    (vm) =>
      vm.osId === osId &&
      !vm.installCompleted &&
      (vm.status === 'Queued' ||
        vm.status === 'Preparing' ||
        vm.status === 'Downloading Image' ||
        vm.status === 'Creating Disk' ||
        vm.status === 'Installing' ||
        vm.status === 'Booting')
  );
  if (activeUsingIso) {
    return res.status(409).json({
      success: false,
      error: `Không thể xóa ISO ${osId} vì đang có máy ảo sử dụng để cài đặt.`,
    });
  }
  const removed = imageManager.deleteCachedIso(osId);
  return res.json({
    success: true,
    removed,
    image: imageManager.getImageStatus(osId),
  });
});

/**
 * Infrastructure Audit Endpoint (Section III)
 */
apiRouter.get('/infra', (_req: Request, res: Response) => {
  const report = probeHostInfrastructure();
  return res.json({ success: true, report });
});

/**
 * Server Logs Endpoint - Query historical logs (Section V & Phần 2)
 */
apiRouter.get('/logs', (req: Request, res: Response) => {
  const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 200;
  const level = req.query.level as LogLevel | undefined;
  const component = req.query.component as string | undefined;
  const vmId = req.query.vmId as string | undefined;

  const logs = serverLogger.getLogs({ limit, level, component, vmId });
  return res.json({ success: true, logs });
});

/**
 * Real-time Server Logs SSE Streaming Endpoint (Phần 2.3)
 */
apiRouter.get('/logs/stream', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const initialLogs = serverLogger.getLogs({ limit: 50 });
  res.write(`event: init\ndata: ${JSON.stringify(initialLogs)}\n\n`);

  const onLog = (entry: LogEntry) => {
    res.write(`data: ${JSON.stringify(entry)}\n\n`);
  };

  serverLogger.on('log', onLog);

  const pingInterval = setInterval(() => {
    res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    clearInterval(pingInterval);
    serverLogger.off('log', onLog);
  });
});

/**
 * Real Host Diagnostics - checks ports and real system state
 */
apiRouter.post('/logs/diagnostic', async (_req: Request, res: Response) => {
  const result = await rdpSessionMonitor.runRealHostDiagnostic();
  return res.json({ success: true, result });
});

/**
 * Real Cloud Web Terminal / Interactive Shell Execution (100% Real, zero fake)
 */
apiRouter.post('/terminal/exec', async (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const shareToken = extractShareToken(req);
  const owned = getOwnedVmForIp(vmManager.getAllVms(), clientIp);
  if (shareToken && !owned) {
    return res.status(403).json({
      success: false,
      code: 'SHARE_OWNER_ONLY',
      error: 'Phiên chia sẻ không được phép sử dụng Cloud Web Terminal.',
    });
  }
  if (clientIp !== '127.0.0.1' && !owned) {
    return res.status(403).json({
      success: false,
      code: 'VM_REQUIRED',
      clientIp,
      error: `Địa chỉ IP ${clientIp} chưa có máy ảo riêng để thực thi lệnh Cloud Web Terminal.`,
    });
  }

  const cmd = (req.body?.command || '').trim();
  if (!cmd) {
    return res.status(400).json({ success: false, error: 'Câu lệnh không được để trống.' });
  }

  // Prevent destructive commands on container root filesystem
  if (/rm\s+-rf\s+\/($|\s)/.test(cmd)) {
    return res.status(403).json({ success: false, error: 'Lệnh xóa hệ thống bị chặn để bảo vệ máy chủ.' });
  }

  let execCwd: string | undefined;
  let vmNetEnv: Record<string, string> = {};
  if (owned) {
    fileTransferService.ensureDefaultDirs(owned.id);
    execCwd = fileTransferService.getBaseHomeForVm(owned.id);
    vmNetEnv = vmProxyBridgeManager.getBridgeEnv(owned.id);
  }

  const { exec } = await import('node:child_process');
  const startTime = Date.now();
  exec(
    cmd,
    {
      timeout: 8000,
      maxBuffer: 1024 * 512,
      ...(execCwd ? { cwd: execCwd } : {}),
      env: { ...process.env, ...vmNetEnv },
    },
    (err, stdout, stderr) => {
    const durationMs = Date.now() - startTime;
    serverLogger.info('WebTerminal', `Executed: "${cmd.substring(0, 50)}" (${durationMs}ms, exit: ${err ? err.code || 1 : 0})`);
    return res.json({
      success: !err || err.code === 0,
      stdout: serverLogger.maskSensitiveText(stdout || ''),
      stderr: serverLogger.maskSensitiveText(stderr || (err ? err.message : '')),
      exitCode: err ? (err.code || 1) : 0,
      durationMs,
    });
  });
});

/**
 * Real Live System Metrics
 */
apiRouter.get('/system-info', async (_req: Request, res: Response) => {
  const os = await import('node:os');
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  return res.json({
    success: true,
    system: {
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      uptime: os.uptime(),
      cpuModel: cpus[0]?.model || 'Cloud vCPU',
      cores: cpus.length,
      totalRamMb: Math.round(totalMem / 1024 / 1024),
      freeRamMb: Math.round(freeMem / 1024 / 1024),
      usedRamPercent: Math.round((usedMem / totalMem) * 100),
      loadAvg: os.loadavg(),
    },
  });
});

/**
 * Genuine RDP Connection Profile (.rdp file)
 */
apiRouter.get('/rdp-download', (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const info = vmManager.getPublicConnectionInfo(clientIp, req.get('host'));
  if (!info) {
    return res.status(404).send('VM not available for your IP');
  }

  const rdpContent = [
    `full address:s:${info.ipAddress}:${info.port || 3389}`,
    `username:s:${info.username}`,
    `prompt for credentials:i:1`,
    `administrative session:i:1`,
    `screen mode id:i:2`,
    `use multimon:i:0`,
    `desktopwidth:i:1440`,
    `desktopheight:i:900`,
    `session bpp:i:32`,
    `compression:i:1`,
    `keyboardhook:i:2`,
    `audiomode:i:0`,
    `redirectprinters:i:0`,
    `redirectcomports:i:0`,
    `redirectsmartcards:i:0`,
    `redirectclipboard:i:1`,
    `redirectposdevices:i:0`,
    `drivestoredirect:s:`,
    `autoreconnection enabled:i:1`,
    `authentication level:i:2`,
    `negotiate security layer:i:1`,
  ].join('\r\n');

  res.setHeader('Content-Type', 'application/x-rdp');
  res.setHeader('Content-Disposition', `attachment; filename="MoonStudio-${info.vmId}.rdp"`);
  return res.send(rdpContent);
});

/**
 * VM Management Endpoints (Section IV & V)
 */
apiRouter.get('/vms', (req: Request, res: Response) => {
  const clientIp = extractClientIp(req);
  const safeClientIp = sanitizeDisplayIp(clientIp);
  const vms = vmManager
    .getAllVms()
    .filter((vm) => isVmOwnedByIp(vm, clientIp))
    .map((vm) =>
      vm.isPolicyManaged || vm.isApiManaged ? sanitizePublicRecord(vm as unknown as Record<string, unknown>) : vm
    );
  return res.json({ success: true, proxyon: ipPoolService.getProxyon(), clientIp: safeClientIp, vms });
});

apiRouter.post('/vms', async (req: Request, res: Response) => {
  const { osId, name, cores, memoryMb, diskGb } = req.body || {};

  // Strict validation of allowed OS IDs
  if (!isSupportedOsId(osId)) {
    return res.status(400).json({
      success: false,
      error: `Hệ điều hành không hợp lệ: '${osId}'. Hệ thống chỉ hỗ trợ 'debian-12', 'windows-10', hoặc 'windows-7'.`,
    });
  }

  const parsedCores = cores !== undefined ? Number(cores) : undefined;
  const parsedMemoryMb = memoryMb !== undefined ? Number(memoryMb) : undefined;
  const parsedDiskGb = diskGb !== undefined ? Number(diskGb) : undefined;
  if (
    (parsedCores !== undefined && (!Number.isFinite(parsedCores) || parsedCores < 1 || parsedCores > 8)) ||
    (parsedMemoryMb !== undefined && (!Number.isFinite(parsedMemoryMb) || parsedMemoryMb < 512 || parsedMemoryMb > 16384)) ||
    (parsedDiskGb !== undefined && (!Number.isFinite(parsedDiskGb) || parsedDiskGb < 10 || parsedDiskGb > 200))
  ) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_SPECS',
      error: 'Thông số phần cứng không hợp lệ (Cores: 1-8, RAM: 512-16384 MB, Disk: 10-200 GB).',
    });
  }

  const clientIp = extractClientIp(req);
  const quota = checkIpMachineQuota(vmManager.getAllVms(), clientIp, 1);
  if (!quota.allowed) {
    return res.status(409).json({
      success: false,
      code: 'IP_MACHINE_LIMIT_REACHED',
      clientIp: quota.clientIp,
      activeCount: quota.activeCount,
      maxMachines: quota.maxMachines,
      existingVm: quota.existingVm,
      error: quota.error,
    });
  }

  const safeName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : undefined;
  const proxyon = ipPoolService.getProxyon();
  const explicitRawNetCfg =
    req.body?.networkIpConfig && typeof req.body.networkIpConfig === 'object' ? req.body.networkIpConfig : null;
  if (proxyon !== 'true') {
    const requestedMode = typeof explicitRawNetCfg?.mode === 'string' ? explicitRawNetCfg.mode.trim() : '';
    if (requestedMode && requestedMode !== 'direct_host_egress' && requestedMode !== 'private_only') {
      return res.status(403).json({
        success: false,
        code: 'PROXYON_DISABLED',
        proxyon: 'false',
        error: `proxyon=false: Không thể khởi tạo máy ảo với chế độ proxy/IP '${requestedMode}'. Hệ thống đang chạy ở chế độ Direct Host Egress.`,
      });
    }
  }
  const networkIpConfig =
    proxyon !== 'true'
      ? { mode: 'direct_host_egress' }
      : explicitRawNetCfg || normalizeAndApplyNetworkDefaults({});
  const preflight = vmManager.checkProvisioningPreflight(osId, parsedMemoryMb);
  if (!preflight.ready) {
    return res.status(422).json({
      success: false,
      code: preflight.code || 'PREFLIGHT_FAILED',
      error: preflight.error,
      remediation: preflight.remediation,
      kvmAvailable: preflight.kvmAvailable,
    });
  }

  try {
    const vm = await vmManager.createVm({
      osId: osId as SupportedOsId,
      name: safeName,
      cores: parsedCores,
      memoryMb: parsedMemoryMb,
      diskGb: parsedDiskGb,
      ownerIp: quota.clientIp,
      networkIpConfig,
    });
    if (quota.clientIp === '127.0.0.1') {
      vmManager.setPrimaryVm(vm.id);
    }
    return res.status(201).json({ success: true, vm, clientIp: quota.clientIp });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: err.message,
        ...(err.details ? { details: err.details } : {}),
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Live Outbound IP & Routing Verification for an active VM
 */
apiRouter.post('/vms/:id/network/verify', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;

  try {
    if (vm.networkAssignment && vm.status !== 'Stopped' && vm.status !== 'Failed') {
      await ipPoolService.ensureBridgeForAssignedVm(vm.id, vm.networkAssignment);
      vncDesktopService.syncVmNetworkEnvFile(vm.id);
    }
    const autoFailover = req.body?.autoFailover !== false;
    const clientIp = extractClientIp(req);
    const result = await ipPoolService.verifyLiveVmOutboundIp(vm.id, {
      autoFailover,
      clientPublicIp: clientIp,
    });
    if (result.failoverOccurred && result.failoverAssignment) {
      vm.networkAssignment = result.failoverAssignment;
      vm.updatedAt = result.checkedAt;
      vncDesktopService.syncVmNetworkEnvFile(vm.id);
    } else if (vm.networkAssignment && result.verified && result.outboundIp) {
      vm.networkAssignment.outboundVerifiedIp = result.outboundIp;
      vm.networkAssignment.outboundVerifiedCountry = result.countryCode;
      vm.networkAssignment.outboundMatchesAssigned = result.matchesAssigned;
      vm.networkAssignment.lastVerifiedAt = result.checkedAt;
    }
    return res.json({
      success: result.verified,
      ...result,
      privateIp: vm.networkAssignment?.privateIp || null,
      assignedPublicIp: vm.networkAssignment?.assignedPublicIp || null,
      hostEgressIp: result.hostEgressMasked || vm.networkAssignment?.hostEgressMasked || vm.networkAssignment?.hostEgressIp || null,
      clientPublicIp: vm.networkAssignment?.clientPublicIp || sanitizeDisplayIp(clientIp),
      assignment: vm.networkAssignment || null,
      hasNetworkBackup: Boolean(vm.networkBackup),
    });
  } catch (err: unknown) {
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Ensure VM has a Roblox CDN-reachable proxy with valid DigiCert/Amazon TLS (auto-failover, proxyon stays true)
 * Callable by VM owner OR local loopback (127.0.0.1 / ::1) from /usr/local/bin/wine-launcher
 */
apiRouter.post('/vms/:id/network/ensure-roblox', async (req: Request, res: Response) => {
  const rawRemote = req.socket?.remoteAddress || '';
  const isLoopback =
    rawRemote === '127.0.0.1' || rawRemote === '::1' || rawRemote === '::ffff:127.0.0.1';
  const vm = isLoopback ? vmManager.getVm(req.params.id) : requireOwnedVm(req, res, req.params.id);
  if (!vm) {
    if (isLoopback) {
      return res.status(404).json({ success: false, error: 'VM not found' });
    }
    return;
  }
  try {
    const clientIp = extractClientIp(req);
    const result = await ipPoolService.ensureRobloxReachableProxyForVm(vm.id, clientIp, 5);
    if (result.failoverOccurred && result.assignment) {
      vm.networkAssignment = result.assignment;
      vm.updatedAt = new Date().toISOString();
      vncDesktopService.syncVmNetworkEnvFile(vm.id);
    } else if (result.reachable) {
      vncDesktopService.syncVmNetworkEnvFile(vm.id);
    }
    return res.json({
      success: result.reachable,
      reachable: result.reachable,
      failoverOccurred: result.failoverOccurred,
      bridgePort: result.bridgePort,
      ...(result.error ? { error: serverLogger.maskSensitiveText(result.error) } : {}),
    });
  } catch (err: unknown) {
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(500).json({ success: false, reachable: false, error: msg });
  }
});

/**
 * Non-Destructive Change IP for an existing VM (preserves disk, files, Wine prefix, and vmId)
 */
apiRouter.post('/vms/:id/network/change', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Đổi IP máy ảo')) return;
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const clientIp = extractClientIp(req);
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await vmManager.changeVmIpNonDestructive(vm.id, clientIp, body);
    return res.json({
      success: true,
      vm: result.vm,
      assignment: result.assignment,
      previousPublicIp: result.previousPublicIp,
      rollbackAvailable: result.rollbackAvailable,
      message: result.assignment.assignedPublicIp
        ? `Đã đổi IP riêng sang ${result.assignment.assignedPublicIp} mà vẫn giữ nguyên toàn bộ dữ liệu VM.`
        : `Đã chuyển VM sang Private Subnet cô lập (${result.assignment.privateIp}) và giữ nguyên toàn bộ dữ liệu VM.`,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
        ...(err.details ? { details: err.details } : {}),
      });
    }
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(409).json({ success: false, error: msg });
  }
});

/**
 * Non-Destructive Edit IP details for an existing VM (with connectivity check + auto-rollback on failure)
 */
apiRouter.patch('/vms/:id/network', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Chỉnh sửa IP máy ảo')) return;
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await vmManager.editVmIpNonDestructive(vm.id, {
      ipAddress: typeof body.ipAddress === 'string' ? body.ipAddress : undefined,
      port: body.port !== undefined && body.port !== '' ? Number(body.port) : body.port === null ? null : undefined,
      protocol: typeof body.protocol === 'string' ? body.protocol : undefined,
      countryCode: typeof body.countryCode === 'string' ? body.countryCode : undefined,
      region: typeof body.region === 'string' ? body.region : undefined,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      username: typeof body.username === 'string' ? body.username : undefined,
      password: typeof body.password === 'string' ? body.password : undefined,
      token: typeof body.token === 'string' ? body.token : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      keepExistingCredentials: typeof body.keepExistingCredentials === 'boolean' ? body.keepExistingCredentials : true,
    });
    return res.json({
      success: true,
      vm: result.vm,
      assignment: result.assignment,
      rollbackAvailable: result.rollbackAvailable,
      message: `Đã cập nhật và xác thực IP ${result.assignment.assignedPublicIp || result.assignment.privateIp} (dữ liệu VM được bảo toàn 100%).`,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
        ...(err.details ? { details: err.details } : {}),
      });
    }
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(409).json({ success: false, error: msg });
  }
});

/**
 * Non-Destructive Delete / Release Dedicated IP from VM (requires confirm=true, preserves VM disk & files)
 */
apiRouter.delete('/vms/:id/network', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Gỡ / Giải phóng IP máy ảo')) return;
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const clientIp = extractClientIp(req);
  const confirm = req.body?.confirm === true || req.query?.confirm === 'true';
  try {
    const result = await vmManager.detachVmIpNonDestructive(vm.id, clientIp, confirm);
    return res.json({
      success: true,
      vm: result.vm,
      assignment: result.assignment,
      releasedIp: result.releasedIp,
      rollbackAvailable: result.rollbackAvailable,
      message: `Đã gỡ IP (${result.releasedIp || 'none'}) khỏi VM. Máy ảo và toàn bộ tệp dữ liệu vẫn được giữ nguyên.`,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
        ...(err.details ? { details: err.details } : {}),
      });
    }
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(409).json({ success: false, error: msg });
  }
});

/**
 * Rollback VM IP to previous working backup without affecting VM files
 */
apiRouter.post('/vms/:id/network/rollback', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Khôi phục IP trước đó')) return;
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const clientIp = extractClientIp(req);
  try {
    const result = await vmManager.rollbackVmIp(vm.id, clientIp);
    return res.json({
      success: true,
      vm: result.vm,
      assignment: result.assignment,
      message: `Đã khôi phục cấu hình IP trước đó (${result.assignment.assignedPublicIp || result.assignment.privateIp}).`,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
      });
    }
    const msg = serverLogger.maskSensitiveText(err instanceof Error ? err.message : String(err));
    return res.status(409).json({ success: false, error: msg });
  }
});

apiRouter.get('/vms/:id', (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const safeVm =
    vm.isPolicyManaged || vm.isApiManaged
      ? sanitizePublicRecord(vm as unknown as Record<string, unknown>)
      : vm;
  return res.json({ success: true, vm: safeVm });
});

apiRouter.post('/vms/:id/select', (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = vmManager.setPrimaryVm(vm.id);
  if (!ok) return res.status(404).json({ success: false, error: 'VM not found' });
  return res.json({ success: true });
});

apiRouter.post('/vms/:id/start', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = await vmManager.startVm(vm.id);
  return res.json({ success: ok });
});

apiRouter.post('/vms/:id/shutdown', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = await vmManager.shutdownVm(vm.id);
  return res.json({ success: ok });
});

apiRouter.post('/vms/:id/restart', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = await vmManager.restartVm(vm.id);
  return res.json({ success: ok });
});

apiRouter.post('/vms/:id/stop', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = await vmManager.stopVm(vm.id);
  return res.json({ success: ok });
});

apiRouter.post('/vms/:id/force-stop', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = await vmManager.forceStopVm(vm.id);
  return res.json({ success: ok });
});

apiRouter.post('/vms/:id/delete', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = await vmManager.deleteVm(vm.id);
  return res.json({ success: ok, deletedVmId: vm.id });
});

apiRouter.delete('/vms/:id', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const ok = await vmManager.deleteVm(vm.id);
  return res.json({ success: ok, deletedVmId: vm.id });
});

/**
 * Session Sharing Endpoints (Owner creates/copies/revokes temporary ?share=<token> link)
 */
apiRouter.get('/vms/:id/share', (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const session = vmManager.getShareSessionForVm(vm.id);
  return res.json({
    success: true,
    active: Boolean(session),
    session,
    sharePath: session ? `/novnc.html?vmId=${encodeURIComponent(vm.id)}&share=${encodeURIComponent(session.token)}` : null,
    warning: SHARE_SECURITY_WARNING,
  });
});

apiRouter.post('/vms/:id/share', (req: Request, res: Response) => {
  const auth = authorizeVmAccess(req, res, req.params.id, { requireOwner: true });
  if (!auth) return;
  const session = vmManager.createShareSession(auth.vm.id, auth.clientIp);
  return res.status(200).json({
    success: true,
    active: true,
    token: session.token,
    session,
    sharePath: `/novnc.html?vmId=${encodeURIComponent(auth.vm.id)}&share=${encodeURIComponent(session.token)}`,
    warning: SHARE_SECURITY_WARNING,
  });
});

apiRouter.delete('/vms/:id/share', (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const revoked = vmManager.revokeShareSession(vm.id);
  return res.json({ success: true, revoked });
});

/**
 * noVNC Console & Isolated Audio Transport Discovery Endpoint
 */
apiRouter.get('/vms/:id/novnc-info', async (req: Request, res: Response) => {
  const auth = authorizeVmAccess(req, res, req.params.id);
  if (!auth) return;
  const { vm, isOwner, accessMode, shareToken, clientIp } = auth;

  const proc = hypervisor.getVmProcess(vm.id);
  let resolvedVncPort: number | undefined = proc?.vncPort;
  let vncAvailable = false;
  let vncSource: 'qemu' | 'tigervnc-xfce4' | null = null;
  let desktopName: string | null = null;
  let resolvedDisplay: string | null = null;

  if (resolvedVncPort && Number.isInteger(resolvedVncPort)) {
    vncAvailable = await vncDesktopService.isPortOpen(resolvedVncPort, '127.0.0.1', 600);
    if (vncAvailable) {
      vncSource = 'qemu';
      desktopName = `${vm.osName} (QEMU VNC)`;
    }
  }

  let homeDir = vncDesktopService.getHomeDirForVm(vm.id);
  if (!vncAvailable && vm.osId === 'debian-12' && vm.status !== 'Stopped' && vm.status !== 'Failed') {
    const vncStatus = await vncDesktopService.ensureDebianVncDesktop(vm.id);
    homeDir = vncStatus.homeDir;
    if (vncStatus.running) {
      vncAvailable = true;
      resolvedVncPort = vncStatus.port;
      resolvedDisplay = vncStatus.display;
      vncSource = 'tigervnc-xfce4';
      desktopName = vncStatus.desktop;
    }
  }

  vmAudioService.ensureVmAudioSetup(vm.id, homeDir);
  const qmpSocket = proc?.qmpSocketPath || `/tmp/qmp-${vm.id}.sock`;
  const qmpAvailable = Boolean(proc?.pid && fs.existsSync(qmpSocket));
  const shareQs = shareToken ? `&share=${encodeURIComponent(shareToken)}` : '';
  const shareOnlyQs = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
  const streamCapable = Boolean((vncAvailable && resolvedDisplay && vncDesktopService.isFfmpegAvailable()) || qmpAvailable);
  const jpgCapable = Boolean(
    (vncAvailable && resolvedDisplay && (vncDesktopService.isFfmpegAvailable() || fs.existsSync('/usr/bin/import'))) ||
      qmpAvailable
  );

  return res.json({
    success: true,
    vmId: vm.id,
    name: vm.name,
    osId: vm.osId,
    osName: vm.osName,
    status: vm.status,
    lifecycleState: vm.lifecycleState,
    vncAvailable,
    vncPort: resolvedVncPort || null,
    vncDisplay: resolvedDisplay,
    vncSource,
    desktopName,
    qmpAvailable,
    streamAvailable: streamCapable,
    jpgAvailable: jpgCapable,
    screenJpgPath: `/api/v1/vms/${encodeURIComponent(vm.id)}/screen.jpg${shareOnlyQs}`,
    streamMjpegPath: `/api/v1/vms/${encodeURIComponent(vm.id)}/stream.mjpeg${shareOnlyQs}`,
    vncInputPath: `/api/v1/vms/${encodeURIComponent(vm.id)}/vnc-input${shareOnlyQs}`,
    wsPath: `/ws/novnc?vmId=${encodeURIComponent(vm.id)}${shareQs}`,
    audioAvailable: vmAudioService.isAudioPipelineAvailable(),
    audioWsPath: `/ws/audio?vmId=${encodeURIComponent(vm.id)}${shareQs}`,
    audioSampleRate: 44100,
    audioChannels: 2,
    novncUrl: `/novnc.html?vmId=${encodeURIComponent(vm.id)}${shareQs}`,
    clientIp,
    ownerIp: vm.ownerIp || null,
    accessMode,
    isOwner,
    isSharedGuest: !isOwner,
    canManagePower: isOwner,
    shareWarning: !isOwner
      ? 'Cảnh báo: Bạn đang điều khiển phiên máy ảo được chia sẻ từ chủ sở hữu. Mọi thao tác trên màn hình đều hiển thị trực tiếp và các quyền quản trị máy bị khóa.'
      : null,
    shareSecurityNotice: isOwner
      ? SHARE_SECURITY_WARNING
      : 'Cảnh báo: Bạn đang điều khiển phiên máy ảo được chia sẻ từ chủ sở hữu. Mọi thao tác trên màn hình đều hiển thị trực tiếp và các quyền quản trị máy bị khóa.',
  });
});

apiRouter.post('/vms/:id/audio-test', async (req: Request, res: Response) => {
  const auth = authorizeVmAccess(req, res, req.params.id);
  if (!auth) return;
  const slot = vncDesktopService.getVncSlot(auth.vm.id);
  const homeDir = slot?.homeDir || vncDesktopService.getHomeDirForVm(auth.vm.id);
  const result = await vmAudioService.playVerificationChime(auth.vm.id, homeDir);
  return res.json({
    success: result.success,
    vmId: auth.vm.id,
    message: result.message,
  });
});

apiRouter.post('/vms/:id/rebuild', async (req: Request, res: Response) => {
  const vmRecord = requireOwnedVm(req, res, req.params.id);
  if (!vmRecord) return;
  const vm = await vmManager.rebuildVm(vmRecord.id);
  return res.json({ success: !!vm, vm });
});

/**
 * Reload IP / Endpoint Rotation Endpoint (Section VI & User Request)
 * Rotates public IP/port via tunnel reload and updates VM state
 */
apiRouter.post('/reload-ip', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Đổi IP / Cổng (Reload IP)')) return;
  const requestedVmId = (req.body?.vmId as string) || undefined;
  const preferBackup = Boolean(req.body?.preferBackup);
  const clientIp = extractClientIp(req);

  let resolvedVmId = requestedVmId;
  if (requestedVmId) {
    const vm = requireOwnedVm(req, res, requestedVmId);
    if (!vm) return;
    resolvedVmId = vm.id;
  } else {
    const owned = getOwnedVmForIp(vmManager.getAllVms(), clientIp);
    if (!owned) {
      return res.status(404).json({
        success: false,
        error: `IP ${clientIp} hiện chưa có máy ảo nào để đổi cổng/IP.`,
      });
    }
    resolvedVmId = owned.id;
  }

  try {
    const result = await vmManager.reloadIp(resolvedVmId, { preferBackup });
    return res.json({
      success: true,
      mode: result.mode,
      provider: result.provider,
      backupUsed: result.backupUsed,
      refusedProviders: result.refusedProviders,
      relayAvailable: result.relayAvailable,
      relayNotice: result.relayNotice,
      vm: result.vm,
      oldEndpoint: result.oldEndpoint,
      newEndpoint: result.newEndpoint,
      connectionAddress: result.newEndpoint,
      ipAddress: result.vm.ipAddress,
      port: result.port,
      message: result.relayAvailable
        ? `Đã cấp phát địa chỉ IP & Cổng mới thành công: ${result.newEndpoint}`
        : result.relayNotice || `Đã cập nhật IP Egress thật: ${result.newEndpoint}`,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    serverLogger.error('API', `Reload IP failed: ${msg}`);
    return res.status(500).json({ success: false, error: msg });
  }
});

apiRouter.post('/vms/:id/reload-ip', async (req: Request, res: Response) => {
  if (!requireProxyonEnabled(res, 'Đổi IP / Cổng (Reload IP)')) return;
  const ownedVm = requireOwnedVm(req, res, req.params.id);
  if (!ownedVm) return;
  const preferBackup = Boolean(req.body?.preferBackup);
  try {
    const result = await vmManager.reloadIp(ownedVm.id, { preferBackup });
    return res.json({
      success: true,
      mode: result.mode,
      provider: result.provider,
      backupUsed: result.backupUsed,
      refusedProviders: result.refusedProviders,
      relayAvailable: result.relayAvailable,
      relayNotice: result.relayNotice,
      vm: result.vm,
      oldEndpoint: result.oldEndpoint,
      newEndpoint: result.newEndpoint,
      connectionAddress: result.newEndpoint,
      ipAddress: result.vm.ipAddress,
      port: result.port,
      message: result.relayAvailable
        ? `Đã cấp phát địa chỉ IP & Cổng mới cho ${result.vm.name}: ${result.newEndpoint}`
        : result.relayNotice || `Đã cập nhật IP Egress thật cho ${result.vm.name}: ${result.newEndpoint}`,
    });
  } catch (err: unknown) {
    if (err instanceof IpPoolError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: serverLogger.maskSensitiveText(err.message),
      });
    }
    const msg = err instanceof Error ? err.message : String(err);
    serverLogger.error('API', `Reload IP for ${req.params.id} failed: ${msg}`);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Real VM Framebuffer Screenshot Endpoint (QMP Screendump -> Fast In-Memory PNG)
 */
apiRouter.get('/vms/:id/screenshot', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const id = vm.id;
  const shot = await hypervisor.takeScreenshotBuffer(id);
  if (!shot) {
    return res.status(404).json({ success: false, error: 'Framebuffer not available or VM not running' });
  }
  res.setHeader('Content-Type', shot.mimeType);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (shot.width > 0 && shot.height > 0) {
    res.setHeader('X-Framebuffer-Width', String(shot.width));
    res.setHeader('X-Framebuffer-Height', String(shot.height));
  }
  return res.send(shot.buffer);
});

async function resolveVmDisplayTarget(vmId: string, osId: string, status: string) {
  const proc = hypervisor.getVmProcess(vmId);
  if (proc?.vncPort && Number.isInteger(proc.vncPort)) {
    const open = await vncDesktopService.isPortOpen(proc.vncPort, '127.0.0.1', 450);
    if (open) {
      return { source: 'qemu' as const, vncPort: proc.vncPort, display: null as string | null };
    }
  }
  if (osId === 'debian-12' && status !== 'Stopped' && status !== 'Failed') {
    const vncStatus = await vncDesktopService.ensureDebianVncDesktop(vmId);
    if (vncStatus.running) {
      return { source: 'tigervnc-xfce4' as const, vncPort: vncStatus.port, display: vncStatus.display };
    }
  }
  return null;
}

/**
 * Lightweight JPG Snapshot Endpoint (for JPG Polling Mode or Instant Snapshot Download)
 */
apiRouter.get('/vms/:id/screen.jpg', async (req: Request, res: Response) => {
  const auth = authorizeVmAccess(req, res, req.params.id);
  if (!auth) return;
  const { vm } = auth;
  const quality = Math.max(20, Math.min(98, Number(req.query.q) || 75));
  const maxWidthRaw = Number(req.query.w);
  const maxWidth = Number.isFinite(maxWidthRaw) && maxWidthRaw >= 320 ? Math.min(1920, maxWidthRaw) : undefined;
  const download = req.query.download === '1' || req.query.download === 'true';

  const target = await resolveVmDisplayTarget(vm.id, vm.osId, vm.status);
  if (target?.source === 'tigervnc-xfce4' && target.display) {
    const jpgBuf = await vncDesktopService.captureX11Jpeg(target.display, { quality, maxWidth });
    if (jpgBuf) {
      const dims = await rfbControlManager.getDimensions(vm.id, '127.0.0.1', target.vncPort);
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('X-Screen-Width', String(dims.width));
      res.setHeader('X-Screen-Height', String(dims.height));
      if (download) {
        res.setHeader('Content-Disposition', `attachment; filename="moon-desktop-${vm.id}.jpg"`);
      }
      return res.send(jpgBuf);
    }
  }

  const shot = await hypervisor.takeScreenshotBuffer(vm.id);
  if (shot) {
    const jpgBuf = await vncDesktopService.convertPngToJpeg(shot.buffer, { quality, maxWidth });
    if (jpgBuf) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      if (shot.width > 0 && shot.height > 0) {
        res.setHeader('X-Screen-Width', String(shot.width));
        res.setHeader('X-Screen-Height', String(shot.height));
      }
      if (download) {
        res.setHeader('Content-Disposition', `attachment; filename="moon-desktop-${vm.id}.jpg"`);
      }
      return res.send(jpgBuf);
    }
  }

  return res.status(503).json({
    success: false,
    code: 'SCREEN_CAPTURE_UNAVAILABLE',
    error: 'Màn hình đồ họa hoặc ffmpeg x11grab hiện chưa sẵn sàng trên máy chủ này.',
  });
});

/**
 * Live MJPEG Stream Endpoint (`multipart/x-mixed-replace; boundary=moonframe`)
 */
apiRouter.get('/vms/:id/stream.mjpeg', async (req: Request, res: Response) => {
  const auth = authorizeVmAccess(req, res, req.params.id);
  if (!auth) return;
  const { vm } = auth;
  const fps = Math.max(2, Math.min(25, Math.round(Number(req.query.fps) || 12)));
  const quality = Math.max(20, Math.min(95, Math.round(Number(req.query.q) || 68)));
  const maxWidthRaw = Number(req.query.w);
  const maxWidth = Number.isFinite(maxWidthRaw) && maxWidthRaw >= 320 ? Math.min(1920, maxWidthRaw) : undefined;
  const boundary = 'moonframe';

  const target = await resolveVmDisplayTarget(vm.id, vm.osId, vm.status);
  if (target?.source === 'tigervnc-xfce4' && target.display) {
    const proc = vncDesktopService.spawnX11MjpegStream(target.display, { fps, quality, maxWidth, boundary });
    if (!proc || !proc.stdout) {
      return res.status(503).json({
        success: false,
        code: 'STREAM_UNAVAILABLE',
        error: 'ffmpeg không sẵn sàng để truyền luồng MJPEG.',
      });
    }

    res.status(200);
    res.setHeader('Content-Type', `multipart/x-mixed-replace; boundary=${boundary}`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    const stopProc = () => {
      if (closed) return;
      closed = true;
      try {
        proc.stdout?.unpipe(res);
      } catch {}
      try {
        if (proc.exitCode === null) proc.kill('SIGKILL');
      } catch {}
    };

    proc.stdout.pipe(res, { end: false });
    proc.on('close', () => {
      if (!closed && !res.writableEnded) {
        try {
          res.end();
        } catch {}
      }
      closed = true;
    });
    proc.on('error', stopProc);
    req.on('close', stopProc);
    res.on('close', stopProc);
    res.on('error', stopProc);
    return;
  }

  // Fallback for QEMU VMs (QMP PNG -> MJPEG loop)
  const testShot = await hypervisor.takeScreenshotBuffer(vm.id);
  if (!testShot) {
    return res.status(503).json({
      success: false,
      code: 'STREAM_UNAVAILABLE',
      error: 'Máy ảo chưa bật hiển thị đồ họa để truyền stream.',
    });
  }

  res.status(200);
  res.setHeader('Content-Type', `multipart/x-mixed-replace; boundary=${boundary}`);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  req.on('close', () => {
    closed = true;
  });
  res.on('close', () => {
    closed = true;
  });

  const frameDelayMs = Math.max(40, Math.round(1000 / fps));
  while (!closed && !res.writableEnded) {
    const started = Date.now();
    const shot = await hypervisor.takeScreenshotBuffer(vm.id);
    if (closed || res.writableEnded) break;
    if (shot) {
      const jpg = await vncDesktopService.convertPngToJpeg(shot.buffer, { quality, maxWidth });
      if (jpg && !closed && !res.writableEnded) {
        const header = `--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.length}\r\n\r\n`;
        res.write(header);
        res.write(jpg);
        res.write('\r\n');
      }
    }
    const elapsed = Date.now() - started;
    const wait = Math.max(15, frameDelayMs - elapsed);
    await new Promise((r) => setTimeout(r, wait));
  }
  if (!res.writableEnded) {
    try {
      res.end();
    } catch {}
  }
});

/**
 * Lightweight VNC RFB Control Input Endpoint for Stream (MJPEG) & JPG Snapshot Modes
 * Forwards mouse move/click/down/up/wheel and keysyms directly over local RFB control socket.
 */
apiRouter.post('/vms/:id/vnc-input', async (req: Request, res: Response) => {
  const auth = authorizeVmAccess(req, res, req.params.id);
  if (!auth) return;
  const { vm } = auth;
  const body = req.body || {};
  const inputType = typeof body.type === 'string' ? body.type : '';

  const target = await resolveVmDisplayTarget(vm.id, vm.osId, vm.status);
  if (!target?.vncPort) {
    return res.status(503).json({ success: false, error: 'VNC target unavailable for input forwarding' });
  }

  const mouseActionMap: Record<string, 'move' | 'click' | 'down' | 'up' | 'wheel'> = {
    mouse_move: 'move',
    mouse_click: 'click',
    mouse_down: 'down',
    mouse_up: 'up',
    mouse_wheel: 'wheel',
  };
  const mouseAction = mouseActionMap[inputType];
  if (mouseAction) {
    const ok = await rfbControlManager.sendMouse(vm.id, '127.0.0.1', target.vncPort, {
      action: mouseAction,
      normX: typeof body.normX === 'number' ? body.normX : undefined,
      normY: typeof body.normY === 'number' ? body.normY : undefined,
      button: body.button === 'right' || body.button === 'middle' ? body.button : 'left',
      direction: body.direction === 'up' ? 'up' : 'down',
      ticks: typeof body.ticks === 'number' ? body.ticks : undefined,
    });
    return res.json({ success: ok });
  }

  if (inputType === 'key_combo' && Array.isArray(body.keysyms)) {
    const ok = await rfbControlManager.sendKeys(vm.id, '127.0.0.1', target.vncPort, {
      combo: body.keysyms.map((k: unknown) => Number(k)),
    });
    return res.json({ success: ok });
  }

  if (inputType === 'key_seq' && Array.isArray(body.keysyms)) {
    const ok = await rfbControlManager.sendKeys(vm.id, '127.0.0.1', target.vncPort, {
      sequence: body.keysyms.map((k: unknown) => Number(k)),
    });
    return res.json({ success: ok });
  }

  if (inputType === 'key' && Number.isFinite(Number(body.keysym))) {
    const ok = await rfbControlManager.sendKeys(vm.id, '127.0.0.1', target.vncPort, {
      single: {
        keysym: Number(body.keysym),
        down: typeof body.down === 'boolean' ? body.down : undefined,
      },
    });
    return res.json({ success: ok });
  }

  return res.status(400).json({ success: false, error: 'Unsupported vnc-input payload' });
});

/**
 * Real QMP VM Status Endpoint
 */
apiRouter.get('/vms/:id/qmp-status', async (req: Request, res: Response) => {
  const vm = requireOwnedVm(req, res, req.params.id);
  if (!vm) return;
  const status = await hypervisor.queryStatus(vm.id);
  return res.json({ success: !!status, status });
});

/**
 * Full Interactive Mouse, Keyboard Combo, Text & Legacy Key Injection via QMP
 */
apiRouter.post('/vms/:id/input', async (req: Request, res: Response) => {
  const ownedVm = requireOwnedVm(req, res, req.params.id);
  if (!ownedVm) return;
  const id = ownedVm.id;
  const body = req.body || {};
  const inputType = typeof body.type === 'string' ? body.type : undefined;

  if (inputType === 'mouse_move') {
    const normX = Number(body.normX);
    const normY = Number(body.normY);
    if (!Number.isFinite(normX) || !Number.isFinite(normY)) {
      return res.status(400).json({ success: false, error: 'Invalid normX/normY coordinates' });
    }
    const ok = await hypervisor.sendMouseInput(id, { action: 'move', normX, normY });
    return res.json({ success: ok });
  }

  if (inputType === 'mouse_click') {
    const normX = Number(body.normX);
    const normY = Number(body.normY);
    if (!Number.isFinite(normX) || !Number.isFinite(normY)) {
      return res.status(400).json({ success: false, error: 'Invalid normX/normY coordinates' });
    }
    const button = body.button === 'right' || body.button === 'middle' ? body.button : 'left';
    const doubleClick = Boolean(body.doubleClick);
    const ok = await hypervisor.sendMouseInput(id, {
      action: 'click',
      normX,
      normY,
      button,
      doubleClick,
    });
    return res.json({ success: ok });
  }

  if (inputType === 'mouse_down' || inputType === 'mouse_up') {
    const normX = typeof body.normX === 'number' ? body.normX : undefined;
    const normY = typeof body.normY === 'number' ? body.normY : undefined;
    const button = body.button === 'right' || body.button === 'middle' ? body.button : 'left';
    const ok = await hypervisor.sendMouseInput(id, {
      action: inputType === 'mouse_down' ? 'down' : 'up',
      normX,
      normY,
      button,
    });
    return res.json({ success: ok });
  }

  if (inputType === 'mouse_wheel') {
    const normX = typeof body.normX === 'number' ? body.normX : undefined;
    const normY = typeof body.normY === 'number' ? body.normY : undefined;
    const direction = body.direction === 'up' ? 'up' : 'down';
    const ok = await hypervisor.sendMouseInput(id, {
      action: 'wheel',
      normX,
      normY,
      direction,
    });
    return res.json({ success: ok });
  }

  if (inputType === 'key_combo') {
    if (!Array.isArray(body.keys) || body.keys.length === 0) {
      return res.status(400).json({ success: false, error: 'Missing keys array for key_combo' });
    }
    const ok = await hypervisor.sendKeyCombo(
      id,
      body.keys.map((k: unknown) => String(k))
    );
    return res.json({ success: ok });
  }

  if (inputType === 'text') {
    if (typeof body.text !== 'string' || body.text.length === 0) {
      return res.status(400).json({ success: false, error: 'Missing text parameter' });
    }
    const ok = await hypervisor.sendTextInput(id, body.text);
    return res.json({ success: ok });
  }

  const { key } = body;
  if (!key) {
    return res.status(400).json({ success: false, error: 'Missing key parameter' });
  }
  const ok = await hypervisor.sendInputKey(id, String(key));
  return res.json({ success: ok });
});

/**
 * File Upload Endpoint:
 * Mode 1: 'folder' -> Saves directly to user's directory (Desktop, Downloads, etc.)
 * Mode 2: 'install' -> Automatically executes/installs .exe (via Wine), .deb, or script
 */
apiRouter.post('/files/upload', upload.single('file'), async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Vui lòng chọn một tệp để tải lên.' });
    }

    const mode = (req.body.mode === 'install' ? 'install' : 'folder') as 'folder' | 'install';
    const targetDir = req.body.targetDir as string | undefined;
    const requestedVmId = typeof req.body.vmId === 'string' ? req.body.vmId.trim() : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) {
      try {
        fs.unlinkSync(req.file.path);
      } catch {
        // ignore temp cleanup
      }
      return;
    }

    const result = await fileTransferService.handleUploadedFile({
      tempFilePath: req.file.path,
      originalFileName: req.file.originalname,
      targetDir,
      mode,
      vmId: scope.vmId,
    });

    return res.json({
      success: true,
      file: result,
      message: mode === 'install'
        ? `Đã tải lên và kích hoạt tự động cài đặt / chạy tệp ${result.fileName}!`
        : `Đã lưu tệp ${result.fileName} vào thư mục ${result.targetDir}!`,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    serverLogger.error('FileTransfer', `Upload failed: ${msg}`);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Directory Files Listing Endpoint
 */
apiRouter.get('/files/list', (req: Request, res: Response) => {
  try {
    const dir = req.query.dir as string | undefined;
    const requestedVmId = typeof req.query.vmId === 'string' ? req.query.vmId.trim() : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const result = fileTransferService.listFiles(dir, scope.vmId);
    return res.json({ success: true, ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Software Icon Endpoint (.png extracted via icoutils or crisp .svg badge)
 */
apiRouter.get('/files/icon', (req: Request, res: Response) => {
  try {
    const file = typeof req.query.file === 'string' ? req.query.file.trim() : '';
    const requestedVmId = typeof req.query.vmId === 'string' ? req.query.vmId.trim() : '';
    if (!file) {
      return res.status(400).json({ success: false, error: 'Missing icon file name' });
    }
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const resolved = fileTransferService.resolveIconPath(file, scope.vmId);
    if (!resolved) {
      return res.status(404).json({ success: false, error: 'Icon not found' });
    }
    if (resolved.endsWith('.svg')) {
      res.setHeader('Content-Type', 'image/svg+xml');
    } else if (resolved.endsWith('.png')) {
      res.setHeader('Content-Type', 'image/png');
    }
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.sendFile(resolved);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * File Execution Endpoint (.exe with Wine, .deb with apt, .sh with bash)
 */
apiRouter.post('/files/execute', async (req: Request, res: Response) => {
  try {
    const { filePath, vmId } = req.body || {};
    if (!filePath) {
      return res.status(400).json({ success: false, error: 'Thiếu đường dẫn tệp tin (filePath).' });
    }
    const requestedVmId = typeof vmId === 'string' ? vmId.trim() : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const result = await fileTransferService.executeFile(String(filePath), scope.vmId);
    return res.json({ ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * File Deletion Endpoint (Owner-only when VM scoped)
 */
apiRouter.delete('/files', (req: Request, res: Response) => {
  try {
    const filePath = req.query.path as string;
    const requestedVmId = typeof req.query.vmId === 'string' ? req.query.vmId.trim() : '';
    if (!filePath) {
      return res.status(400).json({ success: false, error: 'Thiếu đường dẫn tệp tin (path).' });
    }
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined, { requireOwner: true });
    if (!scope.resolved) return;
    const ok = fileTransferService.deleteFile(filePath, scope.vmId);
    return res.json({ success: ok, message: 'Đã xóa tệp tin thành công.' });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * App & Game Store Catalog Endpoint
 */
apiRouter.get('/apps', (req: Request, res: Response) => {
  try {
    const requestedVmId = typeof req.query.vmId === 'string' ? req.query.vmId.trim() : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const catalog = appStoreService.getCatalog(scope.vmId);
    return res.json({ success: true, catalog });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Custom .deb Packages Listing Endpoint (per VM)
 */
apiRouter.get('/apps/deb/list', (req: Request, res: Response) => {
  try {
    const requestedVmId = typeof req.query.vmId === 'string' ? req.query.vmId.trim() : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const packages = fileTransferService.listCustomDebPackages(scope.vmId);
    return res.json({ success: true, packages });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Custom .deb Install from Direct URL Endpoint
 */
apiRouter.post('/apps/deb/install-url', async (req: Request, res: Response) => {
  try {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const requestedVmId =
      typeof req.query.vmId === 'string'
        ? req.query.vmId.trim()
        : typeof req.body?.vmId === 'string'
        ? req.body.vmId.trim()
        : '';
    if (!url) {
      return res.status(400).json({ success: false, error: 'Vui lòng cung cấp URL tải tệp .deb.' });
    }
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const result = await appStoreService.installDebFromUrl(url, scope.vmId);
    return res.status(result.success ? 200 : 400).json({ ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * Custom .deb Uninstall Endpoint (Owner-only)
 */
apiRouter.post('/apps/deb/uninstall', (req: Request, res: Response) => {
  try {
    const packageName = typeof req.body?.packageName === 'string' ? req.body.packageName.trim() : '';
    const requestedVmId =
      typeof req.query.vmId === 'string'
        ? req.query.vmId.trim()
        : typeof req.body?.vmId === 'string'
        ? req.body.vmId.trim()
        : '';
    if (!packageName) {
      return res.status(400).json({ success: false, error: 'Thiếu tên gói packageName.' });
    }
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined, { requireOwner: true });
    if (!scope.resolved) return;
    const result = fileTransferService.uninstallCustomDebPackage(packageName, scope.vmId);
    return res.status(result.success ? 200 : 400).json({ ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * App Installation Endpoint (explicit user trigger required)
 */
apiRouter.post('/apps/:appId/install', async (req: Request, res: Response) => {
  try {
    const { appId } = req.params;
    const requestedVmId =
      typeof req.query.vmId === 'string'
        ? req.query.vmId.trim()
        : typeof req.body?.vmId === 'string'
        ? req.body.vmId.trim()
        : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const result = await appStoreService.installApp(appId, scope.vmId);
    return res.json({ ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * App Launch Endpoint
 */
apiRouter.post('/apps/:appId/launch', async (req: Request, res: Response) => {
  try {
    const { appId } = req.params;
    const requestedVmId =
      typeof req.query.vmId === 'string'
        ? req.query.vmId.trim()
        : typeof req.body?.vmId === 'string'
        ? req.body.vmId.trim()
        : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined);
    if (!scope.resolved) return;
    const result = await appStoreService.launchApp(appId, scope.vmId);
    return res.json({ ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});

/**
 * App Uninstall Endpoint
 */
apiRouter.post('/apps/:appId/uninstall', (req: Request, res: Response) => {
  try {
    const { appId } = req.params;
    const requestedVmId =
      typeof req.query.vmId === 'string'
        ? req.query.vmId.trim()
        : typeof req.body?.vmId === 'string'
        ? req.body.vmId.trim()
        : '';
    const scope = resolveScopedVmId(req, res, requestedVmId || undefined, { requireOwner: true });
    if (!scope.resolved) return;
    const result = appStoreService.uninstallApp(appId, scope.vmId);
    return res.json({ ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ success: false, error: msg });
  }
});


