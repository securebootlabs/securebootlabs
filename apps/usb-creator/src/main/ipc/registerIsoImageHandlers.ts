import { BrowserWindow, ipcMain } from 'electron';

import type { IsoImageService } from '../services/iso/IsoImageService.js';

export function registerIsoImageHandlers(isoImageService: IsoImageService): void {
  ipcMain.handle('iso-images:select', async (event) => {
    const parentWindow = BrowserWindow.fromWebContents(event.sender);

    if (parentWindow === null) {
      throw new Error('Unable to determine the window that requested ISO selection.');
    }

    return isoImageService.selectImage(parentWindow, (progress) => {
      event.sender.send('iso-images:extraction-progress', progress);
    });
  });
  ipcMain.handle('iso-images:cancel-extraction', () => {
    isoImageService.cancelExtraction();
  });
}
