import { app, BrowserWindow, dialog, shell } from 'electron';
import { join } from 'node:path';

import { is } from '@electron-toolkit/utils';

import { registerUsbDeviceHandlers } from './ipc/registerUsbDeviceHandlers.js';
import { registerIsoImageHandlers } from './ipc/registerIsoImageHandlers.js';
import { registerCreationDryRunHandlers } from './ipc/registerCreationDryRunHandlers.js';
import { registerCreationWriteHandlers } from './ipc/registerCreationWriteHandlers.js';
import { registerRestoreUsbHandlers } from './ipc/registerRestoreUsbHandlers.js';
import { registerVerifyUsbHandlers } from './ipc/registerVerifyUsbHandlers.js';
import { registerImageLibraryHandlers } from './ipc/registerImageLibraryHandlers.js';
import { registerTrustedDownloadHandlers } from './ipc/registerTrustedDownloadHandlers.js';
import { attachWindowStateEvents, isWindowOperationActive, registerWindowControlHandlers } from './ipc/registerWindowControlHandlers.js';
import { registerDiagnosticsHandlers } from './ipc/registerDiagnosticsHandlers.js';
import { registerGrubThemeHandlers } from './ipc/registerGrubThemeHandlers.js';
import { CreationDryRunService } from './services/creation/CreationDryRunService.js';
import { CreationWriteService } from './services/creation/CreationWriteService.js';
import { IsoImageService } from './services/iso/IsoImageService.js';
import { RestoreUsbService } from './services/restore/RestoreUsbService.js';
import { WindowsUsbDeviceService } from './services/usb/WindowsUsbDeviceService.js';
import { VerifyUsbService } from './services/verification/VerifyUsbService.js';
import { ImageLibraryService } from './services/library/ImageLibraryService.js';
import { TrustedDownloadService } from './services/library/TrustedDownloadService.js';
import { GrubThemeInstallerService } from './services/grub/GrubThemeInstallerService.js';
import { MultiBootService } from './services/grub/MultiBootService.js';
import { registerMultiBootHandlers } from './ipc/registerMultiBootHandlers.js';
import { registerVentoyHandlers } from './ipc/registerVentoyHandlers.js';
import { VentoyService } from './services/ventoy/VentoyService.js';
import { registerApplicationUpdateHandlers } from './ipc/registerApplicationUpdateHandlers.js';
import { ApplicationUpdateService } from './services/updates/ApplicationUpdateService.js';

const applicationUrl = process.env['ELECTRON_RENDERER_URL'];
const resourceRoot = app.isPackaged ? join(process.resourcesPath, 'resources') : join(process.cwd(), 'resources');
const applicationIcon = join(resourceRoot, 'securebootlabs.ico');

function isAllowedNavigation(url: string): boolean {
  return applicationUrl !== undefined && url.startsWith(applicationUrl);
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    backgroundColor: '#030711',
    title: 'BootForge',
    icon: applicationIcon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  attachWindowStateEvents(window);

  window.on('close', (event) => {
    if (!isWindowOperationActive(window)) return;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      buttons: ['Keep BootForge open', 'Close anyway'],
      defaultId: 0,
      cancelId: 0,
      title: 'An operation is still running',
      message: 'BootForge is still working with an image or USB drive.',
      detail: 'Closing now may leave a download, verification, or USB operation incomplete.'
    });
    if (choice === 0) event.preventDefault();
  });

  window.on('ready-to-show', () => {
    window.show();
  });

  window.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('https://') || details.url.startsWith('http://')) {
      void shell.openExternal(details.url);
    }

    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault();
    }
  });

  if (is.dev && applicationUrl !== undefined) {
    void window.loadURL(applicationUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return window;
}

void app.whenReady().then(() => {
  const isoImageService = new IsoImageService();
  const usbDeviceService = new WindowsUsbDeviceService();
  const imageLibraryService = new ImageLibraryService(join(app.getPath('userData'), 'image-library.json'), isoImageService);
  const applicationUpdateService = new ApplicationUpdateService(() =>
    BrowserWindow.getAllWindows().some((window) => isWindowOperationActive(window))
  );

  registerIsoImageHandlers(isoImageService);
  registerUsbDeviceHandlers(usbDeviceService);
  registerCreationDryRunHandlers(new CreationDryRunService(isoImageService, usbDeviceService));
  registerCreationWriteHandlers(new CreationWriteService(isoImageService, usbDeviceService));
  registerRestoreUsbHandlers(new RestoreUsbService(usbDeviceService));
  registerVerifyUsbHandlers(new VerifyUsbService(isoImageService, usbDeviceService));
  registerImageLibraryHandlers(imageLibraryService);
  registerTrustedDownloadHandlers(new TrustedDownloadService(isoImageService, imageLibraryService));
  registerWindowControlHandlers();
  registerApplicationUpdateHandlers(applicationUpdateService);
  registerDiagnosticsHandlers();
  registerGrubThemeHandlers(new GrubThemeInstallerService(
    usbDeviceService,
    join(resourceRoot, 'sblgrub'),
    join(resourceRoot, 'grub-uefi', 'BOOTX64.EFI'),
    join(resourceRoot, 'grub-uefi', 'x86_64-efi')
  ));
  registerMultiBootHandlers(new MultiBootService(
    usbDeviceService,
    isoImageService,
    join(resourceRoot, 'grub-uefi', 'x86_64-efi')
  ));
  registerVentoyHandlers(new VentoyService(usbDeviceService, isoImageService, join(resourceRoot, 'third-party', 'ventoy', 'ventoy-1.1.12'), join(resourceRoot, 'sblgrub'), app.getPath('desktop')));
  app.once('before-quit', () => {
    void isoImageService.dispose();
    applicationUpdateService.dispose();
  });
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
