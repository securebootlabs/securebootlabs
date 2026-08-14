import { ipcMain } from 'electron';
import type { VerifyUsbRequest } from '@securebootlabs/api';
import type { VerifyUsbService } from '../services/verification/VerifyUsbService.js';

export function registerVerifyUsbHandlers(service: VerifyUsbService): void {
  ipcMain.handle('verify-usb:start', (event, request: VerifyUsbRequest) =>
    service.verify(request, (progress) => {
      event.sender.send('verify-usb:progress', progress);
    })
  );
  ipcMain.handle('verify-usb:cancel', () => {
    service.cancel();
  });
}
