import http from 'node:http';
import express from 'express';
import path from 'node:path';
import { apiRouter } from './src/server/api';
import { vmManager } from './src/server/vmManager';
import { hypervisor } from './src/server/hypervisor';
import { attachNovncWsUpgrade } from './src/server/novncWsProxy';
import { vncDesktopService } from './src/server/vncService';

async function main() {
  vncDesktopService.configureXfceDesktopEnvironment(true);
  await vmManager.initialize();
  await vncDesktopService.ensureDebianVncDesktop();

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  app.use('/vendor/novnc', express.static(path.resolve('public/vendor/novnc')));
  app.get('/novnc.html', (_req, res) => res.sendFile(path.resolve('public/novnc.html')));

  const srv = http.createServer(app);
  attachNovncWsUpgrade(srv, async (vmId) => {
    const proc = hypervisor.getVmProcess(vmId);
    if (proc && proc.vncPort) {
      return { vmId, host: '127.0.0.1', port: proc.vncPort };
    }
    const vm = vmManager.getVm(vmId);
    if (vm && vm.osId === 'debian-12' && vm.status !== 'Stopped' && vm.status !== 'Failed') {
      const st = await vncDesktopService.ensureDebianVncDesktop();
      if (st.running) return { vmId, host: st.host, port: st.port };
    }
    return null;
  });

  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as any).port;
  console.log('TEST_PORT=' + port);
  await new Promise((r) => setTimeout(r, 40000));
  srv.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
