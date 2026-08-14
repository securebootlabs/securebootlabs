import { ipcMain } from 'electron';

import type { GrubBootloaderInstallRequest, GrubBootloaderPrepareRequest, GrubThemeInstallRequest } from '@securebootlabs/api';

import type { GrubThemeInstallerService } from '../services/grub/GrubThemeInstallerService.js';

export function registerGrubThemeHandlers(service: GrubThemeInstallerService): void {
  ipcMain.handle('grub-theme:inspect', (_event, targetDeviceId: string) => service.inspect(targetDeviceId));
  ipcMain.handle('grub-theme:install', (_event, request: GrubThemeInstallRequest) => service.install(request));
  ipcMain.handle('grub-theme:install-bootloader', (_event, request: GrubBootloaderInstallRequest) => service.installBootloader(request));
  ipcMain.handle('grub-theme:prepare-bootloader', (_event, request: GrubBootloaderPrepareRequest) => service.prepareAndInstallBootloader(request));
}
