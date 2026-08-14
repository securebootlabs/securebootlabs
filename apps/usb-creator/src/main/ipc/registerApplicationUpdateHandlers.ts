import { ipcMain } from 'electron';

import type { ApplicationUpdatePreferences } from '@securebootlabs/api';

import type { ApplicationUpdateService } from '../services/updates/ApplicationUpdateService.js';

export function registerApplicationUpdateHandlers(service: ApplicationUpdateService): void {
  ipcMain.handle('application-update:status', () => service.getStatus());
  ipcMain.handle('application-update:preferences', (_event, preferences: ApplicationUpdatePreferences) => service.setPreferences(preferences));
  ipcMain.handle('application-update:check', () => service.check());
  ipcMain.handle('application-update:download', () => service.download());
  ipcMain.handle('application-update:install', () => { service.install(); });
}
