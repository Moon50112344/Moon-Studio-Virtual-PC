import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Network,
  Globe,
  Shuffle,
  ListFilter,
  UserCheck,
  UploadCloud,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  CheckCircle2,
  Lock,
  Trash2,
  Pencil,
  RotateCcw,
  Layers,
  AlertTriangle,
} from 'lucide-react';
import {
  FREE_PROXY_WARNING,
  PROXYSCRAPE_REFERENCE_URL,
  ProxyOnValue,
} from '../utils/networkWarnings';

export type IpSelectionMode = 'random' | 'select_available' | 'use_my_ip' | 'import_my_ip' | 'private_only';

export interface PreCreateNetworkIpConfig {
  mode: IpSelectionMode;
  countryCode: string;
  protocol?: 'ANY' | 'http' | 'https' | 'socks5';
  ipRecordId?: string;
  requireDedicatedIp: boolean;
  autoFallbackOnConflict: boolean;
  useMyIpGatewayPort?: number;
  useMyIpProtocol?: 'http' | 'https' | 'socks5';
  importConfig?: {
    ipAddress: string;
    port?: number;
    protocol: 'http' | 'https' | 'socks5' | 'direct-routed';
    provider?: string;
    countryCode?: string;
    username?: string;
    password?: string;
  };
}

export interface AvailableIpPoolRecord {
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

export interface IpPoolSummaryDto {
  proxyon?: ProxyOnValue;
  ipModeLabel?: string;
  proxyScrapeUrl?: string;
  clientIp: string;
  availableIps: AvailableIpPoolRecord[];
  countries: Array<{ code: string; name: string; availableCount: number; totalCount: number }>;
  providers: string[];
  protocols?: string[];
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
  defaults?: {
    mode: string;
    countryCode: string;
    provider: string;
    protocol: string;
    port: number;
    strictCountry: boolean;
    requireDedicatedIp: boolean;
  };
}

export interface VmNetworkAssignmentDto {
  ipRecordId: string | null;
  selectionMode: string;
  dedicatedIpAssigned: boolean;
  assignedIp: string;
  assignedPublicIp: string | null;
  assignedPort: number | null;
  protocol: string;
  countryCode: string;
  countryName: string;
  region: string;
  provider: string;
  ipType: string;
  routingCapability: string;
  status: string;
  privateIp: string;
  privateSubnetCidr: string;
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

interface IpConfigurationModalProps {
  isOpen: boolean;
  onClose: () => void;
  proxyon?: ProxyOnValue;
  vmId?: string | null;
  vmName?: string | null;
  currentAssignment?: VmNetworkAssignmentDto | null;
  hasNetworkBackup?: boolean;
  preCreateConfig: PreCreateNetworkIpConfig;
  onApplyPreCreateConfig: (cfg: PreCreateNetworkIpConfig) => void;
  onVmNetworkUpdated: () => Promise<void> | void;
}

export function IpConfigurationModal({
  isOpen,
  onClose,
  proxyon = 'true',
  vmId,
  vmName,
  currentAssignment,
  hasNetworkBackup,
  preCreateConfig,
  onApplyPreCreateConfig,
  onVmNetworkUpdated,
}: IpConfigurationModalProps) {
  const isActiveVmMode = Boolean(vmId);

  // Active section tab when managing an existing VM vs pre-creation config
  const [vmManageTab, setVmManageTab] = useState<'change' | 'edit' | 'detach'>('change');

  // Pool state
  const [poolSummary, setPoolSummary] = useState<IpPoolSummaryDto | null>(null);
  const [loadingPool, setLoadingPool] = useState<boolean>(false);
  const [syncingPool, setSyncingPool] = useState<boolean>(false);
  const [deletingRecordId, setDeletingRecordId] = useState<string | null>(null);

  // Selection mode & parameters
  const [mode, setMode] = useState<IpSelectionMode>(preCreateConfig.mode || 'random');
  const [countryCode, setCountryCode] = useState<string>(preCreateConfig.countryCode || 'ANY');
  const [protocolFilter, setProtocolFilter] = useState<'ANY' | 'http' | 'https' | 'socks5'>(
    preCreateConfig.protocol || 'ANY'
  );
  const [selectedRecordId, setSelectedRecordId] = useState<string>(preCreateConfig.ipRecordId || '');
  const [autoFallbackOnConflict, setAutoFallbackOnConflict] = useState<boolean>(
    preCreateConfig.autoFallbackOnConflict ?? true
  );

  // Use My IP state
  const [useMyIpPort, setUseMyIpPort] = useState<string>(
    preCreateConfig.useMyIpGatewayPort ? String(preCreateConfig.useMyIpGatewayPort) : ''
  );
  const [useMyIpProtocol, setUseMyIpProtocol] = useState<'http' | 'https' | 'socks5'>(
    preCreateConfig.useMyIpProtocol || 'http'
  );
  const [useMyIpCheck, setUseMyIpCheck] = useState<{
    clientPublicIp: string;
    hostEgressIp: string | null;
    canRouteOutboundViaClientIp: boolean;
    explanation: string;
  } | null>(null);
  const [checkingUseMyIp, setCheckingUseMyIp] = useState<boolean>(false);

  // Import IP state
  const [importIp, setImportIp] = useState<string>(preCreateConfig.importConfig?.ipAddress || '');
  const [importPort, setImportPort] = useState<string>(
    preCreateConfig.importConfig?.port ? String(preCreateConfig.importConfig.port) : '8080'
  );
  const [importProtocol, setImportProtocol] = useState<'http' | 'https' | 'socks5' | 'direct-routed'>(
    preCreateConfig.importConfig?.protocol || 'http'
  );
  const [importProvider, setImportProvider] = useState<string>(
    preCreateConfig.importConfig?.provider || 'user-imported'
  );
  const [importCountry, setImportCountry] = useState<string>(preCreateConfig.importConfig?.countryCode || '');
  const [importUsername, setImportUsername] = useState<string>(preCreateConfig.importConfig?.username || '');
  const [importPassword, setImportPassword] = useState<string>('');
  const [importingIp, setImportingIp] = useState<boolean>(false);

  // Edit active VM IP state
  const [editIpAddress, setEditIpAddress] = useState<string>('');
  const [editPort, setEditPort] = useState<string>('8080');
  const [editProtocol, setEditProtocol] = useState<'http' | 'https' | 'socks5' | 'direct-routed'>('http');
  const [editCountry, setEditCountry] = useState<string>('');
  const [editRegion, setEditRegion] = useState<string>('');
  const [editProvider, setEditProvider] = useState<string>('');
  const [editUsername, setEditUsername] = useState<string>('');
  const [editPassword, setEditPassword] = useState<string>('');
  const [keepExistingCredentials, setKeepExistingCredentials] = useState<boolean>(true);

  // Detach confirmation state
  const [detachConfirmArmed, setDetachConfirmArmed] = useState<boolean>(false);

  // Feedback & busy flags
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const fetchPool = useCallback(async () => {
    setLoadingPool(true);
    try {
      const res = await fetch('/api/v1/network/ip-pool');
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) {
        setPoolSummary(json);
        if (Array.isArray(json.availableIps) && json.availableIps.length > 0) {
          setSelectedRecordId((prev) =>
            prev && json.availableIps.some((r: AvailableIpPoolRecord) => r.id === prev)
              ? prev
              : json.availableIps[0].id
          );
        } else {
          setSelectedRecordId('');
        }
      }
    } catch {
      // ignore
    } finally {
      setLoadingPool(false);
    }
  }, []);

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

