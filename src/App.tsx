/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import {
  Copy,
  Check,
  Eye,
  EyeOff,
  RefreshCw,
  Plus,
  Play,
  RotateCcw,
  Power,
  ShieldAlert,
  Server,
  Trash2,
  Cpu,
  Layers,
  HardDrive,
} from 'lucide-react';
import { ServerLogsTerminal } from './components/ServerLogsTerminal';
import { CloudWebTerminal } from './components/CloudWebTerminal';
import { VmMetricsChart } from './components/VmMetricsChart';
import { OsSelector, DebianLogo, Windows7Logo, Windows10Logo } from './components/OsSelector';
import { CreateVmModal } from './components/CreateVmModal';
import { SupportedOsId, OsDefinition } from './server/imageManager';
import {
  Download,
  ShieldCheck,
  CheckCircle2,
  Globe,
  Terminal as TerminalIcon,
  Network,
  AlertTriangle,
  SlidersHorizontal,
} from 'lucide-react';
import { WindowsAppTroubleshootModal } from './components/WindowsAppTroubleshootModal';
import { VmDisplayViewer } from './components/VmDisplayViewer';
import { FileUploadManager } from './components/FileUploadManager';
import {
  IpConfigurationModal,
  PreCreateNetworkIpConfig,
  IpPoolSummaryDto,
} from './components/IpConfigurationModal';
import {
  FREE_PROXY_WARNING,
  HOST_EXPOSURE_WARNING,
  PROXYSCRAPE_REFERENCE_URL,
  ProxyOnValue,
} from './utils/networkWarnings';

interface ConnectionInfo {
  hasMachine?: boolean;
  proxyon?: ProxyOnValue;
  proxyonSource?: string;
  proxyonConfigError?: string | null;
  ipModeLabel?: string;
  hostEgress?: {
    ip: string | null;
    masked?: boolean;
  } | null;
  clientIp?: string;
  ipAddress: string;
  realEgressIp?: string;
  ingressHost?: string;
  port?: number;
  publicEndpoint?: string;
  connectionAddress?: string;
  username: string;
  password: string;
  status: string;
  lifecycleState?: string;
  lifecycleLabel?: string;
  vmId?: string;
  osId?: SupportedOsId;
  osName?: string;
  isVerified?: boolean;
  directTcpBlocked?: boolean;
  tunnelStatus?: string;
  autoCreatingTunnel?: boolean;
  novncUrl?: string;
  ipQuota?: {
    allowed: boolean;
    clientIp: string;
    activeCount: number;
    maxMachines: number;
    existingVm?: {
      id: string;
      name: string;
      osId: string;
      status: string;
    };
  };
  ipProvider?: string;
  isBackupProvider?: boolean;
  refusedProviders?: string[];
  installCompleted?: boolean;
  bootMode?: 'iso' | 'disk';
  hardwareProfile?: Record<string, string>;
  oomDetected?: boolean;
  remediation?: string;
  securityWarning?: string;
  networkNotice?: string;
  failureReason?: string;
  statusMessage?: string;
  hasNetworkBackup?: boolean;
  networkAssignment?: {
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
  } | null;
}

interface VmItem {
  id: string;
  name: string;
  osId: SupportedOsId;
  osName: string;
  status: string;
  lifecycleState?: string;
  ipAddress: string;
  publicEndpoint: string;
  cores: number;
  memoryMb: number;
  diskGb: number;
  securityWarning?: string;
}

