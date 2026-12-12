import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { apiRouter } from './src/server/api';
import { vmManager } from './src/server/vmManager';
import { hypervisor } from './src/server/hypervisor';
import { attachNovncWsUpgrade } from './src/server/novncWsProxy';
import { vncDesktopService } from './src/server/vncService';
import { serverLogger } from './src/server/logger';
import { getBotApiSecret } from './src/server/botAuth';
import './src/server/credentialPolicy';

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const isProd = process.env.NODE_ENV === 'production';

  // Ensure Bot-to-API shared secret is provisioned on startup
  getBotApiSecret();

  app.use(express.json());
  app.use((err: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({
        success: false,
        code: 'INVALID_JSON',
        error: 'Malformed JSON request body.',
      });
    }
    return next(err);
  });

  // Mount API endpoints
  app.use('/api/v1', apiRouter);

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'Moon Studio Cloud Windows',
      version: 'BETA',
      timestamp: new Date().toISOString(),
    });
  });

  // Initialize VM manager & infrastructure in background
  vmManager.initialize().catch((err) => {
    serverLogger.error('Server', `Initialization error: ${err}`);
  });

  // Ensure IPv6-to-IPv4 bridge is ready for XRDP Windows 7 connections
  const { vncBridgeManager } = await import('./src/server/vncBridge');
  vncBridgeManager.ensureBridge(5991).catch((err) => {
    serverLogger.warn('Server', `VNC bridge initialization notice: ${err}`);
  });

  // Ensure real TigerVNC + XFCE4 graphical desktop is ready for browser noVNC
  vncDesktopService.ensureDebianVncDesktop().catch((err) => {
    serverLogger.warn('noVNC', `TigerVNC startup notice: ${err}`);
  });

  // Start real-time RDP session & event monitor
  const { rdpSessionMonitor } = await import('./src/server/rdpSessionMonitor');
  rdpSessionMonitor.start();

  // Serve real @novnc/novnc ESM library assets directly in both dev and prod
  const novncVendorDir = path.resolve(process.cwd(), isProd ? 'dist/vendor/novnc' : 'public/vendor/novnc');
  const novncVendorFallback = path.resolve(process.cwd(), 'public/vendor/novnc');
  app.use('/vendor/novnc', express.static(fs.existsSync(novncVendorDir) ? novncVendorDir : novncVendorFallback));

  // Explicit standalone noVNC console route (HTTPS port 3000, zero external TCP port needed)
  app.get('/novnc.html', (_req, res, next) => {
    const prodFile = path.resolve(process.cwd(), 'dist', 'novnc.html');
    const pubFile = path.resolve(process.cwd(), 'public', 'novnc.html');
    const targetFile = isProd && fs.existsSync(prodFile) ? prodFile : pubFile;
    if (fs.existsSync(targetFile)) {
      return res.sendFile(targetFile);
    }
    return next();
  });

  // Mount Vite or static dist
  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const httpServer = http.createServer(app);
  attachNovncWsUpgrade(httpServer, async (vmId) => {
    const proc = hypervisor.getVmProcess(vmId);
    if (proc && proc.vncPort) {
      return {
        vmId,
        host: '127.0.0.1',
        port: proc.vncPort,
      };
    }

    const vm = vmManager.getVm(vmId);
    if (vm && vm.osId === 'debian-12' && vm.status !== 'Stopped' && vm.status !== 'Failed') {
      const vncStatus = await vncDesktopService.ensureDebianVncDesktop();
      if (vncStatus.running) {
        return {
          vmId,
          host: vncStatus.host,
          port: vncStatus.port,
        };
      }
    }

    return null;
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    serverLogger.info('Server', `Moon Studio Cloud Windows server listening on 0.0.0.0:${PORT}`);
    console.log(`Moon Studio Cloud Windows (BETA) active on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