  useEffect(() => {
    if (!isOpen || proxyon === 'false') return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setDetachConfirmArmed(false);

    if (!isActiveVmMode) {
      setMode(preCreateConfig.mode || 'random');
      setCountryCode(preCreateConfig.countryCode || 'ANY');
      setProtocolFilter(preCreateConfig.protocol || 'ANY');
      setSelectedRecordId(preCreateConfig.ipRecordId || '');
      setAutoFallbackOnConflict(preCreateConfig.autoFallbackOnConflict ?? true);
    } else {
      setVmManageTab('change');
      setMode('random');
      setCountryCode('ANY');
      setProtocolFilter('ANY');
      if (currentAssignment) {
        setEditIpAddress(currentAssignment.assignedPublicIp || '');
        setEditPort(currentAssignment.assignedPort ? String(currentAssignment.assignedPort) : '8080');
        const proto = currentAssignment.protocol;
        setEditProtocol(
          proto === 'https' || proto === 'socks5' || proto === 'direct-routed' ? proto : 'http'
        );
        setEditCountry(
          currentAssignment.countryCode && currentAssignment.countryCode !== 'PRIVATE'
            ? currentAssignment.countryCode
            : ''
        );
        setEditRegion(currentAssignment.region || '');
        setEditProvider(currentAssignment.provider || '');
        setEditUsername('');
        setEditPassword('');
        setKeepExistingCredentials(true);
      }
    }

    void fetchPool();
    void checkUseMyIp();
  }, [isOpen, proxyon, isActiveVmMode, currentAssignment, preCreateConfig, fetchPool]);

  if (!isOpen || proxyon === 'false' || poolSummary?.proxyon === 'false') return null;

  const handleSyncPool = async () => {
    setSyncingPool(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/v1/network/providers/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          includeProxyScrape: true,
          protocol: protocolFilter !== 'ANY' ? protocolFilter : undefined,
          countryCode: countryCode !== 'ANY' ? countryCode : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Không thể đồng bộ IP Pool.');
      }
      await fetchPool();
      setSuccessMsg(`Đã đồng bộ Pool: ${json.stats?.available ?? 0}/${json.stats?.total ?? 0} IP khả dụng.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingPool(false);
    }
  };

  const handleImportIp = async () => {
    setImportingIp(true);
    setErrorMsg(null);
    setSuccessMsg(null);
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
        throw new Error(json.error || 'Không thể xác thực & nhập IP.');
      }
      setImportPassword('');
      await fetchPool();
      setSelectedRecordId(json.record.id);
      setMode('select_available');
      setSuccessMsg(
        `Đã xác thực & lưu IP ${json.record.ipAddress}${json.record.port ? `:${json.record.port}` : ''} (${json.record.countryCode} · Outbound=${json.probe?.outboundIp || json.record.ipAddress}). Bạn có thể chọn gán ngay.`
      );
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingIp(false);
    }
  };

  const handleDeletePoolRecord = async (recordId: string, label: string) => {
    setDeletingRecordId(recordId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/v1/network/ip-pool/${encodeURIComponent(recordId)}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Không thể xóa IP khỏi Pool.');
      }
      await fetchPool();
      setSuccessMsg(`Đã xóa IP ${label} khỏi danh sách Pool.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingRecordId(null);
    }
  };

