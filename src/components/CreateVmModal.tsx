import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Plus,
  Cpu,
  HardDrive,
  Layers,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  Download,
  Trash2,
  CheckCircle2,
  Globe,
  Network,
  Shuffle,
  ListFilter,
  UserCheck,
  UploadCloud,
  Lock,
} from 'lucide-react';
import { OsSelector } from './OsSelector';
import { SupportedOsId, OsDefinition } from '../server/imageManager';
import type { IpSelectionMode, PreCreateNetworkIpConfig } from './IpConfigurationModal';
import {
  FREE_PROXY_WARNING,
  HOST_EXPOSURE_WARNING,
  PROXYSCRAPE_REFERENCE_URL,
  ProxyOnValue,
} from '../utils/networkWarnings';

interface AvailableIpPoolItem {
  id: string;
  ipAddress: string;
  port: number | null;
  protocol: string;
  countryCode: string;
  countryName: string;
  region: string;
  provider: string;
  ipType: string;
  routingCapability: string;
  status: string;
  verifiedOutboundIp: string | null;
  latencyMs: number | null;
  hasAuth: boolean;
}

interface IpPoolSummaryResponse {
  proxyon?: ProxyOnValue;
  ipModeLabel?: string;
  clientIp: string;
  availableIps: AvailableIpPoolItem[];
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
    countryCode: string | null;
    countryName: string | null;
    region: string | null;
    org: string | null;
  };
}

interface ImagePreflightItem {
  osId: SupportedOsId;
  status: string;
  mediaState?: string;
  filePath?: string;
  exists?: boolean;
  sizeBytes?: number;
  expectedSizeBytes?: number;
  progressPercent?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  autoDownloadAvailable?: boolean;
  dockurVersion?: string;
  sourceLabel?: string;
  checksumVerified?: boolean;
  checksumStatus?: 'VERIFIED' | 'MISMATCH' | 'UNVERIFIED' | 'MISSING';
  sha256Expected?: string;
  sha256Actual?: string;
  verifiedAt?: string;
  error?: string;
  remediation?: string;
}

interface CreateVmModalProps {
  isOpen: boolean;
  onClose: () => void;
  proxyon?: ProxyOnValue;
  osList: OsDefinition[];
  initialOs?: SupportedOsId;
  initialNetworkConfig?: PreCreateNetworkIpConfig;
  onVmCreated: (vm: any) => void;
}

