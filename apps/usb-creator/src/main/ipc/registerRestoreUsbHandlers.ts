import { ipcMain } from 'electron';

import type { RestoreUsbRequest } from '@securebootlabs/api';

import type { RestoreUsbService } from '../services/restore/RestoreUsbService.js';

export function registerRestoreUsbHandlers(service: RestoreUsbService): void {
  ipcMain.handle('restore-usb:start', (_event, request: RestoreUsbRequest) => service.restore(request));
}
