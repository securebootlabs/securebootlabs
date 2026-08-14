/**
 * Shared, dependency-free contracts for SecureBootLabs applications.
 * Hardware and filesystem operations remain in platform-specific services.
 */
export interface ApplicationMetadata {
  readonly name: string;
  readonly version: string;
}

export type UsbFilesystem = 'exFAT' | 'FAT32' | 'NTFS';

export type UsbPartitionScheme = 'GPT' | 'MBR';

/**
 * A read-only description of a removable USB device.
 *
 * Disk paths, raw handles, and write capabilities are deliberately excluded
 * from this renderer-safe contract.
 */
export interface UsbDevice {
  readonly id: string;
  readonly displayName: string;
  readonly manufacturer: string | null;
  readonly capacityBytes: number;
  readonly filesystem: UsbFilesystem | null;
  readonly partitionScheme: UsbPartitionScheme | null;
  readonly isBootable: boolean;
}

export type BootImageFormat = 'iso' | 'raw-image' | 'compressed-raw-image';

export type BootMode = 'UEFI' | 'Legacy BIOS';
export type BootArchitecture = 'x86_64' | 'x86' | 'ARM64' | 'unknown';
export type SecureBootAssessment = 'likely-supported' | 'not-detected' | 'unknown';

export interface BootImageCompatibility {
  readonly imageType: 'hybrid-iso' | 'optical-iso' | 'raw-disk-image' | 'unknown';
  readonly bootModes: readonly BootMode[];
  readonly architecture: BootArchitecture;
  readonly secureBoot: SecureBootAssessment;
  readonly isWindowsInstaller: boolean;
  readonly summary: string;
  readonly warnings: readonly string[];
}

/**
 * Renderer-safe metadata for a boot image selected through the native dialog.
 * The filesystem path intentionally remains in the main process.
 */
export interface IsoImage {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly format: BootImageFormat;
  /** Original compressed download metadata when an .img.gz was automatically extracted. */
  readonly sourceFileName?: string;
  readonly sourceSha256?: string;
  readonly compatibility?: BootImageCompatibility;
}

export interface ImageExtractionProgress {
  readonly bytesProcessed: number;
  readonly totalBytes: number;
}

export type ImageLibraryStatus = 'verified' | 'changed' | 'missing';

export interface ImageLibraryEntry {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly format: BootImageFormat;
  readonly compatibility: BootImageCompatibility;
  readonly addedAt: string;
  readonly lastVerifiedAt: string;
  readonly status: ImageLibraryStatus;
}

export type TrustedPublisherId = 'batocera' | 'ubuntu' | 'fedora';

export interface TrustedPublisher {
  readonly id: TrustedPublisherId;
  readonly name: string;
  readonly allowedHosts: readonly string[];
  readonly downloadPage: string;
}

export interface TrustedDownloadRequest {
  readonly publisherId: TrustedPublisherId;
  readonly url: string;
  readonly expectedSha256: string;
}

export interface TrustedDownloadProgress {
  readonly bytesReceived: number;
  readonly totalBytes: number | null;
}

export interface TrustedDownloadResult {
  readonly fileName: string;
  readonly sha256: string;
  readonly libraryEntry: ImageLibraryEntry;
}

/** Input accepted by the main-process, read-only creation-plan dry run. */
export interface CreationDryRunRequest {
  readonly targetDeviceId: string;
  readonly expectedSha256: string;
}

/** A renderer-safe record of a passed dry run. No disk operation occurred. */
export interface CreationDryRunResult {
  readonly imageFileName: string;
  readonly imageSizeBytes: number;
  readonly targetDisplayName: string;
  readonly targetCapacityBytes: number;
  readonly checks: readonly string[];
}

export interface CreationWriteRequest {
  readonly targetDeviceId: string;
  readonly expectedSha256: string;
  readonly finalConfirmation: string;
}

export type CreationWritePhase = 'verifying' | 'preparing' | 'checking-system-space' | 'copying' | 'converting-installer' | 'splitting-installer' | 'writing' | 'verifying-write' | 'verifying-installer' | 'complete';

export interface CreationWriteProgress {
  readonly phase: CreationWritePhase;
  readonly bytesProcessed: number;
  readonly totalBytes: number;
}

export interface CreationWriteResult {
  readonly imageFileName: string;
  readonly targetDisplayName: string;
  readonly bytesWritten: number;
  readonly verifiedSha256: string;
  readonly verificationKind: 'byte-for-byte' | 'windows-installer-structure';
}

/** Input for restoring an imaged USB disk to a single general-purpose volume. */
export interface RestoreUsbRequest {
  readonly targetDeviceId: string;
  readonly finalConfirmation: string;
}

export interface RestoreUsbResult {
  readonly targetDisplayName: string;
  readonly filesystem: 'exFAT';
}

export interface VerifyUsbRequest {
  readonly targetDeviceId: string;
}

export type VerifyUsbPhase = 'verifying-image' | 'verifying-usb' | 'complete';

export interface VerifyUsbProgress {
  readonly phase: VerifyUsbPhase;
  readonly bytesProcessed: number;
  readonly totalBytes: number;
}