export default function App() {
  const [data, setData] = useState<ConnectionInfo | null>(null);
  const [vms, setVms] = useState<VmItem[]>([]);
  const [osList, setOsList] = useState<OsDefinition[]>([]);
  const [selectedOsFilter, setSelectedOsFilter] = useState<SupportedOsId>('debian-12');
  const [loading, setLoading] = useState<boolean>(true);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);
  const [isIpConfigModalOpen, setIsIpConfigModalOpen] = useState<boolean>(false);
  const [ipConfigModeTarget, setIpConfigModeTarget] = useState<'pre_create' | 'active_vm'>('pre_create');
  const [preCreateIpConfig, setPreCreateIpConfig] = useState<PreCreateNetworkIpConfig>({
    mode: 'random',
    countryCode: 'ANY',
    protocol: 'ANY',
    requireDedicatedIp: true,
    autoFallbackOnConflict: true,
  });
  const [proxyon, setProxyon] = useState<ProxyOnValue>('true');
  const [proxyonConfigError, setProxyonConfigError] = useState<string | null>(null);
  const [ipPoolPreview, setIpPoolPreview] = useState<IpPoolSummaryDto | null>(null);
  const [provisionError, setProvisionError] = useState<{ code?: string; message: string } | null>(null);
  const [isTroubleshootModalOpen, setIsTroubleshootModalOpen] = useState<boolean>(false);
  const [isReloadingIp, setIsReloadingIp] = useState<boolean>(false);
  const [reloadSuccessMsg, setReloadSuccessMsg] = useState<string | null>(null);
  const [reloadNoticeMsg, setReloadNoticeMsg] = useState<string | null>(null);
  const [reloadErrorMsg, setReloadErrorMsg] = useState<string | null>(null);
  const [verifyingOutbound, setVerifyingOutbound] = useState<boolean>(false);
  const [outboundVerifyMsg, setOutboundVerifyMsg] = useState<string | null>(null);

  const fetchIpPoolPreview = async () => {
    try {
      const res = await fetch('/api/v1/network/ip-pool');
      if (res.ok) {
        const json = await res.json();
        if (json?.success) {
          setIpPoolPreview(json);
          if (json.proxyon === 'true' || json.proxyon === 'false') {
            setProxyon(json.proxyon);
          }
          setProxyonConfigError(json.proxyonConfigError || null);
        }
      }
    } catch {
      // ignore
    }
  };

  // Fetch supported OS catalog
  const fetchOsList = async () => {
    try {
      const res = await fetch('/api/v1/os-list');
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.osList)) {
          setOsList(json.osList);
        }
      }
    } catch {
      // ignore
    }
  };

  // Fetch all VMs
  const fetchVms = async () => {
    try {
      const res = await fetch('/api/v1/vms');
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.vms)) {
          setVms(json.vms);
        }
      }
    } catch {
      // ignore
    }
  };

  // Fetch active connection info
  const fetchConnection = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetch('/api/v1/connection');
      if (!res.ok) {
        throw new Error(`Máy chủ phản hồi mã lỗi ${res.status}`);
      }
      const json = await res.json();
      if (json.success) {
        const hasMachine = json.hasMachine !== false && Boolean(json.vmId);
        const port = json.port || 3389;
        const ipAddr = json.ipAddress || '';
        const endpoint = json.publicEndpoint || json.connectionAddress || (ipAddr ? `${ipAddr}:${port}` : '');
        setData({
          hasMachine,
          proxyon: json.proxyon,
          proxyonSource: json.proxyonSource,
          proxyonConfigError: json.proxyonConfigError || null,
          ipModeLabel: json.ipModeLabel,
          hostEgress: json.hostEgress || null,
          clientIp: json.clientIp || json.ipQuota?.clientIp,
          ipAddress: ipAddr,
          realEgressIp: json.realEgressIp,
          ingressHost: json.ingressHost,
          port,
          publicEndpoint: endpoint,
          connectionAddress: endpoint,
          username: json.username || '',
          password: json.password || '',
          status: json.status || (hasMachine ? 'Ready' : 'Unallocated'),
          lifecycleState: json.lifecycleState,
          lifecycleLabel: json.lifecycleLabel,
          vmId: json.vmId,
          osId: json.osId || 'debian-12',
          osName: json.osName || 'Debian 12',
          isVerified: json.isVerified,
          directTcpBlocked: json.directTcpBlocked,
          tunnelStatus: json.tunnelStatus,
          autoCreatingTunnel: Boolean(json.autoCreatingTunnel),
          novncUrl: json.novncUrl,
          ipQuota: json.ipQuota,
          ipProvider: json.ipProvider,
          isBackupProvider: json.isBackupProvider,
          refusedProviders: json.refusedProviders,
          installCompleted: json.installCompleted,
          bootMode: json.bootMode,
          hardwareProfile: json.hardwareProfile,
          oomDetected: json.oomDetected,
          remediation: json.remediation,
          securityWarning: json.securityWarning,
          networkNotice: json.networkNotice,
          failureReason: json.failureReason,
          statusMessage: json.statusMessage,
          hasNetworkBackup: Boolean(json.hasNetworkBackup),
          networkAssignment: json.networkAssignment || null,
        });
        if (json.proxyon === 'true' || json.proxyon === 'false') {
          setProxyon(json.proxyon);
        }
        setProxyonConfigError(json.proxyonConfigError || null);
        if (json.osId) {
          setSelectedOsFilter(json.osId);
        }
      } else {
        throw new Error(json.error || 'Không thể tải thông tin kết nối máy ảo.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOsList();
    fetchVms();
    fetchConnection();
    fetchIpPoolPreview();
  }, []);

  // Real-time polling while provisioning/installing/booting/verifying
  useEffect(() => {
    if (
      data &&
      data.hasMachine !== false &&
      (data.autoCreatingTunnel ||
        data.ipAddress.includes('...') ||
        data.status === 'Queued' ||
        data.status === 'Preparing' ||
        data.status === 'Downloading Image' ||
        data.status === 'Creating Disk' ||
        data.status === 'Installing' ||
        data.status === 'Booting' ||
        data.lifecycleState === 'PENDING' ||
        data.lifecycleState === 'DOWNLOADING_ISO' ||
        data.lifecycleState === 'PREPARING' ||
        data.lifecycleState === 'INSTALLING' ||
        data.lifecycleState === 'REBOOTING' ||
        data.lifecycleState === 'BOOTING' ||
        data.lifecycleState === 'CONFIGURING_NETWORK' ||
        data.lifecycleState === 'CONFIGURING_RDP' ||
        data.lifecycleState === 'VERIFYING')
    ) {
      const timer = setTimeout(() => {
        fetchConnection();
        fetchVms();
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [data]);

  const handleProvisionDedicatedDebian = async (overrideNetworkConfig?: PreCreateNetworkIpConfig) => {
    setActionLoading(true);
    setProvisionError(null);
    const chosenNetworkConfig =
      proxyon === 'false'
        ? { mode: 'direct_host_egress' }
        : overrideNetworkConfig || preCreateIpConfig;
    try {
      const res = await fetch('/api/v1/vms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          osId: 'debian-12',
          name: `Cloud Linux (${data?.clientIp || data?.ipQuota?.clientIp || 'Dedicated'})`,
          networkIpConfig: chosenNetworkConfig,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        await Promise.all([fetchConnection(), fetchVms(), fetchIpPoolPreview()]);
      } else {
        setProvisionError({
          code: json?.code,
          message: json?.error || `Không thể khởi tạo máy ảo (mã ${res.status}).`,
        });
        await fetchIpPoolPreview();
      }
    } catch (err: unknown) {
      setProvisionError({
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setActionLoading(false);
    }
  };

  // VM Lifecycle Handlers
  const handleSelectVm = async (vmId: string) => {
    try {
      setActionLoading(true);
      const res = await fetch(`/api/v1/vms/${vmId}/select`, { method: 'POST' });
      if (res.ok) {
        await fetchConnection();
        await fetchVms();
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleVmAction = async (action: 'start' | 'restart' | 'shutdown' | 'force-stop' | 'rebuild' | 'delete') => {
    if (!data?.vmId) return;
    setActionLoading(true);
    try {
      const res = await fetch(`/api/v1/vms/${data.vmId}/${action}`, { method: 'POST' });
      if (res.ok) {
        await fetchConnection();
        await fetchVms();
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleCopy = async (field: 'ip' | 'username' | 'password' | 'endpoint', value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => {
        setCopiedField((current) => (current === field ? null : current));
      }, 2000);
    } catch {
      const textArea = document.createElement('textarea');
      textArea.value = value;
      textArea.style.position = 'fixed';
      textArea.style.left = '-9999px';
      document.body.appendChild(textArea);
      textArea.select();
      try {
        document.execCommand('copy');
        setCopiedField(field);
        setTimeout(() => {
          setCopiedField((current) => (current === field ? null : current));
        }, 2000);
      } catch {
        // ignore
      }
      document.body.removeChild(textArea);
    }
  };

  const handleReloadIp = async (preferBackup = false) => {
    setIsReloadingIp(true);
    setReloadSuccessMsg(null);
    setReloadNoticeMsg(null);
    setReloadErrorMsg(null);
    try {
      const res = await fetch('/api/v1/reload-ip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vmId: data?.vmId, preferBackup }),
      });
      const json = await res.json();
      if (json.success) {
        if (json.relayAvailable === false) {
          setReloadNoticeMsg(
            json.relayNotice ||
              json.message ||
              `Đã cập nhật IP Egress thật (${json.newEndpoint}). Public TCP Relay đang bị tường lửa Cloud Run chặn.`
          );
          setTimeout(() => setReloadNoticeMsg(null), 10000);
        } else {
          setReloadSuccessMsg(`Đã cấp phát IP & Cổng kết nối mới (${json.provider || 'Relay'}): ${json.newEndpoint}`);
          setTimeout(() => setReloadSuccessMsg(null), 8000);
        }
        await fetchConnection();
        await fetchVms();
      } else {
        throw new Error(json.error || 'Không thể đổi IP.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setReloadErrorMsg(`Lỗi đổi IP: ${msg}`);
    } finally {
      setIsReloadingIp(false);
    }
  };

  const handleVerifyVmOutboundIp = async () => {
    if (!data?.vmId) return;
    setVerifyingOutbound(true);
    setOutboundVerifyMsg(null);
    try {
      const res = await fetch(`/api/v1/vms/${encodeURIComponent(data.vmId)}/network/verify`, {
        method: 'POST',
      });
      const json = await res.json().catch(() => ({}));
      if (json?.outboundIp) {
        setOutboundVerifyMsg(
          `Outbound IP thật: ${json.outboundIp} (${json.countryCode || '--'}${json.region ? ` · ${json.region}` : ''}) · ${json.latencyMs}ms${json.viaBridgePort ? ` · Bridge :${json.viaBridgePort}` : ''}`
        );
        await fetchConnection();
      } else {
        setOutboundVerifyMsg(json?.error || 'Không thể xác thực Outbound IP lúc này.');
      }
    } catch (err: unknown) {
      setOutboundVerifyMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifyingOutbound(false);
    }
  };

  const currentVm = vms.find((v) => v.id === data?.vmId);
  const activeOsId = data?.osId || currentVm?.osId || 'debian-12';
  const isWindows7 = activeOsId === 'windows-7';
  const isWindows10 = activeOsId === 'windows-10';
  const isProxyLocked = proxyon === 'false';
  const maskedHostIp =
    data?.hostEgress?.ip ||
    data?.networkAssignment?.hostEgressMasked ||
    ipPoolPreview?.hostEgress?.ip ||
    'masked';

  return (
    <main className="min-h-screen bg-[#070b14] text-white flex flex-col items-center justify-start p-4 sm:p-6 md:p-8 font-sans selection:bg-[#2f8bff]/30 selection:text-white">
      <div className="w-full max-w-4xl py-4 space-y-6">
        {/* Brand Header */}
        <header className="flex flex-col items-center text-center">
          <div className="mb-3 flex items-center justify-center">
            <img
              src="https://moonstudio.us.ci/logo.jpg"
              alt="Moon Studio Official Logo"
              className="h-16 sm:h-20 w-auto object-contain rounded-lg border border-[#1e2a44] bg-[#0d1424] shadow-sm"
            />
          </div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
              Moon Studio
            </h1>
            <span className="px-2 py-0.5 text-xs font-semibold uppercase tracking-wider rounded border border-[#2f8bff]/40 text-[#2f8bff] bg-[#2f8bff]/10">
              BETA
            </span>
          </div>
          <p className="text-sm sm:text-base font-medium text-[#8a99ad]">
            Cloud VPS — Debian 12, Windows 10 & Windows 7
          </p>
        </header>

        {/* Operating System Selection Cards (Section IV) */}
        <section className="bg-[#0d1424] border border-[#1e2a44] rounded-xl p-4 sm:p-5 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide flex items-center gap-2">
                <Server className="w-4 h-4 text-[#2f8bff]" />
                Hệ điều hành được hỗ trợ (Operating Systems)
              </h2>
              <p className="text-xs text-[#8a99ad]">
                Hỗ trợ Debian 12, Windows 10 (UEFI + TPM 2.0) và Windows 7. Chọn hoặc tạo máy ảo theo từng hệ điều hành.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setIsCreateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white text-xs font-semibold shadow-md shadow-[#2f8bff]/20 transition-colors"
            >
              <Plus className="w-4 h-4" />
              Tạo máy ảo mới
            </button>
          </div>

          {osList.length > 0 && (
            <OsSelector
              selectedOs={selectedOsFilter}
              onSelectOs={(osId) => {
                setSelectedOsFilter(osId);
                // Check if user has VM of this OS, switch to it
                const matchingVm = vms.find((v) => v.osId === osId);
                if (matchingVm && matchingVm.id !== data?.vmId) {
                  handleSelectVm(matchingVm.id);
                } else if (!matchingVm) {
                  setIsCreateModalOpen(true);
                }
              }}
              osList={osList}
            />
          )}

          {/* VM Switcher Pills */}
          {vms.length > 1 && (
            <div className="mt-4 pt-3 border-t border-[#1e2a44]/70 flex items-center gap-2 flex-wrap text-xs">
              <span className="text-[#8a99ad] font-semibold text-[11px] uppercase tracking-wider">
                Danh sách VM:
              </span>
              {vms.map((vm) => {
                const isActive = vm.id === data?.vmId;
                return (
                  <button
                    key={vm.id}
                    type="button"
                    onClick={() => handleSelectVm(vm.id)}
                    className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-[#2f8bff]/20 border-[#2f8bff] text-white shadow-sm'
                        : 'bg-[#070b14] border-[#1e2a44] text-[#8a99ad] hover:text-white'
                    }`}
                  >
                    {vm.osId === 'windows-10' ? (
                      <Windows10Logo className="w-3.5 h-3.5" />
                    ) : vm.osId === 'windows-7' ? (
                      <Windows7Logo className="w-3.5 h-3.5" />
                    ) : (
                      <DebianLogo className="w-3.5 h-3.5" />
                    )}
                    <span>{vm.name}</span>
                    <span
                      className={`text-[10px] font-mono px-1 rounded bg-[#1e2a44] ${
                        vm.status === 'Failed' || vm.status === 'Stopped' ? 'text-red-400' : 'text-[#42d6a0]'
                      }`}
                    >
                      {vm.status}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* User Connection Card (Section VIII & VI) */}
        <section className="bg-[#0d1424] border border-[#1e2a44] rounded-xl p-5 sm:p-7 shadow-2xl relative space-y-6">
          {/* Active VM Status Header & Action Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#1e2a44]">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-[#070b14] border border-[#1e2a44]">
                {isWindows10 ? (
                  <Windows10Logo className="w-7 h-7" />
                ) : isWindows7 ? (
                  <Windows7Logo className="w-7 h-7" />
                ) : (
                  <DebianLogo className="w-7 h-7" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-white tracking-tight">
                    {currentVm?.name || data?.osName || 'Cloud VPS Instance'}
                  </h3>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold uppercase border ${
                      data?.status === 'Online' || data?.status === 'Ready' || data?.status === 'Running'
                        ? 'bg-[#42d6a0]/10 text-[#42d6a0] border-[#42d6a0]/30'
                        : data?.status === 'Installing' || data?.status === 'Booting'
                        ? 'bg-[#2f8bff]/10 text-[#2f8bff] border-[#2f8bff]/30 animate-pulse'
                        : data?.status === 'Stopped' || data?.status === 'Failed'
                        ? 'bg-red-500/10 text-red-400 border-red-500/30'
                        : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                    }`}
                  >
                    {data?.status || 'INITIALIZING'}
                  </span>
                  {data?.lifecycleState && (
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold uppercase border border-[#1e2a44] bg-[#070b14] text-[#8a99ad]">
                      {data.lifecycleState}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#8a99ad] font-mono">
                  ID: {data?.vmId} • Cấu hình: {currentVm?.cores || 2} vCPU, {currentVm?.memoryMb || 2048}MB RAM
                  {data?.bootMode ? ` • Boot: ${data.bootMode === 'disk' ? 'QCOW2 Disk' : 'Installer ISO'}` : ''}
                </p>
              </div>
            </div>

            {/* Lifecycle Buttons */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {data?.status === 'Stopped' || data?.status === 'Failed' ? (
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => handleVmAction('start')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#42d6a0]/10 hover:bg-[#42d6a0]/20 text-[#42d6a0] border border-[#42d6a0]/30 text-xs font-medium transition-colors"
                  title="Khởi động máy ảo"
                >
                  <Play className="w-3.5 h-3.5" /> Bật máy
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => handleVmAction('restart')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#070b14] hover:bg-[#1e2a44] text-[#8a99ad] hover:text-white border border-[#1e2a44] text-xs font-medium transition-colors"
                    title="Khởi động lại ACPI"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Khởi động lại
                  </button>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => handleVmAction('shutdown')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#070b14] hover:bg-[#1e2a44] text-[#8a99ad] hover:text-amber-400 border border-[#1e2a44] text-xs font-medium transition-colors"
                    title="Tắt máy mềm ACPI"
                  >
                    <Power className="w-3.5 h-3.5" /> Tắt máy
                  </button>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => handleVmAction('force-stop')}
                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-medium transition-colors"
                    title="Cưỡng chế dừng ngay lập tức (SIGKILL)"
                  >
                    Dừng gấp
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={actionLoading}
                onClick={() => handleVmAction('rebuild')}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#070b14] hover:bg-[#1e2a44] text-[#8a99ad] hover:text-white border border-[#1e2a44] text-xs font-medium transition-colors"
                title="Tái tạo lại hệ thống VM"
              >
                Tái tạo
              </button>

              {!isProxyLocked && (
                <button
                  type="button"
                  disabled={isReloadingIp || actionLoading}
                  onClick={() => handleReloadIp(false)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#42d6a0]/10 hover:bg-[#42d6a0]/20 text-[#42d6a0] border border-[#42d6a0]/30 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  title="Tải lại IP và cấp phát cổng kết nối mới"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-[#42d6a0] ${isReloadingIp ? 'animate-spin' : ''}`} />
                  <span>{isReloadingIp ? 'Đang đổi...' : 'Đổi IP / Cổng'}</span>
                </button>
              )}

              {!isProxyLocked && data?.vmId && (
                <button
                  type="button"
                  data-testid="open-header-ip-config-btn"
                  onClick={() => {
                    setIpConfigModeTarget('active_vm');
                    setIsIpConfigModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#2f8bff]/15 hover:bg-[#2f8bff]/25 text-[#2f8bff] border border-[#2f8bff]/35 text-xs font-medium transition-colors cursor-pointer"
                  title="Cấu hình, đổi, sửa hoặc gỡ IP riêng của VM (không mất dữ liệu)"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>IP Configuration</span>
                </button>
              )}

              {data?.vmId && (
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => handleVmAction('delete')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  title="Xóa máy ảo riêng của IP này"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa VM</span>
                </button>
              )}
            </div>
          </div>

          {proxyonConfigError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-xs text-red-200 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
              <span>Lỗi cấu hình backend: {proxyonConfigError}</span>
            </div>
          )}

          {/* Honest VM Provisioning Failure or Active Installation Banner */}
          {data?.status === 'Failed' && data?.failureReason && (
            <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              <div className="text-xs text-red-200/90 leading-relaxed space-y-1">
                <span className="font-bold text-red-400 block">
                  {data.oomDetected
                    ? `Máy ảo ${data.osName || activeOsId} dừng do hết RAM (OOM Killer)`
                    : `Không thể khởi tạo / khởi động máy ảo ${data.osName || activeOsId}`}
                </span>
                <p>{data.failureReason}</p>
                {data.remediation && (
                  <p className="text-amber-200/90 font-medium">Khắc phục: {data.remediation}</p>
                )}
              </div>
            </div>
          )}

          {data?.status === 'Installing' && data?.statusMessage && (
            <div className="p-3.5 rounded-xl bg-[#2f8bff]/10 border border-[#2f8bff]/30 flex items-start gap-3">
              <RefreshCw className="w-5 h-5 text-[#2f8bff] shrink-0 mt-0.5 animate-spin" />
              <div className="text-xs text-[#c7dcf7] leading-relaxed">
                <span className="font-bold text-[#2f8bff] block mb-0.5">
                  Đang cài đặt hệ điều hành thực tế ({data.osName || activeOsId})
                </span>
                {data.statusMessage}
              </div>
            </div>
          )}

          {/* Windows 7 Security Warning Banner (Section XII) */}
          {isWindows7 && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-200/90 leading-relaxed">
                <span className="font-bold text-amber-400 block mb-0.5">
                  Cảnh báo bảo mật: Windows 7 đã kết thúc hỗ trợ (End of Support)
                </span>
                Microsoft đã ngừng cung cấp các bản vá bảo mật cho Windows 7. Máy ảo Windows 7 được cấu hình chuẩn phần cứng Legacy PC tương thích (SeaBIOS, ổ đĩa IDE, card mạng Intel e1000). Vui lòng không lưu trữ dữ liệu nhạy cảm.
              </div>
            </div>
          )}

          {/* Mandatory Mode Banner: Free Proxy Warning (proxyon=true) OR Direct Host Exposure Warning (proxyon=false) */}
          {isProxyLocked ? (
            <div
              className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/40 flex items-start gap-3"
              data-testid="direct-host-egress-banner"
            >
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-100/90 leading-relaxed space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-amber-300">{HOST_EXPOSURE_WARNING.title}</span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-500/20 text-amber-200 border border-amber-500/40">
                    {HOST_EXPOSURE_WARNING.statusLabel}
                  </span>
                </div>
                <p>{HOST_EXPOSURE_WARNING.message}</p>
                <div className="text-[11px] font-mono text-amber-200">
                  Host Public IP (Masked): <strong>{maskedHostIp}</strong>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div
                className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 flex items-start gap-3"
                data-testid="free-proxy-warning-banner"
              >
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-100/90 leading-relaxed space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-amber-300">{FREE_PROXY_WARNING.title}</span>
                    <a
                      href={PROXYSCRAPE_REFERENCE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] font-mono text-[#2f8bff] hover:underline"
                    >
                      ProxyScrape Free Proxy List
                    </a>
                  </div>
                  <p>{FREE_PROXY_WARNING.message}</p>
                  <p className="text-[11px] text-amber-200/80">{FREE_PROXY_WARNING.publicNote}</p>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-200/90 leading-relaxed">
                  <span className="font-bold text-emerald-400 block mb-0.5">
                    Cách ly IP thật &amp; Bảo vệ IP Host — Cam kết 100% KHÔNG dùng IP Host làm IP riêng VM
                  </span>
                  {data?.networkNotice || (
                    <>
                      Máy ảo sử dụng IP riêng từ Pool đã xác thực hoặc Private Subnet cô lập (10.200.x.2). Bạn có thể điều khiển qua <strong>noVNC</strong> hoặc <strong>Cloud Web Shell</strong> bên dưới.
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          {/* Loading or Error State */}
          {loading && !data && (
            <div className="flex flex-col items-center justify-center py-10 gap-3">
              <RefreshCw className="w-7 h-7 text-[#2f8bff] animate-spin" />
              <p className="text-sm font-medium text-[#8a99ad]">
                Đang nạp thông tin máy ảo...
              </p>
            </div>
          )}

          {error && !data && (
            <div className="text-center py-6">
              <p className="text-sm text-red-400 mb-3">{error}</p>
              <button
                type="button"
                onClick={fetchConnection}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#2f8bff] text-white hover:bg-[#2573d9] transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                Thử lại
              </button>
            </div>
          )}

          {/* Unallocated IP State (1 IP / 1 Dedicated VM) with Embedded IP Configuration */}
          {data && data.hasMachine === false && (
            <div className="p-5 rounded-xl bg-[#070b14] border border-[#2f8bff]/40 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <h4 className="text-sm font-bold text-white">
                    IP của bạn ({data.clientIp || data.ipQuota?.clientIp || 'Unknown'}) chưa có máy ảo riêng (0/1)
                  </h4>
                  <p className="text-xs text-[#8a99ad]">
                    {isProxyLocked
                      ? 'Mỗi địa chỉ IP được cấp 1 máy ảo hoàn toàn riêng biệt. Chế độ Direct Host Egress đang bật (proxyon="false").'
                      : 'Mỗi địa chỉ IP được cấp 1 máy ảo hoàn toàn riêng biệt (không dùng chung màn hình, tệp hay âm thanh với IP khác, tuyệt đối không dùng chung Host IP). Hãy khởi tạo máy riêng hoặc tùy chỉnh IP trước khi tạo:'}
                  </p>
                </div>
                {!isProxyLocked && (
                  <span className="px-2.5 py-1 rounded-lg bg-[#0d1424] border border-[#1e2a44] text-[11px] font-mono text-[#42d6a0]">
                    Pool: {ipPoolPreview ? `${ipPoolPreview.stats.available}/${ipPoolPreview.stats.total} khả dụng` : '...'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => void handleProvisionDedicatedDebian()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Server className="w-4 h-4" />
                  {actionLoading ? 'Đang khởi tạo...' : 'Khởi tạo Debian 12 riêng (noVNC + Audio)'}
                </button>
                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => setIsCreateModalOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1e2a44] hover:bg-[#2a3b60] text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Chọn Windows 10 / Windows 7
                </button>
                {!isProxyLocked && (
                  <button
                    type="button"
                    disabled={actionLoading}
                    data-testid="open-ip-config-btn"
                    onClick={() => {
                      setIpConfigModeTarget('pre_create');
                      setIsIpConfigModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0d1424] hover:bg-[#1e2a44] text-[#42d6a0] border border-[#42d6a0]/40 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <SlidersHorizontal className="w-4 h-4" />
                    <span>IP Configuration</span>
                    <span className="px-1.5 py-0.5 rounded bg-[#42d6a0]/15 text-[10px] font-mono">
                      {preCreateIpConfig.mode}
                    </span>
                  </button>
                )}
              </div>

              {!isProxyLocked && (
                <div className="p-2.5 rounded-lg bg-[#0d1424] border border-[#1e2a44] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#8a99ad]">
                  <span>
                    Cấu hình IP: <strong className="text-white">{preCreateIpConfig.mode}</strong>
                    {' · '}Country: <strong className="text-white">{preCreateIpConfig.countryCode || 'ANY'}</strong>
                    {' · '}Protocol: <strong className="text-white">{preCreateIpConfig.protocol || 'ANY'}</strong>
                    {' · '}Host Egress (Masked): <strong className="text-[#42d6a0]">{maskedHostIp}</strong>
                  </span>
                  <span className="text-[10px] text-[#8a99ad]">
                    Default: ProxyScrape Pool · Zero Host IP Fallback
                  </span>
                </div>
              )}

              {provisionError && (
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs space-y-2.5">
                  <div className="flex items-start gap-2 text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>{provisionError.message}</span>
                  </div>
                  {!isProxyLocked && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setIpConfigModeTarget('pre_create');
                          setIsIpConfigModalOpen(true);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white text-[11px] font-semibold cursor-pointer"
                      >
                        Mở IP Configuration (Import / Sync IP)
                      </button>
                      <button
                        type="button"
                        disabled={actionLoading}
                        onClick={() => {
                          const privateCfg: PreCreateNetworkIpConfig = {
                            mode: 'private_only',
                            countryCode: 'ANY',
                            requireDedicatedIp: false,
                            autoFallbackOnConflict: true,
                          };
                          setPreCreateIpConfig(privateCfg);
                          void handleProvisionDedicatedDebian(privateCfg);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[#0d1424] hover:bg-[#1e2a44] text-[#42d6a0] border border-[#42d6a0]/40 text-[11px] font-semibold cursor-pointer"
                      >
                        Tạo với Private Subnet nội bộ (10.200.x.2)
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 3 Main Connection Fields & Metrics Section */}
          {data && data.hasMachine !== false && (
            <div className="space-y-6">
              {/* PRIMARY PUBLIC IP:PORT TO CONNECT */}
              <div className="p-4 bg-gradient-to-r from-[#2f8bff]/15 via-[#2f8bff]/10 to-[#42d6a0]/10 border-2 border-[#2f8bff]/40 rounded-xl space-y-2.5 shadow-xl shadow-[#2f8bff]/5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs sm:text-sm font-bold tracking-wider text-white uppercase flex items-center gap-1.5">
                      <Network className="w-4 h-4 text-[#2f8bff]" />
                      PUBLIC IP:PORT TO CONNECT (ĐỊA CHỈ IP:PORT CÔNG KHAI KẾT NỐI)
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#42d6a0]/20 text-[#42d6a0] border border-[#42d6a0]/40">
                      CÔNG KHAI (PUBLIC)
                    </span>
                  </div>
                  {copiedField === 'endpoint' && (
                    <span className="text-xs font-medium text-[#42d6a0] flex items-center gap-1 font-mono">
                      <Check className="w-3.5 h-3.5" />
                      Đã sao chép IP:PORT
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <input
                    id="field-endpoint"
                    type="text"
                    readOnly
                    value={
                      data.status === 'Stopped'
                        ? 'Stopped (Nhấn Bật máy để cấp phát IP:Port)'
                        : data.autoCreatingTunnel
                        ? 'Đang tự động tạo cổng Pinggy TCP...'
                        : `${data.ipAddress}:${data.port || 3389}`
                    }
                    className="w-full sm:w-auto sm:flex-1 min-w-0 bg-[#070b14] border border-[#2f8bff]/50 rounded-lg px-4 py-3 text-base sm:text-lg font-mono font-bold text-[#42d6a0] tracking-wider focus:outline-none focus:border-[#42d6a0]"
                  />
                  <button
                    type="button"
                    disabled={Boolean(data.autoCreatingTunnel)}
                    onClick={() => handleCopy('endpoint', `${data.ipAddress}:${data.port || 3389}`)}
                    aria-label="Sao chép Public IP:Port"
                    className="flex items-center justify-center gap-1.5 px-4 py-3 rounded-lg bg-[#2f8bff] hover:bg-[#2573d9] text-white font-semibold text-xs transition-colors shadow-md shadow-[#2f8bff]/20 shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {copiedField === 'endpoint' ? (
                      <>
                        <Check className="w-4 h-4 text-white" />
                        <span>Đã chép</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Sao chép IP:PORT</span>
                      </>
                    )}
                  </button>

                  {!isProxyLocked && (
                    <button
                      type="button"
                      disabled={isReloadingIp || actionLoading}
                      onClick={() => handleReloadIp(false)}
                      aria-label="Tải lại IP và đổi cổng kết nối"
                      title="Tải lại IP và cấp phát cổng kết nối mới nếu không thể truy cập"
                      className="flex items-center justify-center gap-1.5 px-4 py-3 rounded-lg bg-[#070b14] hover:bg-[#1e2a44] text-[#42d6a0] hover:text-white border border-[#42d6a0]/40 font-semibold text-xs transition-colors shadow-md shadow-[#42d6a0]/10 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-4 h-4 text-[#42d6a0] ${isReloadingIp ? 'animate-spin' : ''}`} />
                      <span>{isReloadingIp ? 'Đang đổi IP...' : 'Tải lại IP (Reload IP)'}</span>
                    </button>
                  )}
                </div>

                {reloadSuccessMsg && (
                  <div className="p-3 rounded-lg bg-[#42d6a0]/15 border border-[#42d6a0]/50 text-white text-xs flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-mono text-[#42d6a0] font-bold">
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-[#42d6a0]" />
                      {reloadSuccessMsg}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy('endpoint', `${data.ipAddress}:${data.port || 3389}`)}
                      className="px-2.5 py-1 rounded bg-[#42d6a0] text-[#070b14] font-bold text-[11px] hover:bg-[#38b98b] transition-colors"
                    >
                      Sao chép ngay
                    </button>
                  </div>
                )}

                {reloadNoticeMsg && (
                  <div className="p-3 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
                      {reloadNoticeMsg}
                    </span>
                  </div>
                )}

                {reloadErrorMsg && (
                  <div className="p-3 rounded-lg bg-red-500/15 border border-red-500/40 text-red-200 text-xs flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0 text-red-400" />
                    <span>{reloadErrorMsg}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8a99ad] pt-1">
                  <span>Dùng cho Remote Desktop (mstsc), RemoteApp hoặc RDP Client:</span>
                  <div className="flex items-center gap-1.5 font-mono">
                    <span className="text-white/60">Lệnh kết nối:</span>
                    <span className="text-[#2f8bff] font-semibold bg-[#070b14] px-2 py-0.5 rounded border border-[#1e2a44]">
                      {data.autoCreatingTunnel
                        ? 'Đang tự cấp cổng Pinggy TCP...'
                        : `mstsc /v:${data.ipAddress}:${data.port || 3389}`}
                    </span>
                  </div>
                </div>

                {/* Connection Mode / Primary Relay & noVNC Web Console */}
                <div className="p-3 rounded-lg bg-[#070b14] border border-[#1e2a44] flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-semibold text-white">
                      <span>
                        {isProxyLocked
                          ? 'Truy cập Desktop (noVNC Web Console)'
                          : !data.directTcpBlocked && !data.isBackupProvider
                          ? 'Cổng TCP chính thức (Primary Relay & noVNC)'
                          : 'Phương án dự phòng (noVNC & Backup IP)'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-[#1e2a44] text-[#42d6a0]">
                        {isProxyLocked
                          ? HOST_EXPOSURE_WARNING.statusLabel
                          : data.ipProvider === 'host-egress'
                          ? 'Relay / Private Isolated'
                          : data.isBackupProvider
                          ? `Backup: ${data.ipProvider}`
                          : !data.directTcpBlocked
                          ? `Chính thức: ${data.ipProvider || 'free.pinggy.io:443'}`
                          : data.ipProvider || 'free.pinggy.io:443'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8a99ad]">
                      {data.ipQuota
                        ? `IP ${data.ipQuota.clientIp}: đang dùng ${data.ipQuota.activeCount}/${data.ipQuota.maxMachines} máy ảo riêng (chỉ dùng 1 máy cho tới khi xóa). `
                        : ''}
                      {isProxyLocked ? (
                        <>Mở trực tiếp qua <code className="font-mono text-white">/novnc.html</code> (HTTPS).</>
                      ) : !data.directTcpBlocked && !data.isBackupProvider ? (
                        <>
                          Đang cấp phát chính thức qua <code className="font-mono text-white">{data.ipProvider || 'free.pinggy.io:443'}</code> (tự làm mới mỗi 55 phút) hoặc mở <code className="font-mono text-white">/novnc.html</code>:
                        </>
                      ) : (
                        <>Mở trực tiếp qua <code className="font-mono text-white">/novnc.html</code> (HTTPS) hoặc đổi sang IP dự phòng:</>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={data.novncUrl || `/novnc.html?vmId=${encodeURIComponent(data.vmId || '')}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#42d6a0]/15 hover:bg-[#42d6a0]/25 text-[#42d6a0] border border-[#42d6a0]/40 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                      Mở noVNC (.html)
                    </a>
                    {!isProxyLocked && (
                      <button
                        type="button"
                        disabled={isReloadingIp || actionLoading}
                        onClick={() => handleReloadIp(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#2f8bff]/15 hover:bg-[#2f8bff]/25 text-[#2f8bff] border border-[#2f8bff]/40 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                        title="Chủ động chuyển sang nhà cung cấp Relay dự phòng khác"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isReloadingIp ? 'animate-spin' : ''}`} />
                        <span>Chuyển Backup IP</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Windows App Troubleshooting / Active Status Callout */}
                {data.status === 'Stopped' ? (
                  <div className="mt-2.5 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                      <span className="text-amber-200/90 text-[11px] sm:text-xs">
                        <strong>Máy ảo đang tạm dừng (Stopped):</strong> Cổng Public Relay cũ không còn hoạt động. Hãy nhấn <strong>Bật máy</strong> ở góc trên để khởi động lại QEMU và mở cổng kết nối mới.
                      </span>
                    </div>
                  </div>
                ) : (isWindows7 || isWindows10) && !data.isVerified ? (
                  <div className="mt-2.5 p-3 rounded-lg bg-[#2f8bff]/10 border border-[#2f8bff]/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 text-[#2f8bff] shrink-0 animate-spin" />
                      <span className="text-[#c7dcf7] text-[11px] sm:text-xs">
                        <strong>Windows đang cài đặt trên QEMU:</strong> Trong khi trình cài đặt Windows chạy, dịch vụ RDP bên trong VM chưa mở (nên <code>mstsc /v:{data.ipAddress}:{data.port || 3389}</code> sẽ chưa kết nối được). Hãy điều khiển trực tiếp qua <strong>Màn hình tương tác QEMU Framebuffer</strong> ngay bên dưới!
                      </span>
                    </div>
                  </div>
                ) : data.autoCreatingTunnel ? (
                  <div className="mt-2.5 p-3 rounded-lg bg-[#2f8bff]/10 border border-[#2f8bff]/40 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 text-[#2f8bff] shrink-0 animate-spin" />
                      <span className="text-[#c7dcf7] text-[11px] sm:text-xs">
                        <strong>Đang tự động tạo cổng TCP chính thức qua Pinggy (free.pinggy.io:443)...</strong> Thay vì hiển thị IP proxy nội bộ (<code>{data.ipAddress}:{data.port || 3389}</code>), hệ thống đang tự cấp phát địa chỉ <code>IP:PORT</code> kết nối trực tiếp cho Windows App / mstsc (miễn phí, không cần token).
                      </span>
                    </div>
                  </div>
                ) : data.directTcpBlocked ? (
                  <div className="mt-2.5 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                      <span className="text-amber-200/90 text-[11px] sm:text-xs">
                        <strong>Không thể kết nối trực tiếp tới {data.ipAddress}:{data.port || 3389}?</strong> IP này là proxy outbound / tường lửa Cloud chặn cổng TCP inbound. Bấm nút bên cạnh để tự động chuyển tiếp qua <strong>Pinggy TCP Relay</strong> (miễn phí, không cần token, qua cổng 443) sang địa chỉ <code>IP:PORT</code> mới kết nối được bằng Windows App / mstsc!
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleReloadIp()}
                        disabled={isReloadingIp}
                        className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isReloadingIp ? 'Đang chuyển tiếp...' : 'Tạo cổng Pinggy TCP'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsTroubleshootModalOpen(true)}
                        className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        Tại sao &amp; Cách kết nối
                      </button>
                      <button
                        type="button"
                        onClick={() => document.getElementById('cloud-web-shell')?.scrollIntoView({ behavior: 'smooth' })}
                        className="px-2.5 py-1 rounded bg-[#42d6a0]/20 hover:bg-[#42d6a0]/30 text-[#42d6a0] border border-[#42d6a0]/40 text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        Mở Web Shell ngay
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2.5 p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="text-emerald-200/90 text-[11px] sm:text-xs">
                        <strong>
                          {data.isBackupProvider
                            ? `Đã chuyển sang Relay dự phòng (${data.ipProvider || 'Backup Relay'}):`
                            : `Cổng TCP chính thức (${data.ipProvider || 'free.pinggy.io:443'}):`}
                        </strong>{' '}
                        Sao chép <strong>{data.ipAddress}:{data.port || 3389}</strong> và kết nối trực tiếp trên Windows App / mstsc (miễn phí, không cần token, tự làm mới phiên mỗi 55 phút)!
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleCopy('endpoint', `${data.ipAddress}:${data.port || 3389}`)}
                        className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        {copiedField === 'endpoint' ? 'Đã chép IP:PORT' : 'Chép IP:PORT để kết nối'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Dedicated Per-VM IP & Outbound Verification Breakdown (Hidden completely when proxyon=false) */}
              {!isProxyLocked && data.networkAssignment && (
                <div className="p-3.5 rounded-xl bg-[#070b14] border border-[#1e2a44] space-y-3" data-testid="vm-dedicated-ip-panel">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Globe className="w-4 h-4 text-[#42d6a0]" />
                      <span className="text-xs font-bold uppercase tracking-wider text-white">
                        Dedicated VM Network &amp; Outbound Verification
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                          data.networkAssignment.dedicatedIpAssigned
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                        }`}
                      >
                        {data.networkAssignment.dedicatedIpAssigned
                          ? data.networkAssignment.status
                          : 'PRIVATE SUBNET ONLY'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="open-vm-ip-config-btn"
                        onClick={() => {
                          setIpConfigModeTarget('active_vm');
                          setIsIpConfigModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2f8bff]/15 hover:bg-[#2f8bff]/25 text-[#2f8bff] border border-[#2f8bff]/40 text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>IP Configuration (Đổi / Sửa / Gỡ IP)</span>
                      </button>
                      <button
                        type="button"
                        disabled={verifyingOutbound}
                        onClick={() => void handleVerifyVmOutboundIp()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0d1424] hover:bg-[#1e2a44] text-[#42d6a0] border border-[#42d6a0]/40 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${verifyingOutbound ? 'animate-spin' : ''}`} />
                        <span>{verifyingOutbound ? 'Đang kiểm tra Outbound IP...' : 'Kiểm tra Outbound IP thật'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px] font-mono tabular-nums">
                    <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                      <div className="text-[#8a99ad] text-[10px]">ASSIGNED / GATEWAY IP</div>
                      <div className="text-white font-bold mt-0.5">
                        {data.networkAssignment.assignedPublicIp
                          ? `${data.networkAssignment.assignedPublicIp}${data.networkAssignment.assignedPort ? `:${data.networkAssignment.assignedPort}` : ''}`
                          : `${data.networkAssignment.privateIp} (Private Only)`}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                      <div className="text-[#8a99ad] text-[10px]">REAL OUTBOUND IP</div>
                      <div className="text-[#42d6a0] font-bold mt-0.5">
                        {data.networkAssignment.outboundVerifiedIp ||
                          (data.networkAssignment.dedicatedIpAssigned
                            ? 'Pending'
                            : 'Private Subnet (No Public IP)')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                      <div className="text-[#8a99ad] text-[10px]">VM PRIVATE SUBNET IP</div>
                      <div className="text-[#2f8bff] font-bold mt-0.5">
                        {data.networkAssignment.privateIp} ({data.networkAssignment.privateSubnetCidr})
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#0a101d] border border-[#1e2a44]">
                      <div className="text-[#8a99ad] text-[10px]">COUNTRY / PROVIDER</div>
                      <div className="text-white font-semibold mt-0.5 truncate" title={`${data.networkAssignment.countryCode} · ${data.networkAssignment.provider}`}>
                        {data.networkAssignment.countryCode} · {data.networkAssignment.provider}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8a99ad]">
                    <span>
                      Mode: <strong className="text-white font-mono">{data.networkAssignment.selectionMode}</strong>
                      {' · '}Protocol: <strong className="text-white font-mono">{data.networkAssignment.protocol}</strong>
                      {' · '}Client IP: <strong className="text-white font-mono">{data.networkAssignment.clientPublicIp}</strong>
                      {' · '}Host Egress (Masked): <strong className="text-white font-mono">{data.networkAssignment.hostEgressMasked || data.networkAssignment.hostEgressIp || '--'}</strong>
                      {data.networkAssignment.bridgePort ? (
                        <> · Proxy Bridge: <strong className="text-[#42d6a0] font-mono">127.0.0.1:{data.networkAssignment.bridgePort}</strong></>
                      ) : null}
                    </span>
                    {data.networkAssignment.expiresAt && (
                      <span className="font-mono text-amber-300">
                        Hết hạn: {new Date(data.networkAssignment.expiresAt).toLocaleString()}
                      </span>
                    )}
                  </div>

                  {outboundVerifyMsg && (
                    <div className="p-2.5 rounded-lg bg-[#42d6a0]/10 border border-[#42d6a0]/35 text-[#42d6a0] text-[11px] font-mono">
                      {outboundVerifyMsg}
                    </div>
                  )}
                </div>
              )}

              {/* 3 Detailed Connection Fields: IP ONLY, USERNAME, PASSWORD */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* Field 1: IP ADDRESS */}
                <div className="space-y-1.5 bg-[#070b14] p-3 rounded-lg border border-[#1e2a44]">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="field-ip"
                      className="text-xs font-semibold tracking-wider text-[#8a99ad] uppercase"
                    >
                      IP ADDRESS
                    </label>
                    {copiedField === 'ip' && (
                      <span className="text-xs font-medium text-[#42d6a0] flex items-center gap-1">
                        <Check className="w-3 h-3" /> Đã chép
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id="field-ip"
                      type="text"
                      readOnly
                      value={data.ipAddress}
                      className="flex-1 bg-[#0a101d] border border-[#1e2a44] rounded px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('ip', data.ipAddress)}
                      aria-label="Sao chép địa chỉ IP"
                      className="p-2 rounded border border-[#1e2a44] bg-[#0a101d] text-white hover:border-[#2f8bff] hover:text-[#2f8bff] transition-colors"
                    >
                      {copiedField === 'ip' ? (
                        <Check className="w-4 h-4 text-[#42d6a0]" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Field 2: USERNAME */}
                <div className="space-y-1.5 bg-[#070b14] p-3 rounded-lg border border-[#1e2a44]">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="field-username"
                      className="text-xs font-semibold tracking-wider text-[#8a99ad] uppercase"
                    >
                      USERNAME
                    </label>
                    {copiedField === 'username' && (
                      <span className="text-xs font-medium text-[#42d6a0] flex items-center gap-1">
                        <Check className="w-3 h-3" /> Đã chép
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      id="field-username"
                      type="text"
                      readOnly
                      value={data.username}
                      className="flex-1 bg-[#0a101d] border border-[#1e2a44] rounded px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('username', data.username)}
                      aria-label="Sao chép tài khoản"
                      className="p-2 rounded border border-[#1e2a44] bg-[#0a101d] text-white hover:border-[#2f8bff] hover:text-[#2f8bff] transition-colors"
                    >
                      {copiedField === 'username' ? (
                        <Check className="w-4 h-4 text-[#42d6a0]" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Field 3: PASSWORD */}
                <div className="space-y-1.5 bg-[#070b14] p-3 rounded-lg border border-[#1e2a44]">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="field-password"
                      className="text-xs font-semibold tracking-wider text-[#8a99ad] uppercase"
                    >
                      PASSWORD
                    </label>
                    {copiedField === 'password' && (
                      <span className="text-xs font-medium text-[#42d6a0] flex items-center gap-1">
                        <Check className="w-3 h-3" /> Đã chép
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1 flex items-center">
                      <input
                        id="field-password"
                        type={showPassword ? 'text' : 'password'}
                        readOnly
                        value={data.password}
                        className="w-full bg-[#0a101d] border border-[#1e2a44] rounded pl-3 pr-8 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2f8bff]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                        className="absolute right-2 p-1 text-[#8a99ad] hover:text-white transition-colors"
                      >
                        {showPassword ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('password', data.password)}
                      aria-label="Sao chép mật khẩu"
                      className="p-2 rounded border border-[#1e2a44] bg-[#0a101d] text-white hover:border-[#2f8bff] hover:text-[#2f8bff] transition-colors"
                    >
                      {copiedField === 'password' ? (
                        <Check className="w-4 h-4 text-[#42d6a0]" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Real-time vCPU & Memory Recharts Component (Embedded inside Connection Card) */}
              <VmMetricsChart
                vmId={data?.vmId}
                vmName={currentVm?.name || data?.osName}
                cores={currentVm?.cores || 2}
                memoryMb={currentVm?.memoryMb || 2048}
              />

              {/* Extra RDP & Host Details */}
              <div className="pt-2 flex items-center justify-between gap-3 flex-wrap border-t border-[#1e2a44]/60 text-xs">
                <div className="flex items-center gap-2 text-[#8a99ad]">
                  <Globe className="w-4 h-4 text-[#2f8bff]" />
                  <span>Ingress Domain:</span>
                  <span className="font-mono text-white text-[11px]">
                    {data.ingressHost || window.location.host}
                  </span>
                </div>

                <a
                  href="/api/v1/rdp-download"
                  download
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#070b14] hover:bg-[#1e2a44] text-[#8a99ad] hover:text-white border border-[#1e2a44] hover:border-[#2f8bff] font-medium transition-colors"
                >
                  <Download className="w-3.5 h-3.5 text-[#2f8bff]" />
                  Tải file cấu hình RDP (.rdp)
                </a>
              </div>
            </div>
          )}
        </section>

        {/* Real VM Live Framebuffer Display & Quick Input */}
        <VmDisplayViewer
          vmId={data?.vmId}
          vmName={currentVm?.name || data?.osName}
          osId={data?.osId}
          status={data?.status}
          lifecycleState={data?.lifecycleState}
          statusMessage={data?.statusMessage}
        />

        {/* File Upload & Execution Manager (2 Modes: Upload to Folder & Auto-Install .exe) */}
        <FileUploadManager vmId={data?.vmId} />

        {/* Real Cloud Web Terminal / Interactive Shell */}
        <CloudWebTerminal />

        {/* Upgraded Server Logs Terminal (Section X) */}
        <ServerLogsTerminal />

        {/* Modal for Creating VM */}
        <CreateVmModal
          isOpen={isCreateModalOpen}
          onClose={() => setIsCreateModalOpen(false)}
          proxyon={proxyon}
          osList={osList}
          initialOs={selectedOsFilter}
          initialNetworkConfig={preCreateIpConfig}
          onVmCreated={() => {
            setProvisionError(null);
            fetchVms();
            fetchConnection();
            fetchIpPoolPreview();
          }}
        />

        {/* Unified IP Configuration & Non-Destructive VM IP Lifecycle Modal */}
        {!isProxyLocked && (
          <IpConfigurationModal
            isOpen={isIpConfigModalOpen}
            onClose={() => setIsIpConfigModalOpen(false)}
            proxyon={proxyon}
            vmId={ipConfigModeTarget === 'active_vm' && data?.hasMachine !== false ? data?.vmId : null}
            vmName={currentVm?.name || data?.osName}
            currentAssignment={ipConfigModeTarget === 'active_vm' ? data?.networkAssignment : null}
            hasNetworkBackup={Boolean(data?.hasNetworkBackup)}
            preCreateConfig={preCreateIpConfig}
            onApplyPreCreateConfig={(cfg) => {
              setPreCreateIpConfig(cfg);
              setProvisionError(null);
              void fetchIpPoolPreview();
            }}
            onVmNetworkUpdated={async () => {
              await Promise.all([fetchConnection(), fetchVms(), fetchIpPoolPreview()]);
            }}
          />
        )}

        {/* Modal for Windows App Troubleshooting */}
        <WindowsAppTroubleshootModal
          isOpen={isTroubleshootModalOpen}
          onClose={() => setIsTroubleshootModalOpen(false)}
          publicIp={data?.ipAddress || ''}
          port={data?.port || 3389}
        />

        {/* Minimal Footer */}
        <footer className="pt-4 text-center text-xs text-[#8a99ad]/70">
          <p>© {new Date().getFullYear()} Moon Studio. All rights reserved.</p>
        </footer>
      </div>
    </main>
  );
}