  const buildRequestPayload = (): PreCreateNetworkIpConfig => {
    const cfg: PreCreateNetworkIpConfig = {
      mode,
      countryCode: countryCode || 'ANY',
      protocol: protocolFilter,
      requireDedicatedIp: mode !== 'private_only',
      autoFallbackOnConflict: mode === 'select_available' ? autoFallbackOnConflict : true,
    };
    if (mode === 'select_available' && selectedRecordId) {
      cfg.ipRecordId = selectedRecordId;
    } else if (mode === 'use_my_ip') {
      if (useMyIpPort.trim()) {
        cfg.useMyIpGatewayPort = Number(useMyIpPort.trim());
        cfg.useMyIpProtocol = useMyIpProtocol;
      }
    } else if (mode === 'import_my_ip') {
      cfg.importConfig = {
        ipAddress: importIp.trim(),
        port: importPort.trim() ? Number(importPort.trim()) : undefined,
        protocol: importProtocol,
        provider: importProvider.trim() || 'user-imported',
        countryCode: importCountry.trim() || undefined,
        username: importUsername.trim() || undefined,
        password: importPassword || undefined,
      };
    }
    return cfg;
  };

  const handleApplyPreCreate = () => {
    setErrorMsg(null);
    if (mode === 'select_available' && !selectedRecordId) {
      setErrorMsg('Vui lòng chọn một IP đang ở trạng thái AVAILABLE hoặc Import IP mới.');
      return;
    }
    if (mode === 'import_my_ip' && !importIp.trim()) {
      setErrorMsg('Vui lòng nhập địa chỉ IP Gateway / Proxy trước khi áp dụng.');
      return;
    }
    const cfg = buildRequestPayload();
    onApplyPreCreateConfig(cfg);
    setSuccessMsg(`Đã lưu cấu hình IP mặc định (${cfg.mode}) để khởi tạo VM.`);
    setTimeout(() => {
      onClose();
    }, 250);
  };

