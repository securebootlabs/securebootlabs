/// <reference types="vite/client" />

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

declare global {
  interface Window {
    secureBootLabs: {
      platform: string;
      versions: {
        electron: string;
        node: string;
        chrome: string;
      };
    windowControls: {
      minimize: () => void;
      toggleMaximize: () => void;
      close: () => void;
      setOperationActive: (active: boolean) => void;
      onMaximizedChanged: (listener: (maximized: boolean) => void) => () => void;
    };
    diagnostics: {
      snapshot: () => Promise<DiagnosticsSnapshot>;
      cleanup: () => Promise<DiagnosticsCleanupResult>;
      exportReport: (report: string) => Promise<boolean>;
    };
    applicationUpdates: {
      status: () => Promise<ApplicationUpdateStatus>;
      setPreferences: (preferences: ApplicationUpdatePreferences) => Promise<ApplicationUpdateStatus>;
      check: () => Promise<ApplicationUpdateStatus>;
      download: () => Promise<ApplicationUpdateStatus>;
      install: () => Promise<void>;
      onStatus: (listener: (status: ApplicationUpdateStatus) => void) => () => void;
    };
    grubTheme: {
      inspect: (targetDeviceId: string) => Promise<GrubThemeInspection>;
      install: (request: GrubThemeInstallRequest) => Promise<GrubThemeInstallResult>;
      installBootloader: (request: GrubBootloaderInstallRequest) => Promise<GrubBootloaderInstallResult>;
      prepareAndInstallBootloader: (request: GrubBootloaderPrepareRequest) => Promise<GrubBootloaderInstallResult>;
    };
    multiboot: {
      inspect: (targetDeviceId: string) => Promise<MultiBootInspection>;
      add: (request: MultiBootAddRequest) => Promise<MultiBootAddResult>;
      repair: (request: MultiBootRepairRequest) => Promise<MultiBootInspection>;
      onProgress: (listener: (progress: MultiBootProgress) => void) => () => void;
    };
    ventoy: { install: (request: VentoyInstallRequest) => Promise<VentoyInstallResult>; inspect: (id: string) => Promise<VentoyInspection>; verify: (id: string) => Promise<VentoyVerificationResult>; scanDesktop: () => Promise<readonly VentoyBulkCandidate[]>; bulkAdd: (request: VentoyBulkAddRequest) => Promise<void>; add: (request: VentoyAddRequest) => Promise<VentoyAddResult>; remove: (request: VentoyRemoveRequest) => Promise<void>; cancel: () => Promise<void>; };
    devices: {
      list: () => Promise<readonly UsbDevice[]>;
      eject: (deviceId: string) => Promise<void>;
    };
    isoImages: {
      select: () => Promise<IsoImage | null>;
      cancelExtraction: () => Promise<void>;
      onExtractionProgress: (listener: (progress: ImageExtractionProgress) => void) => () => void;
    };
    creationPlan: {
      dryRun: (request: CreationDryRunRequest) => Promise<CreationDryRunResult>;
    };
    creationWrite: {
      start: (request: CreationWriteRequest) => Promise<CreationWriteResult>;
      cancel: () => Promise<void>;
      onProgress: (listener: (progress: CreationWriteProgress) => void) => () => void;
    };
    restoreUsb: {
      start: (request: RestoreUsbRequest) => Promise<RestoreUsbResult>;
    };
    verifyUsb: {
      start: (request: VerifyUsbRequest) => Promise<VerifyUsbResult>;
      cancel: () => Promise<void>;
      onProgress: (listener: (progress: VerifyUsbProgress) => void) => () => void;
    };
    imageLibrary: {
      list: () => Promise<readonly ImageLibraryEntry[]>;
      addSelected: () => Promise<ImageLibraryEntry>;
      select: (id: string) => Promise<IsoImage>;
      reverify: (id: string) => Promise<ImageLibraryEntry>;
      remove: (id: string) => Promise<void>;
    };
    trustedDownloads: {
      publishers: () => Promise<readonly TrustedPublisher[]>;
      start: (request: TrustedDownloadRequest) => Promise<TrustedDownloadResult | null>;
      cancel: () => Promise<void>;
      onProgress: (listener: (progress: TrustedDownloadProgress) => void) => () => void;
    };
    };
  }
}

export {};
