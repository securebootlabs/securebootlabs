import { ipcMain } from 'electron';

import type { MultiBootAddRequest, MultiBootRepairRequest } from '@securebootlabs/api';

import type { MultiBootService } from '../services/grub/MultiBootService.js';

export function registerMultiBootHandlers(service: MultiBootService): void {
  ipcMain.handle('multiboot:inspect', (_event, targetDeviceId: string) => service.inspect(targetDeviceId));
  ipcMain.handle('multiboot:add', (event, request: MultiBootAddRequest) => service.add(request, (progress) => { event.sender.send('multiboot:progress', progress); }));
  ipcMain.handle('multiboot:repair', (event, request: MultiBootRepairRequest) => service.repair(request.targetDeviceId, (progress) => { event.sender.send('multiboot:progress', progress); }));
}
