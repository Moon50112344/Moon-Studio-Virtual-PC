import net from 'node:net';

/**
 * Masks any sensitive IP (Host Management IP, Host Egress IP) in `A.B.xx.xx` format
 * while leaving loopback (`127.0.0.1`, `::1`) and isolated VM private subnet (`10.200.x.x`) intact.
 */
export function isPrivateVmSubnetIp(ip: string): boolean {
  return /^10\.200\.\d{1,3}\.\d{1,3}$/.test(ip.trim());
}

export function maskIpAddress(ip: string | null | undefined): string {
  if (!ip || typeof ip !== 'string') return '--';
  const trimmed = ip.trim();
  if (!trimmed) return '--';
  if (/xx\.xx/i.test(trimmed)) return trimmed;
  if (trimmed === '127.0.0.1' || trimmed === '::1' || isPrivateVmSubnetIp(trimmed)) {
    return trimmed;
  }

  const v4 = trimmed.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    return `${v4[1]}.${v4[2]}.xx.xx`;
  }

  if (net.isIPv6(trimmed) || trimmed.includes(':')) {
    const clean = trimmed.replace(/^\[|\]$/g, '');
    const parts = clean.split(':').filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}:xx:xx`;
    }
    return 'xxxx:xxxx';
  }

  return 'xx.xx.xx.xx';
}

export function sanitizeTextWithSensitiveIps(text: string, sensitiveIps: Iterable<string>): string {
  if (!text || typeof text !== 'string') return text;
  let out = text;
  for (const rawIp of sensitiveIps) {
    if (!rawIp) continue;
    const ip = rawIp.trim();
    if (!ip || ip === '127.0.0.1' || ip === '::1' || isPrivateVmSubnetIp(ip)) continue;
    const masked = maskIpAddress(ip);
    if (out.includes(ip)) {
      out = out.split(ip).join(masked);
    }
  }
  return out;
}
