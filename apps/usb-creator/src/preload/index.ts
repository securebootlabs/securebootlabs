import { contextBridge, ipcRenderer } from 'electron';

import type {
  CreationDryRunRequest,
  CreationDryRunResult,
  CreationWriteProgress,
  CreationWriteRequest,
  CreationWriteResult,
  IsoImage,
  ImageExtractionProgress,
  ImageLibraryEntry,
  RestoreUsbRequest,
  RestoreUsbResult,
  UsbDevice,
  VerifyUsbProgress,
  VerifyUsbRequest,
  VerifyUsbResult,
  TrustedDownloadProgress,
  TrustedDownloadRequest,
  DiagnosticsCleanupResult,
  DiagnosticsSnapshot,
  GrubThemeInspection,
  GrubThemeInstallRequest,
  GrubThemeInstallResult,
  GrubBootloaderInstallRequest,
  GrubBootloaderPrepareRequest,
  MultiBootAddRequest,
  MultiBootAddResult,
  MultiBootInspection,
  MultiBootRepairRequest,
  MultiBootProgress,
  GrubBootloaderInstallResult,
  TrustedDownloadResult,
  TrustedPublisher,
  ApplicationUpdatePreferences,
  ApplicationUpdateStatus
  , VentoyAddRequest, VentoyAddResult, VentoyBulkAddRequest, VentoyBulkCandidate, VentoyInspection, VentoyInstallRequest, VentoyInstallResult, VentoyRemoveRequest, VentoyVerificationResult
} from '@securebootlabs/api';

