import { BrowserWindow, ipcMain } from 'electron';
import type { TrustedDownloadRequest } from '@securebootlabs/api';
import { trustedPublishers, type TrustedDownloadService } from '../services/library/TrustedDownloadService.js';

export function registerTrustedDownloadHandlers(service: TrustedDownloadService): void {
  ipcMain.handle('trusted-downloads:publishers', () => trustedPublishers);
  ipcMain.handle('trusted-downloads:start', (event, request: TrustedDownloadRequest) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (parent === null) throw new Error('Unable to determine the download window.');
    return service.download(parent, request, (progress) => { event.sender.send('trusted-downloads:progress', progress); });
  });
  ipcMain.handle('trusted-downloads:cancel', () => { service.cancel(); });
}
