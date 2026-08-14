import { ipcMain } from 'electron';

import type { CreationWriteRequest } from '@securebootlabs/api';

import type { CreationWriteService } from '../services/creation/CreationWriteService.js';

export function registerCreationWriteHandlers(service: CreationWriteService): void {
  ipcMain.handle('creation-write:start', (event, request: CreationWriteRequest) =>
    service.write(request, (progress) => {
      event.sender.send('creation-write:progress', progress);
    })
  );
  ipcMain.handle('creation-write:cancel', () => {
    service.cancel();
  });
}