const secureBootLabsApi = {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome
  },
  windowControls: {
    minimize: (): void => { ipcRenderer.send('window-controls:minimize'); },
    toggleMaximize: (): void => { ipcRenderer.send('window-controls:toggle-maximize'); },
    close: (): void => { ipcRenderer.send('window-controls:close'); },
    setOperationActive: (active: boolean): void => { ipcRenderer.send('window-controls:set-operation-active', active); },
    onMaximizedChanged: (listener: (maximized: boolean) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, maximized: boolean): void => { listener(maximized); };
      ipcRenderer.on('window-controls:maximized-changed', handler);
      return () => ipcRenderer.removeListener('window-controls:maximized-changed', handler);
    }
  },
  diagnostics: {
    snapshot: (): Promise<DiagnosticsSnapshot> => ipcRenderer.invoke('diagnostics:snapshot'),
    cleanup: (): Promise<DiagnosticsCleanupResult> => ipcRenderer.invoke('diagnostics:cleanup'),
    exportReport: (report: string): Promise<boolean> => ipcRenderer.invoke('diagnostics:export', report)
  },
  applicationUpdates: {
    status: (): Promise<ApplicationUpdateStatus> => ipcRenderer.invoke('application-update:status'),
    setPreferences: (preferences: ApplicationUpdatePreferences): Promise<ApplicationUpdateStatus> => ipcRenderer.invoke('application-update:preferences', preferences),
    check: (): Promise<ApplicationUpdateStatus> => ipcRenderer.invoke('application-update:check'),
    download: (): Promise<ApplicationUpdateStatus> => ipcRenderer.invoke('application-update:download'),
    install: (): Promise<void> => ipcRenderer.invoke('application-update:install'),
    onStatus: (listener: (status: ApplicationUpdateStatus) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, status: ApplicationUpdateStatus): void => { listener(status); };
      ipcRenderer.on('application-update:status', handler);
      return () => ipcRenderer.removeListener('application-update:status', handler);
    }
  },
  grubTheme: {
    inspect: (targetDeviceId: string): Promise<GrubThemeInspection> => ipcRenderer.invoke('grub-theme:inspect', targetDeviceId),
    install: (request: GrubThemeInstallRequest): Promise<GrubThemeInstallResult> => ipcRenderer.invoke('grub-theme:install', request),
    installBootloader: (request: GrubBootloaderInstallRequest): Promise<GrubBootloaderInstallResult> => ipcRenderer.invoke('grub-theme:install-bootloader', request),
    prepareAndInstallBootloader: (request: GrubBootloaderPrepareRequest): Promise<GrubBootloaderInstallResult> => ipcRenderer.invoke('grub-theme:prepare-bootloader', request)
  },
  multiboot: {
    inspect: (targetDeviceId: string): Promise<MultiBootInspection> => ipcRenderer.invoke('multiboot:inspect', targetDeviceId),
    add: (request: MultiBootAddRequest): Promise<MultiBootAddResult> => ipcRenderer.invoke('multiboot:add', request),
    repair: (request: MultiBootRepairRequest): Promise<MultiBootInspection> => ipcRenderer.invoke('multiboot:repair', request),
    onProgress: (listener: (progress: MultiBootProgress) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: MultiBootProgress): void => { listener(progress); };
      ipcRenderer.on('multiboot:progress', handler);
      return () => ipcRenderer.removeListener('multiboot:progress', handler);
    }
  },
  ventoy: { install: (request: VentoyInstallRequest): Promise<VentoyInstallResult> => ipcRenderer.invoke('ventoy:install', request), inspect: (id: string): Promise<VentoyInspection> => ipcRenderer.invoke('ventoy:inspect', id), verify: (id: string): Promise<VentoyVerificationResult> => ipcRenderer.invoke('ventoy:verify', id), scanDesktop: (): Promise<readonly VentoyBulkCandidate[]> => ipcRenderer.invoke('ventoy:scan-desktop'), bulkAdd: (request: VentoyBulkAddRequest): Promise<void> => ipcRenderer.invoke('ventoy:bulk-add', request), add: (request: VentoyAddRequest): Promise<VentoyAddResult> => ipcRenderer.invoke('ventoy:add', request), remove: (request: VentoyRemoveRequest): Promise<void> => ipcRenderer.invoke('ventoy:remove', request), cancel: (): Promise<void> => ipcRenderer.invoke('ventoy:cancel') },
  devices: {
    list: (): Promise<readonly UsbDevice[]> => ipcRenderer.invoke('usb-devices:list'),
    eject: (deviceId: string): Promise<void> => ipcRenderer.invoke('usb-devices:eject', deviceId)
  },
  isoImages: {
    select: (): Promise<IsoImage | null> => ipcRenderer.invoke('iso-images:select'),
    cancelExtraction: (): Promise<void> => ipcRenderer.invoke('iso-images:cancel-extraction'),
    onExtractionProgress: (listener: (progress: ImageExtractionProgress) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: ImageExtractionProgress): void => {
        listener(progress);
      };
      ipcRenderer.on('iso-images:extraction-progress', handler);
      return () => ipcRenderer.removeListener('iso-images:extraction-progress', handler);
    }
  },
  creationPlan: {
    dryRun: (request: CreationDryRunRequest): Promise<CreationDryRunResult> =>
      ipcRenderer.invoke('creation-plan:dry-run', request)
  },
  creationWrite: {
    start: (request: CreationWriteRequest): Promise<CreationWriteResult> =>
      ipcRenderer.invoke('creation-write:start', request),
    cancel: (): Promise<void> => ipcRenderer.invoke('creation-write:cancel'),
    onProgress: (listener: (progress: CreationWriteProgress) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: CreationWriteProgress): void => {
        listener(progress);
      };

      ipcRenderer.on('creation-write:progress', handler);

      return () => {
        ipcRenderer.removeListener('creation-write:progress', handler);
      };
    }
  },
  restoreUsb: {
    start: (request: RestoreUsbRequest): Promise<RestoreUsbResult> => ipcRenderer.invoke('restore-usb:start', request)
  },
  verifyUsb: {
    start: (request: VerifyUsbRequest): Promise<VerifyUsbResult> => ipcRenderer.invoke('verify-usb:start', request),
    cancel: (): Promise<void> => ipcRenderer.invoke('verify-usb:cancel'),
    onProgress: (listener: (progress: VerifyUsbProgress) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: VerifyUsbProgress): void => { listener(progress); };
      ipcRenderer.on('verify-usb:progress', handler);
      return () => ipcRenderer.removeListener('verify-usb:progress', handler);
    }
  },
  imageLibrary: {
    list: (): Promise<readonly ImageLibraryEntry[]> => ipcRenderer.invoke('image-library:list'),
    addSelected: (): Promise<ImageLibraryEntry> => ipcRenderer.invoke('image-library:add-selected'),
    select: (id: string): Promise<IsoImage> => ipcRenderer.invoke('image-library:select', id),
    reverify: (id: string): Promise<ImageLibraryEntry> => ipcRenderer.invoke('image-library:reverify', id),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('image-library:remove', id)
  },
  trustedDownloads: {
    publishers: (): Promise<readonly TrustedPublisher[]> => ipcRenderer.invoke('trusted-downloads:publishers'),
    start: (request: TrustedDownloadRequest): Promise<TrustedDownloadResult | null> => ipcRenderer.invoke('trusted-downloads:start', request),
    cancel: (): Promise<void> => ipcRenderer.invoke('trusted-downloads:cancel'),
    onProgress: (listener: (progress: TrustedDownloadProgress) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: TrustedDownloadProgress): void => { listener(progress); };
      ipcRenderer.on('trusted-downloads:progress', handler);
      return () => ipcRenderer.removeListener('trusted-downloads:progress', handler);
    }
  }
} as const;

contextBridge.exposeInMainWorld('secureBootLabs', secureBootLabsApi);
