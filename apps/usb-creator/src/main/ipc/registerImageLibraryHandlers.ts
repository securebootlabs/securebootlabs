import { ipcMain } from 'electron';

import type { ImageLibraryService } from '../services/library/ImageLibraryService.js';

export function registerImageLibraryHandlers(service: ImageLibraryService): void {
  ipcMain.handle('image-library:list', () => service.list());
  ipcMain.handle('image-library:add-selected', () => service.addSelected());
  ipcMain.handle('image-library:select', (event, id: string) => service.select(id, (progress) => {
    event.sender.send('iso-images:extraction-progress', progress);
  }));
  ipcMain.handle('image-library:reverify', (_event, id: string) => service.reverify(id));
  ipcMain.handle('image-library:remove', (_event, id: string) => service.remove(id));
}
