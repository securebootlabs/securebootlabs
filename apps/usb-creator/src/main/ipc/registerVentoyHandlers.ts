import { ipcMain } from 'electron';

import type { VentoyAddRequest, VentoyBulkAddRequest, VentoyInstallRequest, VentoyRemoveRequest } from '@securebootlabs/api';

import type { VentoyService } from '../services/ventoy/VentoyService.js';

export function registerVentoyHandlers(service: VentoyService): void {
  ipcMain.handle('ventoy:install', (_event, request: VentoyInstallRequest) => service.install(request));
  ipcMain.handle('ventoy:inspect', (_event, id: string) => service.inspect(id));
  ipcMain.handle('ventoy:verify', (_event, id: string) => service.verify(id));
  ipcMain.handle('ventoy:scan-desktop', () => service.scanDesktopIsoFolder());
  ipcMain.handle('ventoy:add', (event, request: VentoyAddRequest) => service.add(request, (progress) => {
    event.sender.send('multiboot:progress', progress);
  }));
  ipcMain.handle('ventoy:bulk-add', (event, request: VentoyBulkAddRequest) => service.bulkAdd(request, (progress) => {
    event.sender.send('multiboot:progress', progress);
  }));
  ipcMain.handle('ventoy:remove', (_event, request: VentoyRemoveRequest) => service.remove(request));
  ipcMain.handle('ventoy:cancel', () => {
    service.cancel();
  });
}