  const handleChangeVmIp = async () => {
    if (!vmId) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const payload = buildRequestPayload();
      const res = await fetch(`/api/v1/vms/${encodeURIComponent(vmId)}/network/change`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Không thể đổi IP cho máy ảo.');
      }
      await Promise.all([fetchPool(), onVmNetworkUpdated()]);
      setSuccessMsg(json.message || 'Đã đổi IP thành công (toàn bộ dữ liệu VM được giữ nguyên).');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditVmIp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vmId) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/v1/vms/${encodeURIComponent(vmId)}/network`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ipAddress: editIpAddress.trim() || undefined,
          port: editPort.trim() ? Number(editPort.trim()) : editProtocol === 'direct-routed' ? null : 8080,
          protocol: editProtocol,
          countryCode: editCountry.trim() || undefined,
          region: editRegion.trim() || undefined,
          provider: editProvider.trim() || undefined,
          username: editUsername.trim() || undefined,
          password: editPassword || undefined,
          keepExistingCredentials,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Không thể cập nhật IP (hệ thống giữ nguyên cấu hình trước đó).');
      }
      setEditPassword('');
      await Promise.all([fetchPool(), onVmNetworkUpdated()]);
      setSuccessMsg(json.message || 'Đã cập nhật cấu hình IP thành công.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDetachVmIp = async () => {
    if (!vmId) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/v1/vms/${encodeURIComponent(vmId)}/network`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Không thể gỡ IP khỏi máy ảo.');
      }
      setDetachConfirmArmed(false);
      await Promise.all([fetchPool(), onVmNetworkUpdated()]);
      setSuccessMsg(json.message || 'Đã gỡ IP khỏi VM. Máy ảo và toàn bộ tệp dữ liệu vẫn được giữ nguyên.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRollbackVmIp = async () => {
    if (!vmId) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(`/api/v1/vms/${encodeURIComponent(vmId)}/network/rollback`, {
        method: 'POST',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Không thể khôi phục IP trước đó.');
      }
      await Promise.all([fetchPool(), onVmNetworkUpdated()]);
      setSuccessMsg(json.message || 'Đã khôi phục cấu hình IP trước đó.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const modeCards: Array<{
    id: IpSelectionMode;
    label: string;
    sub: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'random', label: 'Random IP', sub: 'Mặc định · Pool riêng', icon: Shuffle },
    { id: 'select_available', label: 'Select Available', sub: 'Chọn từ Pool', icon: ListFilter },
    { id: 'use_my_ip', label: 'Use My IP', sub: 'Kiểm tra IP bạn', icon: UserCheck },
    { id: 'import_my_ip', label: 'Import My IP', sub: 'Proxy / Gateway', icon: UploadCloud },
    { id: 'private_only', label: 'Private Subnet', sub: '10.200.x.2 (Cô lập)', icon: Layers },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-sm"
      data-testid="ip-configuration-modal"
      role="dialog"
      aria-modal="true"
      aria-label="IP Configuration"
    >
      <div className="bg-[#0d1424] border border-[#1e2a44] rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#1e2a44] bg-[#0a101d] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-lg bg-[#2f8bff]/15 border border-[#2f8bff]/35 text-[#2f8bff] shrink-0">
              <Network className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-bold text-white tracking-tight">
                  IP Configuration
                </h2>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-[#42d6a0]/15 text-[#42d6a0] border border-[#42d6a0]/35">
                  {poolSummary
                    ? `${poolSummary.stats.available}/${poolSummary.stats.total} IP khả dụng`
                    : loadingPool
                    ? 'Đang tải pool...'
                    : 'Pool'}
                </span>
              </div>
              <p className="text-xs text-[#8a99ad] truncate">
                {isActiveVmMode
                  ? `Quản lý IP riêng cho ${vmName || vmId} — Cam kết giữ nguyên ổ đĩa & dữ liệu VM`
                  : 'Cấu hình IP riêng cho máy ảo trước khi khởi tạo (không dùng chung Host IP)'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng IP Configuration"
            className="p-1.5 rounded-lg text-[#8a99ad] hover:text-white hover:bg-[#1e2a44] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Active VM Current Network Summary + Action Tabs */}
          {isActiveVmMode && currentAssignment && (
            <div className="p-3.5 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#42d6a0]" />
                  <span className="font-bold text-white uppercase tracking-wider text-[11px]">
                    Trạng thái IP hiện tại của VM
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                      currentAssignment.dedicatedIpAssigned
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                    }`}
                  >
                    {currentAssignment.dedicatedIpAssigned ? currentAssignment.status : 'PRIVATE SUBNET ONLY'}
                  </span>
                </div>
                {hasNetworkBackup && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleRollbackVmIp()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0d1424] hover:bg-[#1e2a44] text-amber-300 border border-amber-500/35 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Khôi phục IP trước đó</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums text-[11px]">
                <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                  <div className="text-[#8a99ad] text-[10px]">DEDICATED IP</div>
                  <div className="text-white font-bold mt-0.5 truncate">
                    {currentAssignment.assignedPublicIp
                      ? `${currentAssignment.assignedPublicIp}${currentAssignment.assignedPort ? `:${currentAssignment.assignedPort}` : ''}`
                      : 'Chưa gán (Private)'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                  <div className="text-[#8a99ad] text-[10px]">VM SUBNET IP</div>
                  <div className="text-[#2f8bff] font-bold mt-0.5">{currentAssignment.privateIp}</div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                  <div className="text-[#8a99ad] text-[10px]">OUTBOUND VERIFIED</div>
                  <div className="text-[#42d6a0] font-bold mt-0.5 truncate">
                    {currentAssignment.outboundVerifiedIp ||
                      (currentAssignment.dedicatedIpAssigned ? 'Pending' : 'Private Isolated')}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                  <div className="text-[#8a99ad] text-[10px]">HOST EGRESS (MASKED)</div>
                  <div className="text-[#8a99ad] font-bold mt-0.5">
                    {currentAssignment.hostEgressMasked ||
                      currentAssignment.hostEgressIp ||
                      poolSummary?.hostEgress?.ip ||
                      '--'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 text-[11px] text-[#8a99ad]">
                <Lock className="w-3.5 h-3.5 text-[#42d6a0] shrink-0" />
                <span>
                  Đổi, chỉnh sửa hoặc gỡ IP hoàn toàn <strong>không xóa VM</strong> — giữ nguyên ổ đĩa QCOW2, thư mục cá nhân và ứng dụng Wine/Linux.
                </span>
              </div>

              {/* VM IP Action Sub-tabs */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                <button
                  type="button"
                  data-testid="vm-ip-tab-change"
                  onClick={() => {
                    setVmManageTab('change');
                    setErrorMsg(null);
                  }}
                  className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    vmManageTab === 'change'
                      ? 'bg-[#2f8bff]/20 border-[#2f8bff] text-white'
                      : 'bg-[#0d1424] border-[#1e2a44] text-[#8a99ad] hover:text-white'
                  }`}
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  <span>Change IP</span>
                </button>
                <button
                  type="button"
                  data-testid="vm-ip-tab-edit"
                  onClick={() => {
                    setVmManageTab('edit');
                    setErrorMsg(null);
                  }}
                  className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    vmManageTab === 'edit'
                      ? 'bg-[#2f8bff]/20 border-[#2f8bff] text-white'
                      : 'bg-[#0d1424] border-[#1e2a44] text-[#8a99ad] hover:text-white'
                  }`}
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit IP</span>
                </button>
                <button
                  type="button"
                  data-testid="vm-ip-tab-detach"
                  onClick={() => {
                    setVmManageTab('detach');
                    setErrorMsg(null);
                  }}
                  className={`px-3 py-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    vmManageTab === 'detach'
                      ? 'bg-red-500/15 border-red-500/50 text-red-300'
                      : 'bg-[#0d1424] border-[#1e2a44] text-[#8a99ad] hover:text-white'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete / Detach</span>
                </button>
              </div>
            </div>
          )}

          {/* Host IP Isolation & Defaults Strip */}
          <div className="p-3 rounded-xl bg-[#070b14] border border-[#1e2a44] flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5 text-[11px]">
              <div className="text-white font-semibold flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#42d6a0]" />
                <span>Cách ly IP Host tuyệt đối (Zero Host IP Reuse)</span>
              </div>
              <div className="text-[#8a99ad] font-mono">
                Defaults: Mode={mode} · Country={countryCode || 'ANY'} · Protocol={protocolFilter} · Host Egress={poolSummary?.hostEgress?.ip || '--'}
              </div>
              <div className="text-[10px] text-[#8a99ad]">
                Nguồn proxy mặc định:{' '}
                <a
                  href={PROXYSCRAPE_REFERENCE_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[#2f8bff] hover:underline font-medium"
                >
                  ProxyScrape Free Proxy List
                </a>{' '}
                (chỉ giữ proxy đã kiểm tra hoạt động)
              </div>
            </div>
            <button
              type="button"
              disabled={syncingPool}
              onClick={() => void handleSyncPool()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0d1424] hover:bg-[#1e2a44] text-[#8a99ad] hover:text-white border border-[#1e2a44] text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingPool ? 'animate-spin' : ''}`} />
              <span>{syncingPool ? 'Đang đồng bộ ProxyScrape...' : 'Sync ProxyScrape & Pool'}</span>
            </button>
          </div>

          {/* Mandatory Free Proxy Warning */}
          <div
            data-testid="free-proxy-warning-modal"
            className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/35 flex items-start gap-2.5 text-[11px] text-amber-100/90 leading-relaxed"
          >
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-amber-300 uppercase tracking-wide">{FREE_PROXY_WARNING.title}</div>
              <p className="mt-0.5">{FREE_PROXY_WARNING.message}</p>
              <p className="mt-1 text-amber-200/80">{FREE_PROXY_WARNING.publicNote}</p>
            </div>
          </div>

          {/* Alerts */}
          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-500/15 border border-red-500/40 text-red-200 flex items-start gap-2 text-xs">
              <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
          {successMsg && (
            <div className="p-3 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 flex items-start gap-2 text-xs">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* MODE SELECTOR (Pre-Create OR Active VM Change IP) */}
          {(!isActiveVmMode || vmManageTab === 'change') && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {modeCards.map((tab) => {
                  const Icon = tab.icon;
                  const active = mode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      data-testid={`ipcfg-mode-${tab.id}`}
                      onClick={() => {
                        setMode(tab.id);
                        setErrorMsg(null);
                        if (tab.id === 'use_my_ip') void checkUseMyIp();
                      }}
                      className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#2f8bff]/15 border-[#2f8bff] text-white'
                          : 'bg-[#070b14] border-[#1e2a44] text-[#8a99ad] hover:text-white hover:border-[#2a3b60]'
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

              {/* Random IP */}
              {mode === 'random' && (
                <div className="p-3.5 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-[#8a99ad] flex items-center gap-1">
                        <Globe className="w-3.5 h-3.5" /> Quốc gia ưu tiên (Country Filter)
                      </label>
                      <select
                        value={countryCode}
                        onChange={(e) => setCountryCode(e.target.value)}
                        className="w-full bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                      >
                        <option value="ANY">ANY — Tự động trong Pool IP riêng (Mặc định)</option>
                        {(poolSummary?.countries || []).map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} — {c.name} ({c.availableCount} khả dụng / {c.totalCount} tổng)
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-[#8a99ad] flex items-center gap-1">
                        <Network className="w-3.5 h-3.5" /> Giao thức (Protocol Filter)
                      </label>
                      <select
                        value={protocolFilter}
                        onChange={(e) => setProtocolFilter(e.target.value as 'ANY' | 'http' | 'https' | 'socks5')}
                        className="w-full bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                      >
                        <option value="ANY">ANY — Tất cả protocol hợp lệ</option>
                        <option value="http">HTTP Proxy</option>
                        <option value="https">HTTPS Proxy</option>
                        <option value="socks5">SOCKS5 Proxy</option>
                      </select>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#0d1424] border border-[#1e2a44] flex flex-col justify-center">
                    <div className="text-[11px] font-semibold text-white">Chính sách Random nghiêm ngặt</div>
                    <div className="text-[10px] text-[#8a99ad] mt-0.5">
                      Chỉ chọn IP riêng đã kiểm tra ở trạng thái <span className="font-mono text-[#42d6a0]">AVAILABLE</span>. Tuyệt đối không tự chuyển sang Host Egress nếu không có proxy hợp lệ.
                    </div>
                  </div>
                  {poolSummary && poolSummary.stats.available === 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-amber-200 text-[11px] flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>
                        Pool Public IP riêng hiện có <strong>0 IP khả dụng</strong>. Hệ thống sẽ báo lỗi và chặn dùng Host Egress. Hãy bấm <strong>Sync ProxyScrape &amp; Pool</strong>, chuyển sang tab <strong>Import My IP</strong> để thêm Proxy/Gateway riêng, hoặc chọn <strong>Private Subnet</strong> (10.200.x.2).
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Select Available */}
              {mode === 'select_available' && (() => {
                const filteredAvailable = (poolSummary?.availableIps || []).filter((rec) => {
                  const matchCountry = !countryCode || countryCode === 'ANY' || rec.countryCode.toUpperCase() === countryCode.toUpperCase();
                  const matchProto = !protocolFilter || protocolFilter === 'ANY' || rec.protocol.toLowerCase() === protocolFilter.toLowerCase();
                  return matchCountry && matchProto;
                });
                return (
                <div className="p-3.5 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      aria-label="Lọc quốc gia Available IP"
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-2.5 py-1.5 text-[11px] text-white focus:outline-none focus:border-[#2f8bff]"
                    >
                      <option value="ANY">Tất cả quốc gia (ANY)</option>
                      {(poolSummary?.countries || []).map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} — {c.name} ({c.availableCount})
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Lọc giao thức Available IP"
                      value={protocolFilter}
                      onChange={(e) => setProtocolFilter(e.target.value as 'ANY' | 'http' | 'https' | 'socks5')}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-2.5 py-1.5 text-[11px] text-white focus:outline-none focus:border-[#2f8bff]"
                    >
                      <option value="ANY">Tất cả Protocol (ANY)</option>
                      <option value="http">HTTP</option>
                      <option value="https">HTTPS</option>
                      <option value="socks5">SOCKS5</option>
                    </select>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-white">
                      Danh sách IP đang AVAILABLE ({filteredAvailable.length}):
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[#8a99ad] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoFallbackOnConflict}
                        onChange={(e) => setAutoFallbackOnConflict(e.target.checked)}
                        className="rounded border-[#1e2a44] bg-[#0d1424] accent-[#2f8bff]"
                      />
                      <span>Tự chọn IP khác nếu bị tranh chấp đồng thời</span>
                    </label>
                  </div>

                  {loadingPool && !poolSummary ? (
                    <div className="py-6 text-center text-[#8a99ad] flex items-center justify-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-[#2f8bff]" />
                      <span>Đang tải danh sách IP khả dụng...</span>
                    </div>
                  ) : filteredAvailable.length === 0 ? (
                    <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 text-amber-200 text-[11px]">
                      Chưa có IP hợp lệ nào khớp bộ lọc đang ở trạng thái AVAILABLE. Hãy bấm <strong>Sync ProxyScrape &amp; Pool</strong>, dùng tab <strong>Import My IP</strong> hoặc chọn <strong>Private Subnet</strong>.
                    </div>
                  ) : (
                    <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                      {filteredAvailable.map((rec) => {
                        const selected = selectedRecordId === rec.id;
                        return (
                          <div
                            key={rec.id}
                            className={`p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 transition-colors ${
                              selected
                                ? 'bg-[#2f8bff]/15 border-[#2f8bff] text-white'
                                : 'bg-[#0d1424] border-[#1e2a44] text-[#c7dcf7]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedRecordId(rec.id)}
                              className="flex-1 text-left cursor-pointer min-w-0"
                            >
                              <div className="font-mono tabular-nums font-bold text-xs text-white flex items-center gap-1.5">
                                <span>
                                  {rec.ipAddress}
                                  {rec.port ? `:${rec.port}` : ''}
                                </span>
                                <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                  {rec.status}
                                </span>
                              </div>
                              <div className="text-[11px] text-[#8a99ad] truncate">
                                {rec.countryCode} ({rec.countryName}) · {rec.region} · {rec.provider} · {rec.protocol.toUpperCase()}
                                {rec.latencyMs ? ` · ${rec.latencyMs}ms` : ''}
                              </div>
                            </button>
                            <button
                              type="button"
                              disabled={deletingRecordId === rec.id}
                              onClick={() => void handleDeletePoolRecord(rec.id, rec.ipAddress)}
                              title="Xóa IP này khỏi Pool"
                              className="p-1.5 rounded-lg bg-[#070b14] hover:bg-red-500/15 text-[#8a99ad] hover:text-red-400 border border-[#1e2a44] hover:border-red-500/35 transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                );
              })()}

              {/* Use My IP */}
              {mode === 'use_my_ip' && (
                <div className="p-3.5 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono tabular-nums text-[11px]">
                    <div className="p-2.5 rounded-lg bg-[#0d1424] border border-[#1e2a44]">
                      <div className="text-[#8a99ad] text-[10px]">CLIENT PUBLIC IP (CỦA BẠN)</div>
                      <div className="text-white font-bold mt-0.5">
                        {useMyIpCheck?.clientPublicIp || poolSummary?.clientIp || '...'}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#0d1424] border border-[#1e2a44]">
                      <div className="text-[#8a99ad] text-[10px]">HOST EGRESS (MASKED BẢO VỆ)</div>
                      <div className="text-[#42d6a0] font-bold mt-0.5">
                        {useMyIpCheck?.hostEgressIp || poolSummary?.hostEgress?.ip || '...'}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      placeholder="Cổng Proxy trên IP bạn (VD: 8080)"
                      value={useMyIpPort}
                      onChange={(e) => setUseMyIpPort(e.target.value)}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-2.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                    <select
                      value={useMyIpProtocol}
                      onChange={(e) => setUseMyIpProtocol(e.target.value as 'http' | 'https' | 'socks5')}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                    >
                      <option value="http">HTTP Proxy</option>
                      <option value="socks5">SOCKS5</option>
                      <option value="https">HTTPS Proxy</option>
                    </select>
                    <button
                      type="button"
                      disabled={checkingUseMyIp}
                      onClick={() => void checkUseMyIp()}
                      className="px-3 py-2 rounded-lg bg-[#1e2a44] hover:bg-[#2a3b60] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {checkingUseMyIp ? 'Đang kiểm tra...' : 'Kiểm tra định tuyến'}
                    </button>
                  </div>
                  {useMyIpCheck && (
                    <div
                      className={`p-2.5 rounded-lg border text-[11px] leading-relaxed ${
                        useMyIpCheck.canRouteOutboundViaClientIp
                          ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                          : 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                      }`}
                    >
                      {useMyIpCheck.explanation}
                    </div>
                  )}
                </div>
              )}

              {/* Import My IP */}
              {mode === 'import_my_ip' && (
                <div className="p-3.5 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="sm:col-span-2 space-y-1">
                      <label className="text-[11px] font-semibold text-[#8a99ad]">IP Address (Gateway / Proxy)</label>
                      <input
                        type="text"
                        placeholder="VD: 203.0.113.45"
                        value={importIp}
                        onChange={(e) => setImportIp(e.target.value)}
                        className="w-full bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-[#8a99ad]">Protocol</label>
                      <select
                        value={importProtocol}
                        onChange={(e) => {
                          const p = e.target.value as 'http' | 'https' | 'socks5' | 'direct-routed';
                          setImportProtocol(p);
                          if (p === 'socks5') setImportPort('1080');
                          else if (p === 'https') setImportPort('443');
                          else if (p === 'http') setImportPort('8080');
                          else setImportPort('');
                        }}
                        className="w-full bg-[#0d1424] border border-[#1e2a44] rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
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
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff] disabled:opacity-50"
                    />
                    <input
                      type="text"
                      placeholder="Provider (user-imported)"
                      value={importProvider}
                      onChange={(e) => setImportProvider(e.target.value)}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                    <input
                      type="text"
                      placeholder="Country (VD: US, SG)"
                      value={importCountry}
                      onChange={(e) => setImportCountry(e.target.value)}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      placeholder="Username (tùy chọn)"
                      value={importUsername}
                      onChange={(e) => setImportUsername(e.target.value)}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                    <input
                      type="password"
                      placeholder="Password / Token (mã hóa AES-256-GCM)"
                      value={importPassword}
                      onChange={(e) => setImportPassword(e.target.value)}
                      className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="inline-flex items-center gap-1 text-[10px] text-[#8a99ad]">
                      <Lock className="w-3 h-3 text-[#42d6a0]" />
                      Chặn trùng Host IP / SSRF, kiểm tra live &amp; mã hóa AES-256-GCM.
                    </span>
                    <button
                      type="button"
                      disabled={importingIp || !importIp.trim()}
                      onClick={() => void handleImportIp()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#42d6a0]/15 hover:bg-[#42d6a0]/25 text-[#42d6a0] border border-[#42d6a0]/40 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{importingIp ? 'Đang kiểm tra kết nối...' : 'Kiểm tra & Lưu vào Pool'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Private Subnet Only */}
              {mode === 'private_only' && (
                <div className="p-3.5 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-1.5">
                  <div className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-[#2f8bff]" />
                    <span>Private Subnet Only (10.200.x.2 — Không gán Public IP riêng)</span>
                  </div>
                  <p className="text-[11px] text-[#8a99ad] leading-relaxed">
                    Máy ảo chỉ dùng dải mạng nội bộ cô lập <span className="font-mono text-[#2f8bff]">10.200.x.2</span> với <span className="font-mono text-white">dedicatedIpAssigned = false</span> và <span className="font-mono text-white">assignedPublicIp = null</span>. Hệ thống sẽ không gán Public IP của Host cho VM này.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Active VM: Edit IP Form */}
          {isActiveVmMode && vmManageTab === 'edit' && (
            <form onSubmit={handleEditVmIp} className="p-4 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">Chỉnh sửa thông số IP đang gán (có Auto-Rollback nếu lỗi)</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="sm:col-span-2 space-y-1">
                  <label className="text-[11px] font-semibold text-[#8a99ad]">IP Address</label>
                  <input
                    type="text"
                    required
                    placeholder="VD: 203.0.113.45"
                    value={editIpAddress}
                    onChange={(e) => setEditIpAddress(e.target.value)}
                    className="w-full bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-[#8a99ad]">Protocol</label>
                  <select
                    value={editProtocol}
                    onChange={(e) => setEditProtocol(e.target.value as 'http' | 'https' | 'socks5' | 'direct-routed')}
                    className="w-full bg-[#0d1424] border border-[#1e2a44] rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                  >
                    <option value="http">HTTP</option>
                    <option value="socks5">SOCKS5</option>
                    <option value="https">HTTPS</option>
                    <option value="direct-routed">Direct Routed</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <input
                  type="number"
                  placeholder="Port (8080)"
                  value={editPort}
                  onChange={(e) => setEditPort(e.target.value)}
                  disabled={editProtocol === 'direct-routed'}
                  className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff] disabled:opacity-50"
                />
                <input
                  type="text"
                  placeholder="Country (US, SG)"
                  value={editCountry}
                  onChange={(e) => setEditCountry(e.target.value)}
                  className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                />
                <input
                  type="text"
                  placeholder="Region"
                  value={editRegion}
                  onChange={(e) => setEditRegion(e.target.value)}
                  className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                />
                <input
                  type="text"
                  placeholder="Provider"
                  value={editProvider}
                  onChange={(e) => setEditProvider(e.target.value)}
                  className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="Username mới (để trống nếu giữ nguyên)"
                  value={editUsername}
                  onChange={(e) => setEditUsername(e.target.value)}
                  className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                />
                <input
                  type="password"
                  placeholder="Password mới (mã hóa AES-256-GCM)"
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  className="bg-[#0d1424] border border-[#1e2a44] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2f8bff]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-[#8a99ad] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keepExistingCredentials}
                    onChange={(e) => setKeepExistingCredentials(e.target.checked)}
                    className="rounded border-[#1e2a44] bg-[#0d1424] accent-[#2f8bff]"
                  />
                  <span>Giữ nguyên thông tin đăng nhập cũ nếu bỏ trống</span>
                </label>
                <button
                  type="submit"
                  disabled={submitting || !editIpAddress.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{submitting ? 'Đang kiểm tra & lưu...' : 'Xác thực & Cập nhật IP'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Active VM: Delete / Detach IP */}
          {isActiveVmMode && vmManageTab === 'detach' && (
            <div className="p-4 rounded-xl bg-[#070b14] border border-red-500/30 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <h4 className="font-bold text-white">Gỡ / Giải phóng Dedicated IP khỏi máy ảo</h4>
                  <p className="text-[#8a99ad] leading-relaxed">
                    Thao tác này giải phóng IP riêng hiện tại về trạng thái <span className="font-mono text-[#42d6a0]">AVAILABLE</span> và chuyển VM sang mạng nội bộ cô lập <span className="font-mono text-[#2f8bff]">Private Subnet Only</span> (<span className="font-mono text-white">UNASSIGNED</span>). Toàn bộ tệp cá nhân, ổ đĩa QCOW2, Wine và ứng dụng trên VM được giữ nguyên 100%.
                  </p>
                </div>
              </div>

              {!detachConfirmArmed ? (
                <button
                  type="button"
                  disabled={submitting || !currentAssignment?.dedicatedIpAssigned}
                  onClick={() => setDetachConfirmArmed(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/40 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>
                    {currentAssignment?.dedicatedIpAssigned
                      ? 'Gỡ Dedicated IP khỏi VM (Giữ nguyên VM)'
                      : 'VM hiện không có Dedicated IP để gỡ'}
                  </span>
                </button>
              ) : (
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/40 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-red-200 font-semibold">
                    Xác nhận gỡ IP {currentAssignment?.assignedPublicIp} khỏi VM {vmName || vmId}?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDetachConfirmArmed(false)}
                      className="px-3 py-1.5 rounded-lg border border-[#1e2a44] text-[#8a99ad] hover:text-white text-xs font-medium cursor-pointer"
                    >
                      Hủy
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      data-testid="confirm-detach-vm-ip-btn"
                      onClick={() => void handleDetachVmIp()}
                      className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {submitting ? 'Đang gỡ...' : 'Xác nhận gỡ IP'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#1e2a44] bg-[#0a101d] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-[#8a99ad] font-mono">
            {isActiveVmMode ? `VM: ${vmId}` : `Selected Mode: ${mode} (${countryCode || 'ANY'})`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-[#1e2a44] text-[#8a99ad] hover:text-white text-xs font-medium transition-colors cursor-pointer"
            >
              Đóng
            </button>
            {!isActiveVmMode ? (
              <button
                type="button"
                data-testid="apply-ip-config-btn"
                onClick={handleApplyPreCreate}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white text-xs font-semibold shadow-md shadow-[#2f8bff]/20 transition-colors cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Áp dụng cấu hình IP</span>
              </button>
            ) : vmManageTab === 'change' ? (
              <button
                type="button"
                disabled={submitting}
                data-testid="change-vm-ip-submit-btn"
                onClick={() => void handleChangeVmIp()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white text-xs font-semibold shadow-md shadow-[#2f8bff]/20 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${submitting ? 'animate-spin' : ''}`} />
                <span>{submitting ? 'Đang đổi IP...' : 'Đổi IP ngay (Giữ nguyên VM)'}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