export interface VerifyUsbResult {
  readonly imageFileName: string;
  readonly targetDisplayName: string;
  readonly imageSha256: string;
  readonly usbSha256: string;
  readonly matches: boolean;
  readonly bytesVerified: number;
}

export interface DiagnosticsSnapshot {
  readonly appVersion: string;
  readonly platform: string;
  readonly architecture: string;
  readonly bundledComponents: readonly {
    readonly name: string;
    readonly version: string;
    readonly license: string;
  }[];
  readonly temporaryVolume: string;
  readonly temporaryFreeBytes: number;
  readonly staleTemporaryItems: number;
  readonly staleTemporaryBytes: number;
}

export interface DiagnosticsCleanupResult {
  readonly removedItems: number;
  readonly removedBytes: number;
}

export type UpdateChannel = 'stable' | 'beta' | 'alpha';

export type ApplicationUpdatePhase =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

/** Renderer-safe state for BootForge's signed application updater. */
export interface ApplicationUpdateStatus {
  readonly phase: ApplicationUpdatePhase;
  readonly currentVersion: string;
  readonly availableVersion: string | null;
  readonly releaseName: string | null;
  readonly releaseNotes: string | null;
  readonly percent: number | null;
  readonly transferredBytes: number | null;
  readonly totalBytes: number | null;
  readonly bytesPerSecond: number | null;
  readonly error: string | null;
}

export interface ApplicationUpdatePreferences {
  readonly automaticallyCheck: boolean;
  readonly channel: UpdateChannel;
}

export interface GrubThemeInspection {
  readonly detected: boolean;
  readonly volumeLabel: string | null;
  readonly filesystem: string | null;
  readonly configurationLocation: string | null;
  readonly alreadyInstalled: boolean;
  readonly canInstallBootloader: boolean;
  readonly canPrepareBootloader: boolean;
  readonly bootloaderInstallReason: string | null;
}

export interface GrubThemeInstallRequest {
  readonly targetDeviceId: string;
  readonly finalConfirmation: string;
}

export interface GrubThemeInstallResult {
  readonly targetDisplayName: string;
  readonly configurationLocation: string;
  readonly backupCreated: boolean;
  readonly updatedExistingInstall: boolean;
}

export interface GrubBootloaderInstallRequest {
  readonly targetDeviceId: string;
  readonly finalConfirmation: string;
}

export interface GrubBootloaderPrepareRequest {
  readonly targetDeviceId: string;
  readonly finalConfirmation: string;
}

export interface GrubBootloaderInstallResult {
  readonly targetDisplayName: string;
  readonly configurationLocation: string;
  readonly previousBootloaderBackedUp: boolean;
}

export interface MultiBootInspection {
  readonly ready: boolean;
  readonly dataVolumeLabel: string | null;
  readonly dataFilesystem: string | null;
  readonly freeBytes: number | null;
  readonly entries: readonly MultiBootEntry[];
  readonly reason: string | null;
}

export interface MultiBootEntry {
  readonly id: string;
  readonly label: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly bootProfile: 'casper' | 'debian-live' | 'archiso' | 'grub-config' | 'grub2-config';
}

export interface MultiBootAddRequest {
  readonly targetDeviceId: string;
  readonly label: string;
  readonly finalConfirmation: string;
}

export interface MultiBootAddResult {
  readonly targetDisplayName: string;
  readonly entry: MultiBootEntry;
}

export interface MultiBootRepairRequest {
  readonly targetDeviceId: string;
}

export type MultiBootPhase = 'copying-iso' | 'updating-menu' | 'repairing-menu' | 'complete';

export interface MultiBootProgress {
  readonly phase: MultiBootPhase;
  readonly bytesProcessed: number;
  readonly totalBytes: number;
}

/** Destructive installation of the Ventoy Multi-Boot runtime. */
export interface VentoyInstallRequest {
  readonly targetDeviceId: string;
  readonly finalConfirmation: string;
}

export interface VentoyInstallResult {
  readonly targetDisplayName: string;
  readonly dataFilesystem: string;
  readonly themeInstalled: boolean;
}

export interface VentoyCatalogEntry { readonly fileName: string; readonly sizeBytes: number; readonly category: 'Windows' | 'Recovery' | 'Security' | 'Linux' | 'Other'; }
export interface VentoyInspection { readonly ready: boolean; readonly dataFilesystem: string | null; readonly freeBytes: number | null; readonly entries: readonly VentoyCatalogEntry[]; }
export interface VentoyAddRequest { readonly targetDeviceId: string; readonly finalConfirmation: string; }
export interface VentoyAddResult { readonly targetDisplayName: string; readonly fileName: string; }
export interface VentoyRemoveRequest { readonly targetDeviceId: string; readonly fileName: string; readonly finalConfirmation: string; }
export interface VentoyBulkCandidate { readonly fileName: string; readonly sizeBytes: number; readonly sourcePath: string; }
export interface VentoyBulkAddRequest { readonly targetDeviceId: string; readonly fileNames: readonly string[]; readonly finalConfirmation: string; }
export interface VentoyVerificationEntry { readonly fileName: string; readonly usbSha256: string; readonly sourceSha256: string | null; readonly status: 'verified' | 'mismatch' | 'source-missing'; }
export interface VentoyVerificationResult { readonly targetDisplayName: string; readonly entries: readonly VentoyVerificationEntry[]; }