export function CreateVmModal({ isOpen, onClose, proxyon = 'true', osList, initialOs, initialNetworkConfig, onVmCreated }: CreateVmModalProps) {
  const [selectedOs, setSelectedOs] = useState<SupportedOsId>(initialOs || 'debian-12');
  const [vmName, setVmName] = useState<string>('');
  const [cores, setCores] = useState<number>(2);
  const [memoryMb, setMemoryMb] = useState<number>(initialOs === 'windows-10' ? 4096 : initialOs === 'windows-7' ? 1024 : 2048);
  const [diskGb, setDiskGb] = useState<number>(40);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isoActionBusy, setIsoActionBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [imageStatuses, setImageStatuses] = useState<Record<string, ImagePreflightItem>>({});
  const [kvmAvailable, setKvmAvailable] = useState<boolean | null>(null);
  const [hostMemInfo, setHostMemInfo] = useState<{ total: string; available: string } | null>(null);
  const [ipQuota, setIpQuota] = useState<{
    allowed: boolean;
    clientIp: string;
    activeCount: number;
    maxMachines: number;
    existingVm?: { id: string; name: string; osId: string; status: string };
    error?: string;
  } | null>(null);
  const [deletingOwnedVm, setDeletingOwnedVm] = useState<boolean>(false);

  // Network / Dedicated IP Configuration State (Strict Defaults Applied)
  const [ipPoolSummary, setIpPoolSummary] = useState<IpPoolSummaryResponse | null>(null);
  const [ipMode, setIpMode] = useState<IpSelectionMode>(initialNetworkConfig?.mode || 'random');
  const [ipCountryCode, setIpCountryCode] = useState<string>(initialNetworkConfig?.countryCode || 'ANY');
  const [ipProtocolFilter, setIpProtocolFilter] = useState<'ANY' | 'http' | 'https' | 'socks5'>(
    initialNetworkConfig?.protocol || 'ANY'
  );
  const [selectedIpRecordId, setSelectedIpRecordId] = useState<string>(initialNetworkConfig?.ipRecordId || '');
  const [requireDedicatedIp, setRequireDedicatedIp] = useState<boolean>(
    initialNetworkConfig ? initialNetworkConfig.mode !== 'private_only' : true
  );
  const [autoFallbackOnConflict, setAutoFallbackOnConflict] = useState<boolean>(
    initialNetworkConfig?.autoFallbackOnConflict ?? true
  );
  const [useMyIpPort, setUseMyIpPort] = useState<string>(
    initialNetworkConfig?.useMyIpGatewayPort ? String(initialNetworkConfig.useMyIpGatewayPort) : ''
  );
  const [useMyIpProtocol, setUseMyIpProtocol] = useState<'http' | 'socks5' | 'https'>('http');
  const [useMyIpCheck, setUseMyIpCheck] = useState<{
    clientPublicIp: string;
    hostEgressIp: string | null;
    canRouteOutboundViaClientIp: boolean;
    explanation: string;
  } | null>(null);
  const [checkingUseMyIp, setCheckingUseMyIp] = useState<boolean>(false);

  // Import My IP Fields
  const [importIp, setImportIp] = useState<string>('');
  const [importPort, setImportPort] = useState<string>('8080');
  const [importProtocol, setImportProtocol] = useState<'http' | 'https' | 'socks5' | 'direct-routed'>('http');
  const [importProvider, setImportProvider] = useState<string>('user-imported');
  const [importCountry, setImportCountry] = useState<string>('');
  const [importUsername, setImportUsername] = useState<string>('');
  const [importPassword, setImportPassword] = useState<string>('');
  const [importingIp, setImportingIp] = useState<boolean>(false);
  const [importResultMsg, setImportResultMsg] = useState<string | null>(null);
  const [syncingPool, setSyncingPool] = useState<boolean>(false);

  const fetchIpQuota = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/ip-quota');
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) {
        setIpQuota(json);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchIpPool = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/network/ip-pool');
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) {
        setIpPoolSummary(json);
        if (Array.isArray(json.availableIps) && json.availableIps.length > 0 && !selectedIpRecordId) {
          setSelectedIpRecordId(json.availableIps[0].id);
        }
      }
    } catch {
      // ignore
    }
  }, [selectedIpRecordId]);

  const checkUseMyIp = useCallback(async () => {
    setCheckingUseMyIp(true);
    try {
      const portNum = useMyIpPort.trim() ? Number(useMyIpPort.trim()) : undefined;
      const res = await fetch('/api/v1/network/use-my-ip/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(portNum ? { gatewayPort: portNum, protocol: useMyIpProtocol } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (json?.success) {
        setUseMyIpCheck(json);
      }
    } catch {
      // ignore
    } finally {
      setCheckingUseMyIp(false);
    }
  }, [useMyIpPort, useMyIpProtocol]);

  const fetchImages = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/images');
      if (!res.ok) return;
      const imgJson = await res.json();
      if (imgJson?.success && Array.isArray(imgJson.images)) {
        const map: Record<string, ImagePreflightItem> = {};
        for (const item of imgJson.images) {
          map[item.osId] = item;
        }
        setImageStatuses(map);
      }
    } catch {
      // ignore
    }
  }, []);

  const applyOsDefaults = (osId: SupportedOsId) => {
    setSelectedOs(osId);
    setError(null);
    const osDef = osList.find((o) => o.id === osId);
    if (osId === 'windows-7') {
      setMemoryMb(1024);
      setDiskGb(Math.max(40, osDef?.minDiskGb || 40));
    } else if (osDef) {
      setMemoryMb(osDef.recommendedRamMb || (osId === 'windows-10' ? 4096 : 2048));
      setDiskGb(Math.max(40, osDef.minDiskGb || 40));
    } else if (osId === 'windows-10') {
      setMemoryMb(4096);
      setDiskGb(40);
    } else {
      setMemoryMb(2048);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    applyOsDefaults(initialOs || 'debian-12');
    const nextMode = initialNetworkConfig?.mode || 'random';
    setIpMode(nextMode);
    setIpCountryCode(initialNetworkConfig?.countryCode || 'ANY');
    setIpProtocolFilter(initialNetworkConfig?.protocol || 'ANY');
    setSelectedIpRecordId(initialNetworkConfig?.ipRecordId || '');
    setRequireDedicatedIp(nextMode !== 'private_only');
    setImportResultMsg(null);

    fetchImages();
    void fetchIpQuota();
    void fetchIpPool();
    if (proxyon === 'true') {
      void checkUseMyIp();
    }
    fetch('/api/v1/infra')
      .then((r) => (r.ok ? r.json() : null))
      .then((infraJson) => {
        if (infraJson?.success && infraJson.report?.virtualization) {
          setKvmAvailable(Boolean(infraJson.report.virtualization.kvmAvailable));
        }
        if (infraJson?.success && infraJson.report?.memory) {
          setHostMemInfo({
            total: infraJson.report.memory.totalFormatted,
            available: infraJson.report.memory.availableFormatted,
          });
        }
      })
      .catch(() => null);
  }, [isOpen, initialOs, fetchImages, fetchIpQuota, fetchIpPool]);

  const selectedMedia = imageStatuses[selectedOs];
  const isDownloadingOrVerifying =
    selectedMedia?.status === 'DOWNLOADING' || selectedMedia?.status === 'VERIFYING';

  useEffect(() => {
    if (!isOpen || !isDownloadingOrVerifying) return;
    const timer = setInterval(() => {
      void fetchImages();
    }, 1500);
    return () => clearInterval(timer);
  }, [isOpen, isDownloadingOrVerifying, fetchImages]);

  if (!isOpen) return null;

  const handleSelectOs = (osId: SupportedOsId) => {
    applyOsDefaults(osId);
  };

  const handleIsoAction = async (action: 'download' | 'abort' | 'verify' | 'delete') => {
    setIsoActionBusy(true);
    setError(null);
    try {
      const url = action === 'delete' ? `/api/v1/images/${selectedOs}` : `/api/v1/images/${selectedOs}/${action}`;
      const res = await fetch(url, { method: action === 'delete' ? 'DELETE' : 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok && json.error) {
        setError(json.error);
      }
      await fetchImages();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsoActionBusy(false);
    }
  };

  const effectiveProxyon: ProxyOnValue =
    proxyon === 'false' || ipPoolSummary?.proxyon === 'false' ? 'false' : 'true';
  const isProxyLocked = effectiveProxyon === 'false';
  const isWindowsOs = selectedOs === 'windows-10' || selectedOs === 'windows-7';
  const isMediaBlocked = false;

  const handleSyncIpPool = async () => {
    setSyncingPool(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/network/providers/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          includeProxyScrape: true,
          protocol: ipProtocolFilter !== 'ANY' ? ipProtocolFilter : undefined,
          countryCode: ipCountryCode !== 'ANY' ? ipCountryCode : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (json?.success) {
        await fetchIpPool();
      } else if (json?.error) {
        setError(json.error);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingPool(false);
    }
  };

  const handleImportAndVerifyIp = async () => {
    setImportingIp(true);
    setError(null);
    setImportResultMsg(null);
    try {
      const res = await fetch('/api/v1/network/ip-pool/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ipAddress: importIp.trim(),
          port: importPort.trim() ? Number(importPort.trim()) : undefined,
          protocol: importProtocol,
          provider: importProvider.trim() || 'user-imported',
          countryCode: importCountry.trim() || undefined,
          username: importUsername.trim() || undefined,
          password: importPassword || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Không thể xác thực IP đã nhập.');
      }
      setImportResultMsg(
        `Đã xác thực & mã hóa (${json.record.ipAddress}${json.record.port ? `:${json.record.port}` : ''} · ${json.record.countryCode} · Outbound=${json.probe.outboundIp}). Đã sẵn sàng chọn!`
      );
      setSelectedIpRecordId(json.record.id);
      setIpMode('select_available');
      setImportPassword('');
      await fetchIpPool();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingIp(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);

    const targetDef = osList.find((o) => o.id === selectedOs);
    const finalName = vmName.trim() || `Cloud VPS (${targetDef?.name || selectedOs})`;

    const networkIpConfig: Record<string, unknown> = isProxyLocked
      ? { mode: 'direct_host_egress' }
      : {
          mode: ipMode,
          countryCode: ipCountryCode || 'ANY',
          protocol: ipProtocolFilter,
          requireDedicatedIp: ipMode === 'private_only' ? false : requireDedicatedIp,
          autoFallbackOnConflict: ipMode === 'select_available' ? autoFallbackOnConflict : true,
        };

    if (!isProxyLocked && ipMode === 'select_available') {
      networkIpConfig.ipRecordId = selectedIpRecordId;
    } else if (!isProxyLocked && ipMode === 'use_my_ip') {
      if (useMyIpPort.trim()) {
        networkIpConfig.useMyIpGatewayPort = Number(useMyIpPort.trim());
        networkIpConfig.useMyIpProtocol = useMyIpProtocol;
      }
    } else if (!isProxyLocked && ipMode === 'import_my_ip') {
      networkIpConfig.importConfig = {
        ipAddress: importIp.trim(),
        port: importPort.trim() ? Number(importPort.trim()) : undefined,
        protocol: importProtocol,
        provider: importProvider.trim() || 'user-imported',
        countryCode: importCountry.trim() || undefined,
        username: importUsername.trim() || undefined,
        password: importPassword || undefined,
      };
    }

    try {
      const res = await fetch('/api/v1/vms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          osId: selectedOs,
          name: finalName,
          cores,
          memoryMb,
          diskGb,
          networkIpConfig,
        }),
      });

      const json = await res.json();
      if (res.ok && json.success) {
        onVmCreated(json.vm);
        onClose();
      } else {
        if (res.status === 409 && json.code === 'IP_MACHINE_LIMIT_REACHED') {
          setIpQuota({
            allowed: false,
            clientIp: json.clientIp,
            activeCount: json.activeCount,
            maxMachines: json.maxMachines,
            existingVm: json.existingVm,
            error: json.error,
          });
        }
        await fetchIpPool();
        throw new Error(json.error || 'Không thể tạo máy ảo mới.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteOwnedVm = async () => {
    if (!ipQuota?.existingVm?.id) return;
    setDeletingOwnedVm(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/vms/${encodeURIComponent(ipQuota.existingVm.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || 'Không thể xóa máy ảo hiện tại.');
      }
      await fetchIpQuota();
      onVmCreated(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingOwnedVm(false);
    }
  };

  const dlMb = ((selectedMedia?.downloadedBytes || 0) / (1024 * 1024)).toFixed(0);
  const totalMb = ((selectedMedia?.totalBytes || selectedMedia?.expectedSizeBytes || 0) / (1024 * 1024)).toFixed(0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-[#0d1424] border border-[#1e2a44] rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-[#1e2a44] flex items-center justify-between bg-[#0a101d]">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-[#2f8bff]/10 border border-[#2f8bff]/30 text-[#2f8bff]">
              <Plus className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white tracking-tight">
                Tạo máy ảo Cloud VPS mới
              </h2>
              <p className="text-xs text-[#8a99ad]">
                Lựa chọn giữa Debian 12 (Linux), Windows 10 (UEFI) hoặc Windows 7 (Legacy)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cửa sổ tạo máy ảo"
            className="p-1.5 rounded-lg text-[#8a99ad] hover:text-white hover:bg-[#1e2a44] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body + Pinned Footer */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {ipQuota && (
            <div
              className={`p-3 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
                ipQuota.allowed
                  ? 'bg-[#070b14] border-[#1e2a44] text-[#8a99ad]'
                  : 'bg-amber-500/10 border-amber-500/35 text-amber-200'
              }`}
            >
              <div>
                <span className="font-mono font-semibold text-white">IP: {ipQuota.clientIp}</span>
                {' · '}
                <span>
                  Giới hạn {ipQuota.activeCount}/{ipQuota.maxMachines} máy ảo cho mỗi địa chỉ IP
                  {ipQuota.allowed
                    ? ' (Còn trống 1 slot).'
                    : ` (Đang dùng: ${ipQuota.existingVm?.name || ipQuota.existingVm?.id} — phải xóa máy này trước khi tạo máy mới).`}
                </span>
              </div>
              {!ipQuota.allowed && ipQuota.existingVm && (
                <button
                  type="button"
                  disabled={deletingOwnedVm}
                  onClick={handleDeleteOwnedVm}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/40 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deletingOwnedVm ? 'Đang xóa...' : `Xóa máy ${ipQuota.existingVm.name}`}</span>
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
              {error}
            </div>
          )}

          {/* OS Selector */}
          <OsSelector
            selectedOs={selectedOs}
            onSelectOs={handleSelectOs}
            osList={osList}
            disabled={isSubmitting}
          />

          {/* Auto-configured dockurr/windows ISO Engine & Management Panel */}
          {isWindowsOs && (
            <div className="p-3.5 rounded-xl bg-sky-500/10 border border-sky-500/30 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <RefreshCw className={`w-5 h-5 text-sky-400 shrink-0 mt-0.5 ${isDownloadingOrVerifying ? 'animate-spin' : ''}`} />
                  <div className="text-xs text-sky-100/90 leading-relaxed space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sky-300">
                        {selectedMedia?.status === 'READY'
                          ? `Bộ cài đặt ${selectedOs === 'windows-10' ? 'Windows 10' : 'Windows 7'} ISO đã sẵn sàng`
                          : selectedMedia?.status === 'VERIFYING'
                          ? `Đang xác minh mã băm SHA-256 cho ISO...`
                          : selectedMedia?.status === 'DOWNLOADING'
                          ? `Đang tải ISO (${dlMb}/${totalMb} MB — ${selectedMedia.progressPercent || 0}%)`
                          : selectedMedia?.status === 'ERROR'
                          ? `Lỗi tải/xác minh ISO ${selectedOs === 'windows-10' ? 'Windows 10' : 'Windows 7'}`
                          : `Quản lý ISO ${selectedOs === 'windows-10' ? 'Windows 10' : 'Windows 7'} (VERSION=${selectedMedia?.dockurVersion || (selectedOs === 'windows-10' ? '10' : '7u')})`}
                      </span>
                      {selectedMedia?.checksumStatus === 'VERIFIED' && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-mono text-[10px]">
                          <CheckCircle2 className="w-3 h-3" /> SHA-256 VERIFIED
                        </span>
                      )}
                      {selectedMedia?.checksumStatus === 'MISMATCH' && (
                        <span className="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/40 font-mono text-[10px]">
                          CHECKSUM MISMATCH
                        </span>
                      )}
                    </div>
                    <p className="text-[#c7dcf7]">
                      {selectedMedia?.status === 'READY' && selectedMedia.exists
                        ? `Đã lưu cục bộ (${((selectedMedia.sizeBytes || 0) / (1024 * 1024 * 1024)).toFixed(2)} GiB). Khi tạo VM, hệ thống cũng hỗ trợ stream HTTP-Range NBD để tiết kiệm RAM container.`
                        : 'Hệ thống tự động stream qua NBD (~64 MiB cache) khi khởi tạo VM, hoặc bạn có thể tải sẵn và kiểm tra SHA-256 cục bộ ngay tại đây.'}
                    </p>
                    {selectedMedia?.sha256Expected && (
                      <p className="text-[11px] font-mono text-sky-300/75 truncate max-w-xl" title={selectedMedia.sha256Expected}>
                        SHA-256 chuẩn: {selectedMedia.sha256Expected.slice(0, 24)}...
                      </p>
                    )}
                    {selectedMedia?.error && (
                      <p className="text-red-300 font-mono text-[11px]">
                        {selectedMedia.error} {selectedMedia.remediation ? `— ${selectedMedia.remediation}` : ''}
                      </p>
                    )}
                    {kvmAvailable === false && (
                      <p className="text-amber-300/90">
                        Lưu ý hạ tầng: Máy chủ container không có <code className="font-mono">/dev/kvm</code> (chạy QEMU TCG software emulation{hostMemInfo ? ` • RAM Host: ${hostMemInfo.available} trống / ${hostMemInfo.total}` : ''}).
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Download Progress Bar */}
              {isDownloadingOrVerifying && (
                <div className="space-y-1">
                  <div className="h-2 w-full bg-[#070b14] rounded-full overflow-hidden border border-[#1e2a44]">
                    <div
                      className="h-full bg-[#2f8bff] transition-all duration-300"
                      style={{ width: `${Math.max(2, Math.min(100, selectedMedia?.progressPercent || 0))}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[10px] font-mono text-sky-300/80">
                    <span>{selectedMedia?.sourceLabel}</span>
                    <span>{selectedMedia?.progressPercent || 0}%</span>
                  </div>
                </div>
              )}

              {/* ISO Action Buttons */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {isDownloadingOrVerifying ? (
                  <button
                    type="button"
                    disabled={isoActionBusy}
                    onClick={() => handleIsoAction('abort')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/40 text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    Hủy tải ISO
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isoActionBusy}
                      onClick={() => handleIsoAction('download')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#070b14] hover:bg-[#1e2a44] text-sky-300 border border-sky-500/40 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {selectedMedia?.status === 'ERROR'
                        ? 'Thử tải lại ISO'
                        : selectedMedia?.exists
                        ? 'Tải lại / Cập nhật ISO'
                        : 'Tải & Kiểm tra ISO (SHA-256)'}
                    </button>
                    {selectedMedia?.exists && (
                      <>
                        <button
                          type="button"
                          disabled={isoActionBusy}
                          onClick={() => handleIsoAction('verify')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#070b14] hover:bg-[#1e2a44] text-emerald-300 border border-emerald-500/40 text-[11px] font-semibold transition-colors cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Xác minh SHA-256
                        </button>
                        <button
                          type="button"
                          disabled={isoActionBusy}
                          onClick={() => handleIsoAction('delete')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#070b14] hover:bg-red-500/20 text-[#8a99ad] hover:text-red-300 border border-[#1e2a44] text-[11px] font-semibold transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Xóa ISO cục bộ (Giải phóng RAM)
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Windows 10 UEFI + TPM 2.0 Architecture Info */}
          {selectedOs === 'windows-10' && (
            <div className="p-3 rounded-xl bg-[#2f8bff]/10 border border-[#2f8bff]/30 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-[#2f8bff] shrink-0 mt-0.5" />
              <div className="text-xs text-[#c7dcf7] leading-relaxed">
                <span className="font-semibold text-[#2f8bff] block mb-0.5">
                  Cấu hình Windows 10 Pro (UEFI + TPM 2.0 + AHCI):
                </span>
                Sử dụng máy ảo QEMU Q35, firmware UEFI (OVMF), TPM 2.0 (swtpm), ổ cứng QCOW2 SATA và card mạng Intel e1000e. Yêu cầu file ISO/đĩa Windows 10 hợp lệ trên máy chủ; tài khoản quản trị mặc định có đầy đủ quyền Administrator với UAC tiêu chuẩn.
              </div>
            </div>
          )}

          {/* Windows 7 Security Warning */}
          {selectedOs === 'windows-7' && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-200/90 leading-relaxed">
                <span className="font-semibold text-amber-400 block mb-0.5">
                  Lưu ý bảo mật & bộ nhớ Windows 7:
                </span>
                Hệ điều hành Windows 7 đã kết thúc hỗ trợ cập nhật từ Microsoft. Máy ảo được cấu hình chuẩn Legacy PC (i440fx, SeaBIOS, IDE, Intel e1000) và áp dụng giới hạn RAM an toàn chống tràn bộ nhớ (OOM) khi bung file cài đặt.
              </div>
            </div>
          )}

          {/* VM Name */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#8a99ad] uppercase">
              Tên máy ảo (VM Name)
            </label>
            <input
              type="text"
              placeholder={
                selectedOs === 'windows-10'
                  ? 'Cloud Windows 10 Pro Workstation'
                  : selectedOs === 'windows-7'
                  ? 'Cloud Windows 7 Workstation'
                  : 'Cloud Debian 12 Linux'
              }
              value={vmName}
              onChange={(e) => setVmName(e.target.value)}
              disabled={isSubmitting}
              className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-4 py-2.5 text-sm text-white placeholder-[#8a99ad]/40 focus:outline-none focus:border-[#2f8bff]"
            />
          </div>

          {/* Resource Configurations */}
          <div className="grid grid-cols-3 gap-3">
            {/* CPU Cores */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#8a99ad] uppercase flex items-center gap-1">
                <Cpu className="w-3.5 h-3.5" /> Cores
              </label>
              <select
                value={cores}
                onChange={(e) => setCores(Number(e.target.value))}
                disabled={isSubmitting}
                className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
              >
                <option value={1}>1 vCPU</option>
                <option value={2}>2 vCPUs</option>
                <option value={4}>4 vCPUs</option>
              </select>
            </div>

            {/* RAM */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#8a99ad] uppercase flex items-center gap-1">
                <Layers className="w-3.5 h-3.5" /> RAM
              </label>
              <select
                value={memoryMb}
                onChange={(e) => setMemoryMb(Number(e.target.value))}
                disabled={isSubmitting}
                className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
              >
                <option value={1024}>1 GB (An toàn Win7 Container)</option>
                <option value={2048}>2 GB (Khuyến nghị Debian/Win7)</option>
                <option value={4096}>4 GB (Khuyến nghị Win10)</option>
                <option value={8192}>8 GB (Host &gt;= 16GB)</option>
              </select>
            </div>

            {/* Disk */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#8a99ad] uppercase flex items-center gap-1">
                <HardDrive className="w-3.5 h-3.5" /> Ổ đĩa
              </label>
              <select
                value={diskGb}
                onChange={(e) => setDiskGb(Number(e.target.value))}
                disabled={isSubmitting}
                className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
              >
                <option value={20}>20 GB</option>
                <option value={40}>40 GB (Khuyến nghị)</option>
                <option value={80}>80 GB</option>
              </select>
            </div>
          </div>

          {/* Network / Dedicated IP Configuration Section */}
          {isProxyLocked ? (
            <div
              className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/40 space-y-2"
              data-testid="direct-host-egress-modal-notice"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-300">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {HOST_EXPOSURE_WARNING.title}
                </span>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-200 border border-amber-500/40">
                  {HOST_EXPOSURE_WARNING.statusLabel}
                </span>
              </div>
              <p className="text-[11px] text-amber-100/90 leading-relaxed">
                {HOST_EXPOSURE_WARNING.message}
              </p>
              <div className="text-[11px] font-mono text-amber-200">
                Host Public IP (Masked): <strong>{ipPoolSummary?.hostEgress?.ip || 'masked'}</strong> · Chế độ: <strong>proxyon=&quot;false&quot;</strong>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-3.5" data-testid="network-ip-config-section">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Network className="w-4 h-4 text-[#2f8bff]" />
                  <span className="text-xs font-bold uppercase tracking-wider text-white">
                    Network / IP Configuration (IP riêng cho VM)
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[#42d6a0]/15 text-[#42d6a0] border border-[#42d6a0]/30">
                    {ipPoolSummary ? `${ipPoolSummary.stats.available}/${ipPoolSummary.stats.total} IP khả dụng` : 'Đang nạp pool'}
                  </span>
                  <a
                    href={PROXYSCRAPE_REFERENCE_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[#2f8bff]/15 text-[#2f8bff] border border-[#2f8bff]/30 hover:underline"
                  >
                    ProxyScrape Pool
                  </a>
                </div>
                <button
                  type="button"
                  disabled={syncingPool}
                  onClick={handleSyncIpPool}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0d1424] hover:bg-[#1e2a44] text-[#8a99ad] hover:text-white border border-[#1e2a44] text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${syncingPool ? 'animate-spin' : ''}`} />
                  <span>Sync ProxyScrape &amp; Pool</span>
                </button>
              </div>

              {/* Mandatory Free Proxy Warning */}
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-100/90 space-y-1">
                <div className="font-bold text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{FREE_PROXY_WARNING.title}</span>
                </div>
                <p className="leading-relaxed">{FREE_PROXY_WARNING.message}</p>
                <p className="text-[10px] text-amber-200/80">{FREE_PROXY_WARNING.publicNote}</p>
              </div>

              {/* 5 Selection Modes */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {(
                  [
                    { id: 'random', label: 'Random IP', sub: 'Mặc định', icon: Shuffle },
                    { id: 'select_available', label: 'Select Available', sub: 'Chọn từ Pool', icon: ListFilter },
                    { id: 'use_my_ip', label: 'Use My IP', sub: 'IP của bạn', icon: UserCheck },
                    { id: 'import_my_ip', label: 'Import My IP', sub: 'Proxy / Gateway', icon: UploadCloud },
                    { id: 'private_only', label: 'Private Subnet', sub: '10.200.x.2', icon: Layers },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = ipMode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      data-testid={`ip-mode-${tab.id}`}
                      onClick={() => {
                        setIpMode(tab.id);
                        setRequireDedicatedIp(tab.id !== 'private_only');
                        setError(null);
                        if (tab.id === 'use_my_ip') void checkUseMyIp();
                      }}
                      className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#2f8bff]/15 border-[#2f8bff] text-white'
                          : 'bg-[#0d1424] border-[#1e2a44] text-[#8a99ad] hover:text-white hover:border-[#2a3b60]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[#2f8bff]' : 'text-[#8a99ad]'}`} />
                        <span className="truncate">{tab.label}</span>
                      </div>
                      <div className="text-[10px] text-[#8a99ad] mt-0.5 truncate">{tab.sub}</div>
                    </button>
                  );
                })}
              </div>

              {/* Mode 1: Random IP */}
              {ipMode === 'random' && (
                <div className="space-y-2.5 text-xs bg-[#0d1424] p-3 rounded-lg border border-[#1e2a44]">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-[#8a99ad] flex items-center gap-1">
                        <Globe className="w-3 h-3" /> Quốc gia ưu tiên (Country)
                      </label>
                      <select
                        value={ipCountryCode}
                        onChange={(e) => setIpCountryCode(e.target.value)}
                        className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                      >
                        <option value="ANY">ANY — Tự động theo IP khả dụng (Default)</option>
                        {(ipPoolSummary?.countries || []).map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} — {c.name} ({c.availableCount} khả dụng / {c.totalCount} tổng)
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-[#8a99ad] flex items-center gap-1">
                        <Network className="w-3 h-3" /> Giao thức Proxy (Protocol)
                      </label>
                      <select
                        value={ipProtocolFilter}
                        onChange={(e) =>
                          setIpProtocolFilter(e.target.value as 'ANY' | 'http' | 'https' | 'socks5')
                        }
                        className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                      >
                        <option value="ANY">ANY — Tự động (HTTP / HTTPS / SOCKS5)</option>
                        <option value="http">HTTP</option>
                        <option value="https">HTTPS</option>
                        <option value="socks5">SOCKS5</option>
                      </select>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="inline-flex items-center gap-2 text-[11px] text-[#42d6a0] font-semibold">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      <span>Cách ly nghiêm ngặt: Tuyệt đối không dùng Host IP khi proxyon=&quot;true&quot;</span>
                    </div>
                    <div className="text-[10px] font-mono text-[#8a99ad]">
                      Country={ipCountryCode} · Protocol={ipProtocolFilter} · Host Egress={ipPoolSummary?.hostEgress?.ip || 'masked'}
                    </div>
                  </div>
                  {ipPoolSummary && ipPoolSummary.stats.available === 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px] flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Pool Public IP riêng hiện có <strong>0 IP khả dụng</strong>. Hệ thống sẽ báo lỗi (409) và không chuyển sang Host Egress. Hãy bấm <strong>Sync ProxyScrape &amp; Pool</strong>, <strong>Import My IP</strong> hoặc chọn <strong>Private Subnet Only</strong> (10.200.x.2).
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setIpMode('private_only');
                          setRequireDedicatedIp(false);
                        }}
                        className="px-2.5 py-1 rounded bg-[#1e2a44] hover:bg-[#2a3b60] text-white font-semibold text-[11px] cursor-pointer"
                      >
                        Dùng Private Subnet Only
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Mode: Private Subnet Only */}
              {ipMode === 'private_only' && (
                <div className="space-y-1.5 text-xs bg-[#0d1424] p-3 rounded-lg border border-[#1e2a44]">
                  <div className="font-bold text-white flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-[#2f8bff]" />
                    <span>Private Subnet Only (10.200.x.2 · Không gán Public IP riêng)</span>
                  </div>
                  <p className="text-[11px] text-[#8a99ad]">
                    Tạo máy ảo với mạng nội bộ cô lập <span className="font-mono text-[#2f8bff]">10.200.x.2</span> (<span className="font-mono text-white">dedicatedIpAssigned=false</span>, <span className="font-mono text-white">assignedPublicIp=null</span>). Không sử dụng IP Public của máy chủ Host.
                  </p>
                </div>
              )}

              {/* Mode 2: Select Available IP */}
              {ipMode === 'select_available' && (
                <div className="space-y-2.5 text-xs bg-[#0d1424] p-3 rounded-lg border border-[#1e2a44]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#c7dcf7]">
                      Chỉ hiển thị các IP đang ở trạng thái AVAILABLE (không trùng lặp):
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={ipProtocolFilter}
                        onChange={(e) =>
                          setIpProtocolFilter(e.target.value as 'ANY' | 'http' | 'https' | 'socks5')
                        }
                        className="bg-[#070b14] border border-[#1e2a44] rounded px-2 py-1 text-[11px] text-white"
                      >
                        <option value="ANY">Tất cả Protocol</option>
                        <option value="http">HTTP</option>
                        <option value="https">HTTPS</option>
                        <option value="socks5">SOCKS5</option>
                      </select>
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[#8a99ad] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoFallbackOnConflict}
                          onChange={(e) => setAutoFallbackOnConflict(e.target.checked)}
                          className="rounded border-[#1e2a44] bg-[#070b14] accent-[#2f8bff]"
                        />
                        <span>Tự chọn IP khác nếu bị chiếm đồng thời</span>
                      </label>
                    </div>
                  </div>

                  {!ipPoolSummary ||
                  ipPoolSummary.availableIps.filter(
                    (r) => ipProtocolFilter === 'ANY' || r.protocol.toLowerCase() === ipProtocolFilter
                  ).length === 0 ? (
                    <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px]">
                      Hiện không còn IP ở trạng thái AVAILABLE phù hợp bộ lọc trong pool. Hãy bấm <strong>Sync ProxyScrape &amp; Pool</strong>, dùng tab <strong>Import My IP</strong> hoặc chọn <strong>Private Subnet</strong> (10.200.x.2).
                    </div>
                  ) : (
                    <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                      {ipPoolSummary.availableIps
                        .filter(
                          (r) => ipProtocolFilter === 'ANY' || r.protocol.toLowerCase() === ipProtocolFilter
                        )
                        .map((rec) => {
                          const picked = selectedIpRecordId === rec.id;
                          return (
                        <button
                          key={rec.id}
                          type="button"
                          onClick={() => setSelectedIpRecordId(rec.id)}
                          className={`w-full p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                            picked
                              ? 'bg-[#2f8bff]/15 border-[#2f8bff] text-white'
                              : 'bg-[#070b14] border-[#1e2a44] text-[#c7dcf7] hover:border-[#2a3b60]'
                          }`}
                        >
                          <div className="space-y-0.5">
                            <div className="font-mono font-bold text-xs text-white flex items-center gap-1.5">
                              <span>{rec.ipAddress}{rec.port ? `:${rec.port}` : ''}</span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                {rec.status}
                              </span>
                            </div>
                            <div className="text-[11px] text-[#8a99ad]">
                              {rec.countryCode} ({rec.countryName}) · {rec.region} · {rec.provider}
                            </div>
                          </div>
                          <div className="text-right font-mono text-[10px] text-[#8a99ad]">
                            <div>{rec.protocol.toUpperCase()} / {rec.ipType}</div>
                            {rec.latencyMs ? <div>{rec.latencyMs} ms</div> : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Mode 3: Use My IP */}
            {ipMode === 'use_my_ip' && (
              <div className="space-y-2.5 text-xs bg-[#0d1424] p-3 rounded-lg border border-[#1e2a44]">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono text-[11px]">
                  <div className="p-2.5 rounded bg-[#070b14] border border-[#1e2a44]">
                    <div className="text-[#8a99ad]">Client Public IP (của bạn)</div>
                    <div className="text-white font-bold mt-0.5">{useMyIpCheck?.clientPublicIp || ipPoolSummary?.clientIp || '...'}</div>
                  </div>
                  <div className="p-2.5 rounded bg-[#070b14] border border-[#1e2a44]">
                    <div className="text-[#8a99ad]">Host Egress IP (Server NAT)</div>
                    <div className="text-[#42d6a0] font-bold mt-0.5">{useMyIpCheck?.hostEgressIp || ipPoolSummary?.hostEgress?.ip || '...'}</div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    placeholder="Cổng Proxy trên IP bạn (tùy chọn)"
                    value={useMyIpPort}
                    onChange={(e) => setUseMyIpPort(e.target.value)}
                    className="sm:col-span-1 bg-[#070b14] border border-[#1e2a44] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                  />
                  <select
                    value={useMyIpProtocol}
                    onChange={(e) => setUseMyIpProtocol(e.target.value as 'http' | 'socks5' | 'https')}
                    className="col-span-1 bg-[#070b14] border border-[#1e2a44] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                  >
                    <option value="http">HTTP Proxy</option>
                    <option value="socks5">SOCKS5</option>
                    <option value="https">HTTPS Proxy</option>
                  </select>
                  <button
                    type="button"
                    disabled={checkingUseMyIp}
                    onClick={() => void checkUseMyIp()}
                    className="col-span-1 px-3 py-1.5 rounded-lg bg-[#1e2a44] hover:bg-[#2a3b60] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {checkingUseMyIp ? 'Đang kiểm tra...' : 'Kiểm tra khả năng định tuyến'}
                  </button>
                </div>

                {useMyIpCheck && (
                  <div
                    className={`p-2.5 rounded-lg border text-[11px] leading-relaxed ${
                      useMyIpCheck.canRouteOutboundViaClientIp
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                        : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                    }`}
                  >
                    {useMyIpCheck.explanation}
                  </div>
                )}
              </div>
            )}

            {/* Mode 4: Import My IP */}
            {ipMode === 'import_my_ip' && (
              <div className="space-y-2.5 text-xs bg-[#0d1424] p-3 rounded-lg border border-[#1e2a44]">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-[11px] font-semibold text-[#8a99ad]">IP Address (Gateway / Proxy)</label>
                    <input
                      type="text"
                      placeholder="VD: 203.0.113.45"
                      value={importIp}
                      onChange={(e) => setImportIp(e.target.value)}
                      className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-[#8a99ad]">Protocol</label>
                    <select
                      value={importProtocol}
                      onChange={(e) => {
                        const proto = e.target.value as 'http' | 'https' | 'socks5' | 'direct-routed';
                        setImportProtocol(proto);
                        if (proto === 'socks5') setImportPort('1080');
                        else if (proto === 'https') setImportPort('443');
                        else if (proto === 'http') setImportPort('8080');
                        else setImportPort('');
                      }}
                      className="w-full bg-[#070b14] border border-[#1e2a44] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                    >
                      <option value="http">HTTP (Mặc định)</option>
                      <option value="socks5">SOCKS5</option>
                      <option value="https">HTTPS</option>
                      <option value="direct-routed">Direct Routed</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <input
                    type="number"
                    placeholder="Port (8080)"
                    value={importPort}
                    onChange={(e) => setImportPort(e.target.value)}
                    disabled={importProtocol === 'direct-routed'}
                    className="bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff] disabled:opacity-50"
                  />
                  <input
                    type="text"
                    placeholder="Provider (user-imported)"
                    value={importProvider}
                    onChange={(e) => setImportProvider(e.target.value)}
                    className="bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                  />
                  <input
                    type="text"
                    placeholder="Country (VD: US, SG — tự kiểm)"
                    value={importCountry}
                    onChange={(e) => setImportCountry(e.target.value)}
                    className="bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="Username (tùy chọn)"
                    value={importUsername}
                    onChange={(e) => setImportUsername(e.target.value)}
                    className="bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                  />
                  <input
                    type="password"
                    placeholder="Password / Token (mã hóa AES-256-GCM)"
                    value={importPassword}
                    onChange={(e) => setImportPassword(e.target.value)}
                    className="bg-[#070b14] border border-[#1e2a44] rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="inline-flex items-center gap-1 text-[10px] text-[#8a99ad]">
                    <Lock className="w-3 h-3 text-[#42d6a0]" />
                    Hệ thống sẽ kiểm tra kết nối thật, chặn trùng IP và mã hóa AES-256-GCM trước khi lưu.
                  </span>
                  <button
                    type="button"
                    disabled={importingIp || !importIp.trim()}
                    onClick={() => void handleImportAndVerifyIp()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#42d6a0]/15 hover:bg-[#42d6a0]/25 text-[#42d6a0] border border-[#42d6a0]/40 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{importingIp ? 'Đang kiểm tra kết nối...' : 'Kiểm tra & Lưu vào Pool'}</span>
                  </button>
                </div>

                {importResultMsg && (
                  <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px]">
                    {importResultMsg}
                  </div>
                )}
              </div>
            )}
            </div>
          )}
          </div>

          {/* Action Buttons */}
          <div className="px-6 py-4 border-t border-[#1e2a44] bg-[#0a101d] flex items-center justify-end gap-3 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 rounded-lg border border-[#1e2a44] text-[#8a99ad] hover:text-white text-xs font-medium transition-colors"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={isSubmitting || isMediaBlocked || (ipQuota !== null && !ipQuota.allowed)}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white text-xs font-semibold shadow-lg shadow-[#2f8bff]/20 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Đang khởi tạo VM...
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  Tạo máy ảo ngay
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
