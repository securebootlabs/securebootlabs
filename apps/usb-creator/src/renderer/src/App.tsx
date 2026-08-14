import { useCallback, useEffect, useState } from 'react';

import type {
  CreationDryRunResult,
  CreationWriteProgress,
  CreationWriteResult,
  ImageExtractionProgress,
  ImageLibraryEntry,
  IsoImage,
  RestoreUsbResult,
  UsbDevice,
  VerifyUsbProgress,
  VerifyUsbResult,
  DiagnosticsSnapshot,
  GrubBootloaderInstallResult,
  MultiBootInspection,
  MultiBootProgress,
  GrubThemeInspection,
  GrubThemeInstallResult,
  TrustedDownloadProgress,
  TrustedPublisher,
  ApplicationUpdateStatus,
  UpdateChannel
  , VentoyBulkCandidate, VentoyInspection, VentoyVerificationResult
} from '@securebootlabs/api';

type ActivityStatus = 'running' | 'success' | 'failed' | 'cancelled';

interface ActivityEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly category: 'image' | 'write' | 'verify' | 'restore' | 'download' | 'boot-test' | 'theme' | 'update';
  readonly title: string;
  readonly detail: string;
  readonly status: ActivityStatus;
}

interface BootForgeSettings {
  readonly motion: 'full' | 'reduced';
  readonly historyLimit: 25 | 50 | 100;
  readonly safetyAcknowledged: boolean;
  readonly automaticallyCheckUpdates: boolean;
  readonly updateChannel: UpdateChannel;
}

const activityStorageKey = 'bootforge.activity-history.v1';
const settingsStorageKey = 'bootforge.settings.v1';

function loadSettings(): BootForgeSettings {
  try {
    const value = JSON.parse(localStorage.getItem(settingsStorageKey) ?? '{}') as Partial<BootForgeSettings>;
    return {
      motion: value.motion === 'reduced' ? 'reduced' : 'full',
      historyLimit: value.historyLimit === 25 || value.historyLimit === 50 ? value.historyLimit : 100,
      safetyAcknowledged: value.safetyAcknowledged === true,
      automaticallyCheckUpdates: value.automaticallyCheckUpdates !== false,
      updateChannel: value.updateChannel === 'stable' || value.updateChannel === 'beta' ? value.updateChannel : 'alpha'
    };
  } catch {
    return { motion: 'full', historyLimit: 100, safetyAcknowledged: false, automaticallyCheckUpdates: true, updateChannel: 'alpha' };
  }
}

function loadActivityHistory(): readonly ActivityEntry[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(activityStorageKey) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is ActivityEntry => {
      if (typeof entry !== 'object' || entry === null) return false;
      const candidate = entry as Partial<ActivityEntry>;
      return typeof candidate.id === 'string' && typeof candidate.timestamp === 'string' &&
        typeof candidate.title === 'string' && typeof candidate.detail === 'string' &&
        ['running', 'success', 'failed', 'cancelled'].includes(candidate.status ?? '');
    }).slice(0, 100).map((entry) => entry.status === 'running'
      ? { ...entry, status: 'cancelled' as const, detail: `${entry.detail} BootForge closed before a final result was recorded.` }
      : entry);
  } catch {
    return [];
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** unitIndex;
  const maximumFractionDigits = value >= 100 || unitIndex === 0 ? 0 : value >= 10 ? 1 : 2;

  return `${value.toLocaleString('en-US', { maximumFractionDigits })} ${units[unitIndex] ?? 'B'}`;
}

function getSafeErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

function normalizeConfirmation(value: string): string {
  return value.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function describeUpdateStatus(status: ApplicationUpdateStatus | null): string {
  if (status === null) return 'Loading update service...';
  switch (status.phase) {
    case 'unsupported': return 'Update checks run in installed BootForge builds.';
    case 'idle': return 'Ready to check for updates.';
    case 'checking': return 'Checking SecureBootLabs releases...';
    case 'available': return `BootForge ${status.availableVersion ?? 'update'} is available.`;
    case 'not-available': return 'BootForge is up to date.';
    case 'downloading': return `Downloading update${status.percent === null ? '...' : ` — ${status.percent.toFixed(1)}%`}`;
    case 'downloaded': return `BootForge ${status.availableVersion ?? 'update'} is ready to install.`;
    case 'error': return 'The last update action did not complete.';
  }
}

const workflowLabels = {
  create: 'Create USB',
  library: 'Image Library',
  verify: 'Verify USB',
  restore: 'Restore USB',
  activity: 'Activity Center',
  settings: 'Settings & Diagnostics',
  grubTheme: 'GRUB Theme',
  multiboot: 'Multi-Boot'
} as const;

const workflowDescriptions: Record<keyof typeof workflowLabels, string> = {
  create: 'Inspect an image and safely build boot media',
  library: 'Manage verified images and trusted downloads',
  verify: 'Compare existing media without changing it',
  restore: 'Return a USB drive to everyday storage',
  activity: 'Review operations, results, and diagnostics',
  settings: 'Preferences, health checks, and support reports',
  grubTheme: 'Install SBL styling on existing GRUB USB media',
  multiboot: 'Add compatible Linux ISO files to the SBL GRUB menu'
};

export function App(): React.JSX.Element {
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);
  const [activeTab, setActiveTab] = useState<keyof typeof workflowLabels>('create');
  const [isWorkflowMenuOpen, setIsWorkflowMenuOpen] = useState(false);
  const [devices, setDevices] = useState<readonly UsbDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [isoImage, setIsoImage] = useState<IsoImage | null>(null);
  const [expectedChecksum, setExpectedChecksum] = useState('');
  const [targetConfirmation, setTargetConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSelectingIso, setIsSelectingIso] = useState(false);
  const [extractionProgress, setExtractionProgress] = useState<ImageExtractionProgress | null>(null);
  const [isoError, setIsoError] = useState<string | null>(null);
  const [dryRunResult, setDryRunResult] = useState<CreationDryRunResult | null>(null);
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  const [isRunningDryRun, setIsRunningDryRun] = useState(false);
  const [finalConfirmation, setFinalConfirmation] = useState('');
  const [writeProgress, setWriteProgress] = useState<CreationWriteProgress | null>(null);
  const [writeResult, setWriteResult] = useState<CreationWriteResult | null>(null);
  const [bootTestStatus, setBootTestStatus] = useState<'later' | 'passed' | 'failed' | null>(null);
  const [readinessMessage, setReadinessMessage] = useState<string | null>(null);
  const [isEjecting, setIsEjecting] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [isWriting, setIsWriting] = useState(false);
  const [restoreConfirmation, setRestoreConfirmation] = useState('');
  const [restoreResult, setRestoreResult] = useState<RestoreUsbResult | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [verifyProgress, setVerifyProgress] = useState<VerifyUsbProgress | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyUsbResult | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [isVerifyingUsb, setIsVerifyingUsb] = useState(false);
  const [libraryEntries, setLibraryEntries] = useState<readonly ImageLibraryEntry[]>([]);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [isLibraryBusy, setIsLibraryBusy] = useState(false);
  const [publishers, setPublishers] = useState<readonly TrustedPublisher[]>([]);
  const [downloadPublisherId, setDownloadPublisherId] = useState<'batocera' | 'ubuntu' | 'fedora'>('batocera');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [downloadChecksum, setDownloadChecksum] = useState('');
  const [downloadProgress, setDownloadProgress] = useState<TrustedDownloadProgress | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [grubInspection, setGrubInspection] = useState<GrubThemeInspection | null>(null);
  const [grubInstallResult, setGrubInstallResult] = useState<GrubThemeInstallResult | null>(null);
  const [grubBootloaderResult, setGrubBootloaderResult] = useState<GrubBootloaderInstallResult | null>(null);
  const [grubThemeError, setGrubThemeError] = useState<string | null>(null);
  const [grubConfirmation, setGrubConfirmation] = useState('');
  const [isGrubThemeBusy, setIsGrubThemeBusy] = useState(false);
  const [multiBootInspection, setMultiBootInspection] = useState<MultiBootInspection | null>(null);
  const [multiBootLabel, setMultiBootLabel] = useState('');
  const [multiBootConfirmation, setMultiBootConfirmation] = useState('');
  const [multiBootError, setMultiBootError] = useState<string | null>(null);
  const [isMultiBootBusy, setIsMultiBootBusy] = useState(false);
  const [multiBootProgress, setMultiBootProgress] = useState<MultiBootProgress | null>(null);
  const [ventoyInspection, setVentoyInspection] = useState<VentoyInspection | null>(null);
  const [ventoyRemoveName, setVentoyRemoveName] = useState<string | null>(null);
  const [ventoyRemoveConfirmation, setVentoyRemoveConfirmation] = useState('');
  const [ventoyDesktopCandidates, setVentoyDesktopCandidates] = useState<readonly VentoyBulkCandidate[] | null>(null);
  const [ventoyBulkSelected, setVentoyBulkSelected] = useState<readonly string[]>([]);
  const [ventoyBulkConfirmation, setVentoyBulkConfirmation] = useState('');
  const [ventoyVerification, setVentoyVerification] = useState<VentoyVerificationResult | null>(null);
  const [ventoyConfirmation, setVentoyConfirmation] = useState('');
  const [settings, setSettings] = useState<BootForgeSettings>(loadSettings);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsSnapshot | null>(null);
  const [diagnosticsMessage, setDiagnosticsMessage] = useState<string | null>(null);
  const [isDiagnosticsBusy, setIsDiagnosticsBusy] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<ApplicationUpdateStatus | null>(null);
  const [isUpdateActionBusy, setIsUpdateActionBusy] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [activityEntries, setActivityEntries] = useState<readonly ActivityEntry[]>(loadActivityHistory);

  const beginActivity = useCallback((category: ActivityEntry['category'], title: string, detail: string): string => {
    const id = crypto.randomUUID();
    const entry: ActivityEntry = { id, timestamp: new Date().toISOString(), category, title, detail, status: 'running' };
    setActivityEntries((entries) => [entry, ...entries].slice(0, settings.historyLimit));
    return id;
  }, [settings.historyLimit]);

  const finishActivity = useCallback((id: string, status: Exclude<ActivityStatus, 'running'>, detail: string): void => {
    setActivityEntries((entries) => entries.map((entry) => entry.id === id ? { ...entry, status, detail } : entry));
  }, []);

  useEffect(() => {
    try { localStorage.setItem(activityStorageKey, JSON.stringify(activityEntries)); } catch { /* History is non-critical. */ }
  }, [activityEntries]);

  useEffect(() => {
    document.documentElement.dataset.motion = settings.motion;
    try { localStorage.setItem(settingsStorageKey, JSON.stringify(settings)); } catch { /* Settings fall back to defaults. */ }
    setActivityEntries((entries) => entries.slice(0, settings.historyLimit));
  }, [settings]);

  useEffect(() => {
    setGrubInspection(null);
    setGrubInstallResult(null);
    setGrubBootloaderResult(null);
    setGrubThemeError(null);
    setGrubConfirmation('');
    setMultiBootInspection(null);
    setMultiBootLabel('');
    setMultiBootConfirmation('');
    setMultiBootError(null);
  }, [selectedDeviceId]);

  const loadDiagnostics = useCallback(async (): Promise<void> => {
    setIsDiagnosticsBusy(true);
    setDiagnosticsMessage(null);
    try { setDiagnostics(await window.secureBootLabs.diagnostics.snapshot()); }
    catch (error) { setDiagnosticsMessage(getSafeErrorMessage(error, 'BootForge could not read diagnostics.')); }
    finally { setIsDiagnosticsBusy(false); }
  }, []);

  const cleanDiagnostics = useCallback(async (): Promise<void> => {
    setIsDiagnosticsBusy(true);
    setDiagnosticsMessage(null);
    try {
      const result = await window.secureBootLabs.diagnostics.cleanup();
      setDiagnosticsMessage(`Removed ${result.removedItems.toLocaleString('en-US')} stale item${result.removedItems === 1 ? '' : 's'} (${formatBytes(result.removedBytes)}).`);
      setDiagnostics(await window.secureBootLabs.diagnostics.snapshot());
    } catch (error) { setDiagnosticsMessage(getSafeErrorMessage(error, 'BootForge could not clean temporary files.')); }
    finally { setIsDiagnosticsBusy(false); }
  }, []);

  const exportDiagnostics = useCallback(async (): Promise<void> => {
    setIsDiagnosticsBusy(true);
    setDiagnosticsMessage(null);
    try {
      const current = diagnostics ?? await window.secureBootLabs.diagnostics.snapshot();
      const report = JSON.stringify({
        generatedAt: new Date().toISOString(),
        application: current,
        runtime: { ...window.secureBootLabs.versions },
        settings,
        detectedUsbDrives: devices.map((device) => ({
          displayName: device.displayName,
          manufacturer: device.manufacturer,
          capacityBytes: device.capacityBytes,
          filesystem: device.filesystem,
          partitionScheme: device.partitionScheme,
          isBootable: device.isBootable
        })),
        recentProblems: activityEntries.filter((entry) => entry.status === 'failed').slice(0, 20).map(({ timestamp, category, title, detail }) => ({ timestamp, category, title, detail }))
      }, null, 2);
      const saved = await window.secureBootLabs.diagnostics.exportReport(report);
      setDiagnosticsMessage(saved ? 'Diagnostic report exported.' : 'Diagnostic export was cancelled.');
    } catch (error) { setDiagnosticsMessage(getSafeErrorMessage(error, 'BootForge could not export diagnostics.')); }
    finally { setIsDiagnosticsBusy(false); }
  }, [activityEntries, devices, diagnostics, settings]);

  const loadDevices = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    setError(null);

    try {
      const detectedDevices = await window.secureBootLabs.devices.list();

      setDevices(detectedDevices);
      setSelectedDeviceId((currentSelection) =>
        detectedDevices.some((device) => device.id === currentSelection) ? currentSelection : null
      );
    } catch {
      setError('Unable to read connected USB devices. No changes were made to any drive.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  useEffect(() => window.secureBootLabs.creationWrite.onProgress(setWriteProgress), []);
  useEffect(() => window.secureBootLabs.isoImages.onExtractionProgress(setExtractionProgress), []);
  useEffect(() => window.secureBootLabs.verifyUsb.onProgress(setVerifyProgress), []);
  useEffect(() => window.secureBootLabs.trustedDownloads.onProgress(setDownloadProgress), []);
  useEffect(() => window.secureBootLabs.multiboot.onProgress(setMultiBootProgress), []);
  useEffect(() => { void window.secureBootLabs.trustedDownloads.publishers().then(setPublishers); }, []);
  useEffect(() => window.secureBootLabs.windowControls.onMaximizedChanged(setIsWindowMaximized), []);
  useEffect(() => window.secureBootLabs.applicationUpdates.onStatus(setUpdateStatus), []);

  useEffect(() => {
    let active = true;
    void window.secureBootLabs.applicationUpdates.setPreferences({
      automaticallyCheck: settings.automaticallyCheckUpdates,
      channel: settings.updateChannel
    }).then((status) => { if (active) setUpdateStatus(status); }).catch((error: unknown) => {
      if (active) setUpdateMessage(getSafeErrorMessage(error, 'BootForge could not configure application updates.'));
    });
    return () => { active = false; };
  }, [settings.automaticallyCheckUpdates, settings.updateChannel]);

  const hasActiveOperation = isSelectingIso || isWriting || isRestoring || isVerifyingUsb || isLibraryBusy || isDownloading || isGrubThemeBusy || isMultiBootBusy;
  useEffect(() => {
    window.secureBootLabs.windowControls.setOperationActive(hasActiveOperation);
    return () => { window.secureBootLabs.windowControls.setOperationActive(false); };
  }, [hasActiveOperation]);

  const checkForApplicationUpdate = useCallback(async (): Promise<void> => {
    setIsUpdateActionBusy(true);
    setUpdateMessage(null);
    try { setUpdateStatus(await window.secureBootLabs.applicationUpdates.check()); }
    catch (error) { setUpdateMessage(getSafeErrorMessage(error, 'BootForge could not check for updates.')); }
    finally { setIsUpdateActionBusy(false); }
  }, []);

  const downloadApplicationUpdate = useCallback(async (): Promise<void> => {
    const activityId = beginActivity('update', 'Download BootForge update', updateStatus?.availableVersion ?? 'Latest release');
    setIsUpdateActionBusy(true);
    setUpdateMessage(null);
    try {
      const status = await window.secureBootLabs.applicationUpdates.download();
      setUpdateStatus(status);
      finishActivity(activityId, status.phase === 'downloaded' ? 'success' : 'failed', status.phase === 'downloaded' ? `BootForge ${status.availableVersion ?? ''} is ready to install.` : status.error ?? 'The update was not downloaded.');
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not download the update.');
      setUpdateMessage(message);
      finishActivity(activityId, 'failed', message);
    } finally { setIsUpdateActionBusy(false); }
  }, [beginActivity, finishActivity, updateStatus?.availableVersion]);

  const installApplicationUpdate = useCallback(async (): Promise<void> => {
    setIsUpdateActionBusy(true);
    setUpdateMessage(null);
    try { await window.secureBootLabs.applicationUpdates.install(); }
    catch (error) {
      setUpdateMessage(getSafeErrorMessage(error, 'BootForge could not install the update.'));
      setIsUpdateActionBusy(false);
    }
  }, []);

  const loadLibrary = useCallback(async (): Promise<void> => {
    try {
      setLibraryEntries(await window.secureBootLabs.imageLibrary.list());
    } catch {
      setLibraryError('BootForge could not read the local image library.');
    }
  }, []);

  useEffect(() => { void loadLibrary(); }, [loadLibrary]);

  useEffect(() => {
    if (!isWorkflowMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setIsWorkflowMenuOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [isWorkflowMenuOpen]);

  const selectIsoImage = useCallback(async (): Promise<void> => {
    const activityId = beginActivity('image', 'Inspect boot image', 'Waiting for an image selection.');
    setIsSelectingIso(true);
    setIsoError(null);
    setExtractionProgress(null);

    try {
      const selectedImage = await window.secureBootLabs.isoImages.select();

      if (selectedImage !== null) {
        setIsoImage(selectedImage);
        setDryRunResult(null);
        setDryRunError(null);
        setExpectedChecksum('');
        setBootTestStatus(null);
        finishActivity(activityId, 'success', `${selectedImage.fileName} inspected and hashed.`);
      } else {
        finishActivity(activityId, 'cancelled', 'Image selection was cancelled.');
      }
    } catch (error) {
      setIsoImage(null);
      setDryRunResult(null);
      const message = getSafeErrorMessage(error, 'Unable to inspect or extract the selected boot image.');
      setIsoError(message);
      finishActivity(activityId, message.toLowerCase().includes('cancel') ? 'cancelled' : 'failed', message);
    } finally {
      setIsSelectingIso(false);
      setExtractionProgress(null);
    }
  }, [beginActivity, finishActivity]);

  const selectedDevice = devices.find((device) => device.id === selectedDeviceId) ?? null;
  const grubThemePhrase = selectedDevice === null ? '' : `INSTALL THEME ${selectedDevice.displayName}`;
  const grubBootloaderPhrase = selectedDevice === null ? '' : `INSTALL GRUB ${selectedDevice.displayName}`;
  const grubPreparePhrase = selectedDevice === null ? '' : `ERASE AND INSTALL GRUB ${selectedDevice.displayName}`;
  const grubConfirmationPhrase = grubInspection?.canPrepareBootloader === true ? grubPreparePhrase : grubInspection?.detected === false ? grubBootloaderPhrase : grubThemePhrase;
  const grubThemeConfirmed = selectedDevice !== null && normalizeConfirmation(grubConfirmation) === normalizeConfirmation(grubConfirmationPhrase);

  const inspectGrubTheme = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    setIsGrubThemeBusy(true); setGrubThemeError(null); setGrubInstallResult(null); setGrubBootloaderResult(null);
    try { setGrubInspection(await window.secureBootLabs.grubTheme.inspect(selectedDevice.id)); }
    catch (error) { setGrubInspection(null); setGrubThemeError(getSafeErrorMessage(error, 'BootForge could not inspect this USB for GRUB.')); }
    finally { setIsGrubThemeBusy(false); }
  }, [selectedDevice]);

  const installGrubTheme = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    const activityId = beginActivity('theme', 'Install SecureBootLabs GRUB theme', selectedDevice.displayName);
    setIsGrubThemeBusy(true); setGrubThemeError(null); setGrubInstallResult(null);
    try {
      const result = await window.secureBootLabs.grubTheme.install({ targetDeviceId: selectedDevice.id, finalConfirmation: grubConfirmation });
      setGrubInstallResult(result); setGrubConfirmation('');
      setGrubInspection(await window.secureBootLabs.grubTheme.inspect(selectedDevice.id));
      finishActivity(activityId, 'success', `${result.updatedExistingInstall ? 'Updated' : 'Installed'} the SBL GRUB theme on ${result.targetDisplayName}.`);
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not install the GRUB theme.');
      setGrubThemeError(message); finishActivity(activityId, 'failed', message);
    } finally { setIsGrubThemeBusy(false); }
  }, [beginActivity, finishActivity, grubConfirmation, selectedDevice]);

  const installGrubBootloader = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    const activityId = beginActivity('theme', 'Install GRUB and SecureBootLabs theme', selectedDevice.displayName);
    setIsGrubThemeBusy(true); setGrubThemeError(null); setGrubBootloaderResult(null);
    try {
      const result = await window.secureBootLabs.grubTheme.installBootloader({ targetDeviceId: selectedDevice.id, finalConfirmation: grubConfirmation });
      setGrubBootloaderResult(result); setGrubConfirmation('');
      setGrubInspection(await window.secureBootLabs.grubTheme.inspect(selectedDevice.id));
      finishActivity(activityId, 'success', `Installed UEFI GRUB and the SBL theme on ${result.targetDisplayName}.`);
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not install GRUB on this USB.');
      setGrubThemeError(message); finishActivity(activityId, 'failed', message);
    } finally { setIsGrubThemeBusy(false); }
  }, [beginActivity, finishActivity, grubConfirmation, selectedDevice]);

  const prepareGrubBootloader = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    const activityId = beginActivity('theme', 'Prepare USB and install GRUB', selectedDevice.displayName);
    setIsGrubThemeBusy(true); setGrubThemeError(null); setGrubBootloaderResult(null);
    try {
      const result = await window.secureBootLabs.grubTheme.prepareAndInstallBootloader({ targetDeviceId: selectedDevice.id, finalConfirmation: grubConfirmation });
      setGrubBootloaderResult(result); setGrubConfirmation('');
      setGrubInspection(await window.secureBootLabs.grubTheme.inspect(selectedDevice.id));
      finishActivity(activityId, 'success', `Prepared ${result.targetDisplayName} and installed UEFI GRUB with the SBL theme.`);
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not prepare this USB for GRUB.');
      setGrubThemeError(message); finishActivity(activityId, 'failed', message);
    } finally { setIsGrubThemeBusy(false); }
  }, [beginActivity, finishActivity, grubConfirmation, selectedDevice]);

  const inspectMultiBoot = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    setIsMultiBootBusy(true); setMultiBootError(null); setMultiBootProgress(null);
    try {
      const ventoy = await window.secureBootLabs.ventoy.inspect(selectedDevice.id);
      setVentoyInspection(ventoy);
      if (ventoy.ready) setMultiBootInspection({ ready: true, dataVolumeLabel: 'Ventoy', dataFilesystem: ventoy.dataFilesystem, freeBytes: ventoy.freeBytes, entries: ventoy.entries.map((entry) => ({ id: entry.fileName, label: entry.fileName, fileName: entry.fileName, sizeBytes: entry.sizeBytes, bootProfile: 'casper' })), reason: null });
      else setMultiBootInspection(await window.secureBootLabs.multiboot.inspect(selectedDevice.id));
    }
    catch (error) { setMultiBootError(getSafeErrorMessage(error, 'BootForge could not inspect the Multi-Boot layout.')); }
    finally { setIsMultiBootBusy(false); }
  }, [selectedDevice]);

  const addMultiBootIso = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    const activityId = beginActivity('image', 'Add ISO to Multi-Boot', selectedDevice.displayName);
    setIsMultiBootBusy(true); setMultiBootError(null); setMultiBootProgress({ phase: 'copying-iso', bytesProcessed: 0, totalBytes: isoImage?.sizeBytes ?? 1 });
    let completed = false;
    try {
      const result = ventoyInspection?.ready
        ? await window.secureBootLabs.ventoy.add({ targetDeviceId: selectedDevice.id, finalConfirmation: multiBootConfirmation })
        : await window.secureBootLabs.multiboot.add({ targetDeviceId: selectedDevice.id, label: multiBootLabel, finalConfirmation: multiBootConfirmation });
      await inspectMultiBoot();
      setMultiBootConfirmation('');
      completed = true;
      finishActivity(activityId, 'success', `Added ${'entry' in result ? result.entry.label : result.fileName} to ${result.targetDisplayName}.`);
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not add this ISO to Multi-Boot.');
      setMultiBootError(message); finishActivity(activityId, message === 'Ventoy ISO copy was cancelled.' ? 'cancelled' : 'failed', message);
    } finally { setIsMultiBootBusy(false); if (!completed) setMultiBootProgress(null); }
  }, [beginActivity, finishActivity, inspectMultiBoot, isoImage, multiBootConfirmation, multiBootLabel, selectedDevice, ventoyInspection]);

  const repairMultiBootMenu = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    const activityId = beginActivity('theme', 'Repair Multi-Boot ISO menu', selectedDevice.displayName);
    setIsMultiBootBusy(true); setMultiBootError(null); setMultiBootProgress({ phase: 'repairing-menu', bytesProcessed: 0, totalBytes: 1 });
    let completed = false;
    try {
      setMultiBootInspection(await window.secureBootLabs.multiboot.repair({ targetDeviceId: selectedDevice.id }));
      completed = true;
      finishActivity(activityId, 'success', `Refreshed the BootForge ISO menu on ${selectedDevice.displayName}.`);
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not repair the Multi-Boot menu.');
      setMultiBootError(message); finishActivity(activityId, 'failed', message);
    } finally { setIsMultiBootBusy(false); if (!completed) setMultiBootProgress(null); }
  }, [beginActivity, finishActivity, selectedDevice]);
  const installVentoy = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    const activityId = beginActivity('theme', 'Install Ventoy Multi-Boot engine', selectedDevice.displayName);
    setIsMultiBootBusy(true); setMultiBootError(null);
    try {
      const result = await window.secureBootLabs.ventoy.install({ targetDeviceId: selectedDevice.id, finalConfirmation: ventoyConfirmation });
      setVentoyConfirmation('');
      const ventoy = await window.secureBootLabs.ventoy.inspect(selectedDevice.id);
      setVentoyInspection(ventoy);
      setMultiBootInspection(ventoy.ready ? { ready: true, dataVolumeLabel: 'BootForge', dataFilesystem: ventoy.dataFilesystem, freeBytes: ventoy.freeBytes, entries: ventoy.entries.map((entry) => ({ id: entry.fileName, label: entry.fileName, fileName: entry.fileName, sizeBytes: entry.sizeBytes, bootProfile: 'casper' })), reason: null } : null);
      finishActivity(activityId, 'success', `Installed Ventoy and the SecureBootLabs theme on ${result.targetDisplayName}.`);
    } catch (error) { const message = getSafeErrorMessage(error, 'BootForge could not install Ventoy.'); setMultiBootError(message); finishActivity(activityId, 'failed', message); }
    finally { setIsMultiBootBusy(false); }
  }, [beginActivity, finishActivity, selectedDevice, ventoyConfirmation]);
  const removeVentoyIso = useCallback(async (): Promise<void> => {
    if (selectedDevice === null || ventoyRemoveName === null) return;
    setIsMultiBootBusy(true);
    try { await window.secureBootLabs.ventoy.remove({ targetDeviceId: selectedDevice.id, fileName: ventoyRemoveName, finalConfirmation: ventoyRemoveConfirmation }); setVentoyRemoveName(null); setVentoyRemoveConfirmation(''); await inspectMultiBoot(); }
    catch (error) { setMultiBootError(getSafeErrorMessage(error, 'BootForge could not remove this ISO.')); }
    finally { setIsMultiBootBusy(false); }
  }, [inspectMultiBoot, selectedDevice, ventoyRemoveConfirmation, ventoyRemoveName]);
  const scanVentoyDesktop = useCallback(async (): Promise<void> => { try { const candidates=await window.secureBootLabs.ventoy.scanDesktop(); setVentoyDesktopCandidates(candidates); setVentoyBulkSelected(candidates.map(item=>item.fileName)); setVentoyBulkConfirmation(''); } catch (error) { setMultiBootError(getSafeErrorMessage(error, 'BootForge could not scan the Desktop ISO folder.')); } }, []);
  const bulkAddVentoy = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    const selected = ventoyDesktopCandidates?.filter((item) => ventoyBulkSelected.includes(item.fileName)) ?? [];
    const totalBytes = selected.reduce((sum, item) => sum + item.sizeBytes, 0);
    setIsMultiBootBusy(true);
    setMultiBootError(null);
    setMultiBootProgress({ phase: 'copying-iso', bytesProcessed: 0, totalBytes: Math.max(totalBytes, 1) });
    let completed = false;
    try {
      await window.secureBootLabs.ventoy.bulkAdd({ targetDeviceId: selectedDevice.id, fileNames: ventoyBulkSelected, finalConfirmation: ventoyBulkConfirmation });
      setVentoyBulkConfirmation('');
      await inspectMultiBoot();
      completed = true;
    } catch (error) {
      setMultiBootError(getSafeErrorMessage(error, 'BootForge could not add the selected images.'));
    } finally {
      setIsMultiBootBusy(false);
      if (!completed) setMultiBootProgress(null);
    }
  }, [inspectMultiBoot, selectedDevice, ventoyBulkConfirmation, ventoyBulkSelected, ventoyDesktopCandidates]);
  const cancelVentoyCopy = useCallback(async (): Promise<void> => {
    await window.secureBootLabs.ventoy.cancel();
  }, []);
  const verifyVentoyIsos = useCallback(async (): Promise<void> => { if(selectedDevice===null) return; setIsMultiBootBusy(true); try { setVentoyVerification(await window.secureBootLabs.ventoy.verify(selectedDevice.id)); } catch(error) { setMultiBootError(getSafeErrorMessage(error,'BootForge could not verify Ventoy images.')); } finally {setIsMultiBootBusy(false);} },[selectedDevice]);
  const normalizedExpectedChecksum = expectedChecksum.replaceAll(/\s/g, '').toLowerCase();
  const checksumMatches =
    isoImage !== null &&
    normalizedExpectedChecksum.length > 0 &&
    normalizedExpectedChecksum === (isoImage.sourceSha256 ?? isoImage.sha256);
  const isoFitsTarget =
    isoImage !== null &&
    selectedDevice !== null &&
    isoImage.format !== 'compressed-raw-image' &&
    isoImage.sizeBytes <= selectedDevice.capacityBytes;
  const targetIsConfirmed =
    selectedDevice !== null &&
    normalizeConfirmation(targetConfirmation) === normalizeConfirmation(selectedDevice.displayName);
  const isCreationPlanReady = checksumMatches && isoFitsTarget && targetIsConfirmed;
  const finalErasePhrase = selectedDevice === null ? '' : `ERASE ${selectedDevice.displayName}`;
  const isWriteReady =
    dryRunResult !== null &&
    normalizeConfirmation(finalConfirmation) === normalizeConfirmation(finalErasePhrase);
  const isRestoreReady =
    selectedDevice !== null &&
    normalizeConfirmation(restoreConfirmation) === normalizeConfirmation(selectedDevice.displayName);

  const runDryRun = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) {
      return;
    }

    setIsRunningDryRun(true);
    setDryRunError(null);
    setDryRunResult(null);

    try {
      const result = await window.secureBootLabs.creationPlan.dryRun({
        targetDeviceId: selectedDevice.id,
        expectedSha256: expectedChecksum
      });

      setDryRunResult(result);
    } catch {
      setDryRunError('Dry run could not verify the current plan. No changes were made to any drive.');
    } finally {
      setIsRunningDryRun(false);
    }
  }, [expectedChecksum, selectedDevice]);

  const startWriting = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) {
      return;
    }

    const activityId = beginActivity('write', 'Create bootable USB', `${isoImage?.fileName ?? 'Selected image'} → ${selectedDevice.displayName}`);
    setIsWriting(true);
    setWriteError(null);
    setWriteResult(null);
    setBootTestStatus(null);
    setReadinessMessage(null);
    setWriteProgress({ phase: 'verifying', bytesProcessed: 0, totalBytes: isoImage?.sizeBytes ?? 0 });

    try {
      const result = await window.secureBootLabs.creationWrite.start({
        targetDeviceId: selectedDevice.id,
        expectedSha256: expectedChecksum,
        finalConfirmation
      });

      setWriteResult(result);
      finishActivity(activityId, 'success', `${result.imageFileName} created and verified on ${result.targetDisplayName}.`);
    } catch (error) {
      const message = getSafeErrorMessage(
          error,
          'BootForge could not complete the USB write. The drive may contain a partial image and should not be used.'
      );
      setWriteError(message);
      finishActivity(activityId, message.toLowerCase().includes('cancel') ? 'cancelled' : 'failed', message);
    } finally {
      setIsWriting(false);
    }
  }, [beginActivity, expectedChecksum, finalConfirmation, finishActivity, isoImage?.fileName, isoImage?.sizeBytes, selectedDevice]);

  const cancelWriting = useCallback(async (): Promise<void> => {
    await window.secureBootLabs.creationWrite.cancel();
  }, []);

  const safelyEjectSelectedUsb = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) return;
    setIsEjecting(true);
    setReadinessMessage(null);
    try {
      await window.secureBootLabs.devices.eject(selectedDevice.id);
      setReadinessMessage('Windows has been asked to safely remove the USB. Wait for the device to disappear before unplugging it.');
    } catch (error) {
      setReadinessMessage(getSafeErrorMessage(error, 'Windows could not safely eject the USB.'));
    } finally {
      setIsEjecting(false);
    }
  }, [selectedDevice]);

  const recordBootTest = useCallback((status: 'later' | 'passed' | 'failed'): void => {
    if (writeResult === null) return;
    const activityId = beginActivity('boot-test', 'Hardware boot test', writeResult.targetDisplayName);
    const detail = status === 'passed'
      ? `${writeResult.targetDisplayName} successfully booted on physical hardware.`
      : status === 'failed'
        ? `${writeResult.targetDisplayName} did not boot successfully. Review firmware mode, Secure Boot, and image architecture.`
        : `Boot test for ${writeResult.targetDisplayName} was deferred.`;
    finishActivity(activityId, status === 'passed' ? 'success' : status === 'failed' ? 'failed' : 'cancelled', detail);
    setBootTestStatus(status);
  }, [beginActivity, finishActivity, writeResult]);

  const exportReadinessReport = useCallback(async (): Promise<void> => {
    if (writeResult === null) return;
    setReadinessMessage(null);
    try {
      const compatibility = isoImage?.compatibility;
      const report = JSON.stringify({
      reportType: 'BootForge boot-media readiness',
      generatedAt: new Date().toISOString(),
      image: { fileName: writeResult.imageFileName, sha256: writeResult.verifiedSha256 },
      target: writeResult.targetDisplayName,
      verification: writeResult.verificationKind,
      compatibility: compatibility === undefined ? null : {
        imageType: compatibility.imageType,
        bootModes: compatibility.bootModes,
        architecture: compatibility.architecture,
        secureBoot: compatibility.secureBoot,
        windowsInstaller: compatibility.isWindowsInstaller,
        warnings: compatibility.warnings
      },
      hardwareBootTest: bootTestStatus ?? 'not-recorded'
      }, null, 2);
      const saved = await window.secureBootLabs.diagnostics.exportReport(report);
      setReadinessMessage(saved ? 'Readiness report exported.' : 'Report export was cancelled.');
      if (saved) {
        const activityId = beginActivity('boot-test', 'Export readiness report', writeResult.targetDisplayName);
        finishActivity(activityId, 'success', 'Boot-media readiness report exported.');
      }
    } catch (error) { setReadinessMessage(getSafeErrorMessage(error, 'BootForge could not export the readiness report.')); }
  }, [beginActivity, bootTestStatus, finishActivity, isoImage?.compatibility, writeResult]);

  const restoreUsb = useCallback(async (): Promise<void> => {
    if (selectedDevice === null) {
      return;
    }

    const activityId = beginActivity('restore', 'Restore USB drive', selectedDevice.displayName);
    setIsRestoring(true);
    setRestoreError(null);
    setRestoreResult(null);

    try {
      const result = await window.secureBootLabs.restoreUsb.start({
        targetDeviceId: selectedDevice.id,
        finalConfirmation: `RESTORE ${restoreConfirmation}`
      });
      setRestoreResult(result);
      finishActivity(activityId, 'success', `${result.targetDisplayName} restored as ${result.filesystem}.`);
      setRestoreConfirmation('');
      await loadDevices();
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not safely restore the selected USB drive.');
      setRestoreError(message);
      finishActivity(activityId, message.toLowerCase().includes('cancel') ? 'cancelled' : 'failed', message);
    } finally {
      setIsRestoring(false);
    }
  }, [beginActivity, finishActivity, loadDevices, restoreConfirmation, selectedDevice]);

  const verifyUsb = useCallback(async (): Promise<void> => {
    if (selectedDevice === null || isoImage === null) return;
    const activityId = beginActivity('verify', 'Verify existing USB', `${selectedDevice.displayName} against ${isoImage.fileName}`);
    setIsVerifyingUsb(true);
    setVerifyError(null);
    setVerifyResult(null);
    setVerifyProgress({ phase: 'verifying-image', bytesProcessed: 0, totalBytes: isoImage.sizeBytes });
    try {
      const result = await window.secureBootLabs.verifyUsb.start({ targetDeviceId: selectedDevice.id });
      setVerifyResult(result);
      finishActivity(activityId, result.matches ? 'success' : 'failed', result.matches ? 'USB contents exactly match the selected image.' : 'USB digest differs from the selected image.');
    } catch (error) {
      const message = getSafeErrorMessage(error, 'BootForge could not verify the selected USB drive.');
      setVerifyError(message);
      finishActivity(activityId, message.toLowerCase().includes('cancel') ? 'cancelled' : 'failed', message);
    } finally {
      setIsVerifyingUsb(false);
    }
  }, [beginActivity, finishActivity, isoImage, selectedDevice]);

  const addSelectedToLibrary = useCallback(async (): Promise<void> => {
    setIsLibraryBusy(true); setLibraryError(null);
    try { await window.secureBootLabs.imageLibrary.addSelected(); await loadLibrary(); }
    catch (error) { setLibraryError(getSafeErrorMessage(error, 'Could not add the selected image to the library.')); }
    finally { setIsLibraryBusy(false); }
  }, [loadLibrary]);

  const useLibraryImage = useCallback(async (id: string): Promise<void> => {
    setIsLibraryBusy(true); setLibraryError(null); setExtractionProgress(null);
    try { setIsoImage(await window.secureBootLabs.imageLibrary.select(id)); setExpectedChecksum(''); setDryRunResult(null); setActiveTab('create'); }
    catch (error) { setLibraryError(getSafeErrorMessage(error, 'Could not load the library image.')); }
    finally { setIsLibraryBusy(false); setExtractionProgress(null); }
  }, []);

  const reverifyLibraryImage = useCallback(async (id: string): Promise<void> => {
    setIsLibraryBusy(true); setLibraryError(null);
    try { await window.secureBootLabs.imageLibrary.reverify(id); await loadLibrary(); }
    catch (error) { setLibraryError(getSafeErrorMessage(error, 'Could not reverify the library image.')); }
    finally { setIsLibraryBusy(false); }
  }, [loadLibrary]);

  const removeLibraryImage = useCallback(async (id: string): Promise<void> => {
    setIsLibraryBusy(true); setLibraryError(null);
    try { await window.secureBootLabs.imageLibrary.remove(id); await loadLibrary(); }
    catch (error) { setLibraryError(getSafeErrorMessage(error, 'Could not remove the library entry.')); }
    finally { setIsLibraryBusy(false); }
  }, [loadLibrary]);

  const downloadTrustedImage = useCallback(async (): Promise<void> => {
    const activityId = beginActivity('download', 'Download trusted image', `${downloadPublisherId}: ${downloadUrl}`);
    setIsDownloading(true); setLibraryError(null); setDownloadProgress(null);
    try {
      const result = await window.secureBootLabs.trustedDownloads.start({ publisherId: downloadPublisherId, url: downloadUrl, expectedSha256: downloadChecksum });
      if (result !== null) {
        await loadLibrary(); setDownloadUrl(''); setDownloadChecksum('');
        finishActivity(activityId, 'success', `${result.fileName} downloaded and verified.`);
      } else finishActivity(activityId, 'cancelled', 'Trusted download was cancelled.');
    } catch (error) {
      const message = getSafeErrorMessage(error, 'Trusted image download failed.');
      setLibraryError(message);
      finishActivity(activityId, message.toLowerCase().includes('cancel') ? 'cancelled' : 'failed', message);
    }
    finally { setIsDownloading(false); setDownloadProgress(null); }
  }, [beginActivity, downloadChecksum, downloadPublisherId, downloadUrl, finishActivity, loadLibrary]);

  return (
    <>
    <header className="window-titlebar" onDoubleClick={(event) => {
      if ((event.target as HTMLElement).closest('.window-controls') === null) window.secureBootLabs.windowControls.toggleMaximize();
    }}>
      <div aria-label="Window controls" className="window-controls">
        <button aria-label="Minimize BootForge" className="window-control minimize" onClick={() => { window.secureBootLabs.windowControls.minimize(); }} title="Minimize" type="button">
          <span aria-hidden="true" />
        </button>
        <button aria-label={isWindowMaximized ? 'Restore BootForge window' : 'Maximize BootForge'} className="window-control maximize" onClick={() => { window.secureBootLabs.windowControls.toggleMaximize(); }} title={isWindowMaximized ? 'Restore' : 'Maximize'} type="button">
          <span aria-hidden="true" className={isWindowMaximized ? 'restore-icon' : undefined} />
        </button>
        <button aria-label="Close BootForge" className="window-control close" onClick={() => { window.secureBootLabs.windowControls.close(); }} title="Close" type="button">
          <span aria-hidden="true" />
        </button>
      </div>
      <div className="window-brand">
        <div><strong>BootForge</strong><small>SecureBootLabs</small></div>
        <img alt="" aria-hidden="true" src="./sbl-logo.png" />
      </div>
    </header>
    <main className="app-shell">
      <section aria-labelledby="application-title" className="device-panel">
        <header className="brand-header overview-header">
          <div>
            <p className="eyebrow">USB media control center</p>
            <h1 id="application-title">Build with confidence</h1>
            <p className="brand-subtitle">Verified boot media, built with guardrails.</p>
          </div>
          <div className="system-status" title="BootForge safety controls are active">
            <span aria-hidden="true" className="status-orb" />
            Guarded mode
          </div>
        </header>

        {!settings.safetyAcknowledged ? <section className="migration-card"><p className="eyebrow">First-run safety notice</p><p className="status-message">BootForge can erase USB drives. Verify the physical drive name and capacity before typing any confirmation phrase. Never remove a USB while an operation is running.</p><button className="secondary-button" onClick={() => { setSettings((current) => ({ ...current, safetyAcknowledged: true })); }} type="button">I understand the safety rules</button></section> : null}

        <div className="section-heading">
          <div>
            <h2>Connected drives</h2>
            <p>Read-only inventory. This screen cannot format, write, or erase a drive.</p>
          </div>
          <button disabled={isLoading} onClick={() => void loadDevices()} type="button">
            {isLoading ? 'Scanning...' : 'Refresh'}
          </button>
        </div>

        {error === null ? null : <p className="status-message error-message">{error}</p>}

        {isLoading ? <p className="status-message">Scanning removable USB devices...</p> : null}

        {!isLoading && error === null && devices.length === 0 ? (
          <p className="status-message">No removable USB devices detected.</p>
        ) : null}

        <div className="inventory-layout">
          <ul aria-label="Connected USB drives" className="device-list">
            {devices.map((device) => {
              const isSelected = device.id === selectedDeviceId;

              return (
                <li className={isSelected ? 'device-card selected' : 'device-card'} key={device.id}>
                  <div className="device-title">
                    <div>
                      <h3>{device.displayName}</h3>
                      <p>{device.manufacturer ?? 'Unknown manufacturer'}</p>
                    </div>
                    <span className={device.isBootable ? 'badge bootable' : 'badge'}>
                      {device.isBootable ? 'Bootable' : 'Data drive'}
                    </span>
                  </div>
                  <dl className="device-details">
                    <div>
                      <dt>Capacity</dt>
                      <dd>{formatBytes(device.capacityBytes)}</dd>
                    </div>
                    <div>
                      <dt>Filesystem</dt>
                      <dd>{device.filesystem ?? 'Unknown'}</dd>
                    </div>
                    <div>
                      <dt>Partitioning</dt>
                      <dd>{device.partitionScheme ?? 'Unknown'}</dd>
                    </div>
                  </dl>
                  <button
                    aria-pressed={isSelected}
                    className="select-button"
                    onClick={() => {
                      setSelectedDeviceId(device.id);
                      setRestoreConfirmation('');
                      setRestoreResult(null);
                      setRestoreError(null);
                      setDryRunResult(null);
                      setDryRunError(null);
                    }}
                    type="button"
                  >
                    {isSelected ? 'Selected target' : 'Select this drive'}
                  </button>
                </li>
              );
            })}
          </ul>

          <aside aria-live="polite" className="selection-panel">
            <h2>Selected drive</h2>
            {selectedDevice === null ? (
              <p>Select a detected drive to review its target details before continuing.</p>
            ) : (
              <>
                <h3>{selectedDevice.displayName}</h3>
                <dl className="selection-details">
                  <div>
                    <dt>Capacity</dt>
                    <dd>{formatBytes(selectedDevice.capacityBytes)}</dd>
                  </div>
                  <div>
                    <dt>Filesystem</dt>
                    <dd>{selectedDevice.filesystem ?? 'Unknown'}</dd>
                  </div>
                  <div>
                    <dt>Boot status</dt>
                    <dd>{selectedDevice.isBootable ? 'Bootable partition detected' : 'No boot partition detected'}</dd>
                  </div>
                </dl>
                <p className="selection-note">
                  This selection is for review only. Formatting and ISO writing are not enabled.
                </p>
                <button
                  className="secondary-button"
                  onClick={() => {
                    setSelectedDeviceId(null);
                    setRestoreConfirmation('');
                    setRestoreResult(null);
                    setRestoreError(null);
                    setDryRunResult(null);
                    setDryRunError(null);
                  }}
                  type="button"
                >
                  Clear selection
                </button>
              </>
            )}
          </aside>
        </div>

        <nav aria-label="USB workflows" className="workflow-menu">
          <button
            aria-controls="workflow-menu-panel"
            aria-expanded={isWorkflowMenuOpen}
            className={isWorkflowMenuOpen ? 'cyber-menu-trigger open' : 'cyber-menu-trigger'}
            onClick={() => { setIsWorkflowMenuOpen((open) => !open); }}
            type="button"
          >
            <span aria-hidden="true" className="cyber-menu-icon"><i /><i /><i /></span>
            <span><small>Active workflow</small>{workflowLabels[activeTab]}<em>{workflowDescriptions[activeTab]}</em></span>
            <span aria-hidden="true" className="menu-chevron">⌄</span>
          </button>
          {isWorkflowMenuOpen ? (
            <div className="workflow-menu-panel" id="workflow-menu-panel" role="menu">
              {(Object.keys(workflowLabels) as Array<keyof typeof workflowLabels>).map((workflow) => (
                <button
                  aria-current={activeTab === workflow ? 'page' : undefined}
                  className={activeTab === workflow ? 'workflow-menu-item active' : 'workflow-menu-item'}
                  key={workflow}
                  onClick={() => {
                    setActiveTab(workflow);
                    setIsWorkflowMenuOpen(false);
                    if (workflow === 'library') void loadLibrary();
                    if (workflow === 'settings') void loadDiagnostics();
                    if (workflow === 'grubTheme') void inspectGrubTheme();
                    if (workflow === 'multiboot') void inspectMultiBoot();
                  }}
                  role="menuitem"
                  type="button"
                >
                  <span aria-hidden="true" className="menu-node" />
                  <span className="menu-item-copy"><strong>{workflowLabels[workflow]}</strong><small>{workflowDescriptions[workflow]}</small></span>
                  <span className="menu-code">0{String(Object.keys(workflowLabels).indexOf(workflow) + 1)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </nav>

        {activeTab === 'multiboot' ? (
        <section aria-labelledby="multiboot-title" className="grub-theme-center" role="tabpanel">
          <div className="section-heading">
            <div><p className="eyebrow">Themed ISO launcher</p><h2 id="multiboot-title">Multi-Boot catalog</h2><p>Store bootable images on a BootForge USB and launch them through the SecureBootLabs theme.</p></div>
            <button disabled={selectedDevice === null || isMultiBootBusy} onClick={() => { void inspectMultiBoot(); }} type="button">{isMultiBootBusy ? 'Inspecting...' : 'Inspect selected USB'}</button>
          </div>
          {selectedDevice === null ? <p className="status-message">Select a USB drive, then inspect it for the BootForge GRUB layout.</p> : multiBootInspection === null ? <p className="status-message">Run inspection before adding an ISO. Nothing is changed during inspection.</p> : !multiBootInspection.ready ? <section className="grub-detection"><p className="status-message error-message">{multiBootInspection.reason}</p><p className="status-message">Install Ventoy to erase this USB, create a proven multi-boot layout, and apply the SecureBootLabs theme. Windows will request administrator permission when installation begins.</p><label><span>Type “ERASE AND INSTALL VENTOY {selectedDevice.displayName}” to authorize</span><input autoComplete="off" disabled={isMultiBootBusy} onChange={(event) => { setVentoyConfirmation(event.target.value); }} value={ventoyConfirmation} /></label><button disabled={isMultiBootBusy || normalizeConfirmation(ventoyConfirmation) !== normalizeConfirmation(`ERASE AND INSTALL VENTOY ${selectedDevice.displayName}`)} onClick={() => { void installVentoy(); }} type="button">{isMultiBootBusy ? 'Installing Ventoy...' : 'Erase USB + install Ventoy'}</button></section> : (
            <section className="grub-detection detected">
              <div className="grub-detection-heading"><div><p className="eyebrow">BootForge Multi-Boot ready</p><h3>{multiBootInspection.entries.length} ISO {multiBootInspection.entries.length === 1 ? 'entry' : 'entries'}</h3></div><span className="badge bootable">{formatBytes(multiBootInspection.freeBytes ?? 0)} free</span></div>
              <dl><div><dt>USB</dt><dd>{selectedDevice.displayName}</dd></div><div><dt>Storage</dt><dd>{multiBootInspection.dataVolumeLabel ?? 'Boot partition'}</dd></div><div><dt>Filesystem</dt><dd>{multiBootInspection.dataFilesystem}</dd></div><div><dt>Compatibility</dt><dd>{ventoyInspection?.ready ? 'Ventoy ISO boot engine' : 'Linux live + ISO GRUB handoff'}</dd></div></dl>
              {ventoyInspection?.ready ? null : <section className="migration-card"><p className="eyebrow">Recommended engine</p><p className="status-message">Replace this experimental GRUB layout with Ventoy for reliable ISO booting. This erases the selected USB and Windows will request administrator permission.</p><label><span>Type “ERASE AND INSTALL VENTOY {selectedDevice.displayName}” to authorize</span><input autoComplete="off" disabled={isMultiBootBusy} onChange={(event) => { setVentoyConfirmation(event.target.value); }} value={ventoyConfirmation} /></label><button className="danger-button" disabled={isMultiBootBusy || normalizeConfirmation(ventoyConfirmation) !== normalizeConfirmation(`ERASE AND INSTALL VENTOY ${selectedDevice.displayName}`)} onClick={() => { void installVentoy(); }} type="button">{isMultiBootBusy ? 'Installing Ventoy...' : 'Erase USB + install Ventoy'}</button></section>}
              {ventoyInspection?.ready ? null : <button className="secondary-button" disabled={isMultiBootBusy} onClick={() => { void repairMultiBootMenu(); }} type="button">{isMultiBootBusy ? 'Repairing...' : 'Repair ISO menu'}</button>}
              <button disabled={isMultiBootBusy || isSelectingIso} onClick={() => { void selectIsoImage(); }} type="button">{isSelectingIso ? 'Selecting ISO...' : 'Select ISO'}</button>
              {ventoyInspection?.ready ? <button className="secondary-button" disabled={isMultiBootBusy} onClick={() => { void scanVentoyDesktop(); }} type="button">Scan Desktop ISO folder</button> : null}
              {ventoyInspection?.ready ? <button className="secondary-button" disabled={isMultiBootBusy} onClick={() => { void verifyVentoyIsos(); }} type="button">Verify Ventoy ISOs</button> : null}
              {ventoyVerification === null ? null : <section className="migration-card"><p className="eyebrow">Ventoy integrity</p><ul className="multiboot-entry-list">{ventoyVerification.entries.map((entry) => <li key={entry.fileName}><strong>{entry.fileName}</strong><span>{entry.status === 'verified' ? 'Verified' : entry.status === 'mismatch' ? 'Mismatch — do not rely on this image' : 'Desktop source missing'}</span></li>)}</ul></section>}
              {ventoyDesktopCandidates === null ? null : <section className="migration-card"><p className="eyebrow">Desktop ISO review</p><ul className="multiboot-entry-list">{ventoyDesktopCandidates.map((item) => <li key={item.sourcePath}><label><input checked={ventoyBulkSelected.includes(item.fileName)} onChange={(event) => { setVentoyBulkSelected((current) => event.target.checked ? [...current, item.fileName] : current.filter((name) => name !== item.fileName)); }} type="checkbox" /><strong>{item.fileName}</strong></label><span>{formatBytes(item.sizeBytes)}</span></li>)}</ul><label><span>Type “ADD {String(ventoyBulkSelected.length)} ISOS {selectedDevice.displayName}” to authorize</span><input value={ventoyBulkConfirmation} onChange={(event) => { setVentoyBulkConfirmation(event.target.value); }} /></label><button disabled={isMultiBootBusy || ventoyBulkSelected.length === 0 || normalizeConfirmation(ventoyBulkConfirmation) !== normalizeConfirmation(`ADD ${String(ventoyBulkSelected.length)} ISOS ${selectedDevice.displayName}`)} onClick={() => { void bulkAddVentoy(); }} type="button">Add selected to Ventoy</button></section>}
              {multiBootProgress === null ? null : <div className="write-progress multiboot-progress"><p>{multiBootProgress.phase === 'copying-iso' ? 'Copying ISO to Multi-Boot storage' : multiBootProgress.phase === 'updating-menu' ? 'Updating the GRUB ISO menu' : multiBootProgress.phase === 'repairing-menu' ? 'Repairing GRUB modules and ISO menu' : 'Multi-Boot operation complete'}</p><progress max={Math.max(multiBootProgress.totalBytes, 1)} value={multiBootProgress.bytesProcessed} /><span>{multiBootProgress.phase === 'copying-iso' ? `${formatBytes(multiBootProgress.bytesProcessed)} of ${formatBytes(multiBootProgress.totalBytes)}` : multiBootProgress.phase === 'complete' ? 'Ready' : 'Please keep BootForge open.'}</span>{ventoyInspection?.ready && isMultiBootBusy && multiBootProgress.phase === 'copying-iso' ? <button className="secondary-button" onClick={() => { void cancelVentoyCopy(); }} type="button">Cancel copy</button> : null}</div>}
              {isoImage === null ? <p className="status-message">Choose a supported Linux ISO. Fedora, Manjaro, NixOS, and openSUSE use an experimental ISO-GRUB handoff.</p> : <p className="status-message">Selected: <strong>{isoImage.fileName}</strong> · {formatBytes(isoImage.sizeBytes)}</p>}
              {ventoyInspection?.ready ? null : <label><span>Menu name</span><input disabled={isMultiBootBusy || isoImage === null} onChange={(event) => { setMultiBootLabel(event.target.value); }} placeholder="Ubuntu Live" value={multiBootLabel} /></label>}
              <label><span>Type “ADD ISO {selectedDevice.displayName}” to authorize copying the ISO</span><input autoComplete="off" disabled={isMultiBootBusy || isoImage === null} onChange={(event) => { setMultiBootConfirmation(event.target.value); }} placeholder={`ADD ISO ${selectedDevice.displayName}`} value={multiBootConfirmation} /></label>
              <button disabled={isMultiBootBusy || isoImage?.format !== 'iso' || (!ventoyInspection?.ready && multiBootLabel.trim().length === 0) || normalizeConfirmation(multiBootConfirmation) !== normalizeConfirmation(`ADD ISO ${selectedDevice.displayName}`)} onClick={() => { void addMultiBootIso(); }} type="button">{isMultiBootBusy ? 'Adding ISO...' : ventoyInspection?.ready ? 'Add ISO to Ventoy' : 'Add ISO to GRUB menu'}</button>
              {multiBootInspection.entries.length === 0 ? null : <ul className="multiboot-entry-list">{multiBootInspection.entries.map((entry) => <li key={entry.id}><strong>{entry.label}</strong><span>{ventoyInspection?.entries.find((item) => item.fileName === entry.fileName)?.category ?? 'Other'} · {formatBytes(entry.sizeBytes)}</span>{ventoyInspection?.ready ? <button className="secondary-button" onClick={() => { setVentoyRemoveName(entry.fileName); setVentoyRemoveConfirmation(''); }} type="button">Remove</button> : null}</li>)}</ul>}
              {ventoyRemoveName === null ? null : <section className="migration-card"><p className="eyebrow">Remove Ventoy ISO</p><label><span>Type “REMOVE {ventoyRemoveName}” to authorize</span><input autoComplete="off" onChange={(event) => { setVentoyRemoveConfirmation(event.target.value); }} value={ventoyRemoveConfirmation} /></label><button className="danger-button" disabled={isMultiBootBusy || normalizeConfirmation(ventoyRemoveConfirmation) !== normalizeConfirmation(`REMOVE ${ventoyRemoveName}`)} onClick={() => { void removeVentoyIso(); }} type="button">Remove ISO</button></section>}
            </section>
          )}
          {multiBootError === null ? null : <p className="status-message error-message">{multiBootError}</p>}
          <aside className="grub-theme-safety"><h3>Supported ISO families</h3><ul><li>Requires the BootForge GRUB USB layout; raw-burned USBs are not modified.</li><li>Copies only ISO files and updates BootForge’s marked menu block.</li><li>Supports Ubuntu-family <code>/casper</code>, Debian Live/Kali <code>/live</code>, and Arch/EndeavourOS <code>loopback.cfg</code> ISOs.</li><li>Fedora, Manjaro, NixOS, and openSUSE use their embedded GRUB configuration and are marked experimental until tested on hardware.</li><li>Secure Boot must be disabled for BootForge’s bundled GRUB loader.</li></ul></aside>
        </section>
        ) : activeTab === 'grubTheme' ? (
        <section aria-labelledby="grub-theme-title" className="grub-theme-center" role="tabpanel">
          <div className="section-heading">
            <div><p className="eyebrow">Portable GRUB media</p><h2 id="grub-theme-title">SecureBootLabs GRUB Theme</h2><p>Install the bundled SBL theme on an existing GRUB USB without changing its boot entries.</p></div>
            <button disabled={selectedDevice === null || isGrubThemeBusy} onClick={() => { void inspectGrubTheme(); }} type="button">{isGrubThemeBusy ? 'Inspecting...' : 'Inspect selected USB'}</button>
          </div>
          <div className="grub-theme-preview"><img alt="SecureBootLabs GRUB theme preview" src="./grub-theme-preview.png" /><div><span className="badge bootable">Bundled theme</span><h3>Trusted Boot Control</h3><p>1920×1080 cyber interface with scalable menu, timeout progress, and SecureBootLabs trust guidance.</p></div></div>
          {selectedDevice === null ? <p className="status-message">Select a physical USB drive above to inspect it for GRUB.</p> : grubInspection === null ? <p className="status-message">Run inspection before installation. No files will be changed.</p> : grubInspection.detected ? (
            <section className="grub-detection detected">
              <div className="grub-detection-heading"><div><p className="eyebrow">GRUB detected</p><h3>{grubInspection.configurationLocation}</h3></div><span className={grubInspection.alreadyInstalled ? 'badge bootable' : 'badge'}>{grubInspection.alreadyInstalled ? 'SBL installed' : 'Ready'}</span></div>
              <dl><div><dt>USB</dt><dd>{selectedDevice.displayName}</dd></div><div><dt>Volume</dt><dd>{grubInspection.volumeLabel ?? 'Unnamed'}</dd></div><div><dt>Filesystem</dt><dd>{grubInspection.filesystem ?? 'Unknown'}</dd></div><div><dt>Backup</dt><dd>grub.cfg.bootforge-backup</dd></div></dl>
              <label><span>Type “{grubThemePhrase}” to authorize the configuration update</span><input autoComplete="off" disabled={isGrubThemeBusy} onChange={(event) => { setGrubConfirmation(event.target.value); setGrubInstallResult(null); setGrubThemeError(null); }} placeholder={grubThemePhrase} value={grubConfirmation} /></label>
              <p className={grubThemeConfirmed ? 'check-status passed' : 'check-status'}>{grubThemeConfirmed ? 'Theme target confirmed.' : 'Exact confirmation is required.'}</p>
              <button disabled={!grubThemeConfirmed || isGrubThemeBusy} onClick={() => { void installGrubTheme(); }} type="button">{isGrubThemeBusy ? 'Installing theme...' : grubInspection.alreadyInstalled ? 'Update SBL theme' : 'Install SBL theme'}</button>
            </section>
          ) : grubInspection.canInstallBootloader ? (
            <section className="grub-detection install-ready">
              <div className="grub-detection-heading"><div><p className="eyebrow">GRUB not detected</p><h3>Install UEFI GRUB</h3></div><span className="badge">FAT32 ready</span></div>
              <dl><div><dt>USB</dt><dd>{selectedDevice.displayName}</dd></div><div><dt>Volume</dt><dd>{grubInspection.volumeLabel ?? 'Unnamed'}</dd></div><div><dt>Filesystem</dt><dd>{grubInspection.filesystem}</dd></div><div><dt>Boot mode</dt><dd>64-bit UEFI</dd></div></dl>
              <p className="status-message warning-message">This adds GRUB at EFI/BOOT/BOOTX64.EFI and a starter configuration. It does not format the USB. Secure Boot must be disabled for this unsigned GRUB build.</p>
              <label><span>Type “{grubBootloaderPhrase}” to authorize bootloader installation</span><input autoComplete="off" disabled={isGrubThemeBusy} onChange={(event) => { setGrubConfirmation(event.target.value); setGrubBootloaderResult(null); setGrubThemeError(null); }} placeholder={grubBootloaderPhrase} value={grubConfirmation} /></label>
              <p className={grubThemeConfirmed ? 'check-status passed' : 'check-status'}>{grubThemeConfirmed ? 'GRUB target confirmed.' : 'Exact confirmation is required.'}</p>
              <button disabled={!grubThemeConfirmed || isGrubThemeBusy} onClick={() => { void installGrubBootloader(); }} type="button">{isGrubThemeBusy ? 'Installing GRUB...' : 'Install GRUB + SBL theme'}</button>
            </section>
          ) : grubInspection.canPrepareBootloader ? (
            <section className="grub-detection prepare-required">
              <div className="grub-detection-heading"><div><p className="eyebrow">Preparation required</p><h3>Create BootForge USB layout</h3></div><span className="badge danger">Erases USB</span></div>
              <p className="status-message error-message">{grubInspection.bootloaderInstallReason} Continuing erases every partition and file on this USB.</p>
              <dl><div><dt>Boot partition</dt><dd>1 GB FAT32 / UEFI</dd></div><div><dt>Data partition</dt><dd>Remaining space / exFAT</dd></div><div><dt>Boot mode</dt><dd>64-bit UEFI</dd></div><div><dt>Secure Boot</dt><dd>Must be disabled</dd></div></dl>
              <label><span>Type “{grubPreparePhrase}” to erase and prepare this USB</span><input autoComplete="off" disabled={isGrubThemeBusy} onChange={(event) => { setGrubConfirmation(event.target.value); setGrubBootloaderResult(null); setGrubThemeError(null); }} placeholder={grubPreparePhrase} value={grubConfirmation} /></label>
              <p className={grubThemeConfirmed ? 'check-status passed' : 'check-status'}>{grubThemeConfirmed ? 'Destructive target confirmed.' : 'Exact confirmation is required.'}</p>
              <button className="danger-button" disabled={!grubThemeConfirmed || isGrubThemeBusy} onClick={() => { void prepareGrubBootloader(); }} type="button">{isGrubThemeBusy ? 'Preparing USB...' : 'Erase USB + install GRUB'}</button>
            </section>
          ) : <p className="status-message error-message">{grubInspection.bootloaderInstallReason ?? 'No supported GRUB configuration was found.'} BootForge does not modify ext4 or Btrfs partitions from Windows.</p>}
          {grubThemeError === null ? null : <p className="status-message error-message">{grubThemeError}</p>}
          {grubInstallResult === null ? null : <p className="write-success">The SecureBootLabs theme was {grubInstallResult.updatedExistingInstall ? 'updated' : 'installed'} on {grubInstallResult.targetDisplayName}. {grubInstallResult.backupCreated ? 'A GRUB configuration backup was created.' : 'The existing BootForge backup was preserved.'}</p>}
          {grubBootloaderResult === null ? null : <p className="write-success">UEFI GRUB and the SecureBootLabs theme were installed on {grubBootloaderResult.targetDisplayName}. Configuration: {grubBootloaderResult.configurationLocation}. {grubBootloaderResult.previousBootloaderBackedUp ? 'The previous fallback bootloader was backed up.' : ''}</p>}
          <aside className="grub-theme-safety"><h3>Guardrails</h3><ul><li>Bootloader installation requires exactly one accessible FAT32 USB partition.</li><li>Never formats or repartitions the drive.</li><li>Backs up an existing fallback bootloader before replacement.</li><li>Rejects system disks, non-USB targets, ambiguous partitions, and unsupported Linux filesystems.</li></ul></aside>
        </section>
        ) : activeTab === 'settings' ? (
        <section aria-labelledby="settings-title" className="settings-center" role="tabpanel">
          <div className="section-heading">
            <div><p className="eyebrow">Control & support</p><h2 id="settings-title">Settings & Diagnostics</h2><p>Personalize BootForge and collect sanitized information for troubleshooting.</p></div>
            <button disabled={isDiagnosticsBusy} onClick={() => { void loadDiagnostics(); }} type="button">{isDiagnosticsBusy ? 'Checking...' : 'Refresh health'}</button>
          </div>
          <div className="settings-grid">
            <section className="settings-card">
              <div className="settings-card-heading"><span aria-hidden="true">✦</span><div><h3>Interface</h3><p>Choose how BootForge moves and responds.</p></div></div>
              <label><span>Animation level</span><select onChange={(event) => { setSettings((current) => ({ ...current, motion: event.target.value === 'reduced' ? 'reduced' : 'full' })); }} value={settings.motion}><option value="full">Full cyber animations</option><option value="reduced">Reduced motion</option></select></label>
            </section>
            <section className="settings-card">
              <div className="settings-card-heading"><span aria-hidden="true">⌁</span><div><h3>Activity history</h3><p>Limit locally retained operation records.</p></div></div>
              <label><span>Maximum entries</span><select onChange={(event) => { const value = Number(event.target.value); setSettings((current) => ({ ...current, historyLimit: value === 25 || value === 50 ? value : 100 })); }} value={settings.historyLimit}><option value={25}>25 entries</option><option value={50}>50 entries</option><option value={100}>100 entries</option></select></label>
              <p className="settings-note">Safety verification and active-operation close protection always remain enabled.</p>
            </section>
            <section className="settings-card">
              <div className="settings-card-heading"><span aria-hidden="true">!</span><div><h3>Release safeguards</h3><p>Review the destructive-operation warning at any time.</p></div></div>
              <p className="settings-note">Every erase, restore, and bootloader install requires the exact selected-drive phrase. System disks are rejected.</p>
              <button className="secondary-button" onClick={() => { setSettings((current) => ({ ...current, safetyAcknowledged: false })); }} type="button">Show first-run notice again</button>
            </section>
            <section className="settings-card update-settings-card">
              <div className="settings-card-heading"><span aria-hidden="true">&#8635;</span><div><h3>BootForge updates</h3><p>Receive signed SecureBootLabs releases without reinstalling manually.</p></div></div>
              <div className="update-preferences">
                <label className="update-toggle"><input checked={settings.automaticallyCheckUpdates} onChange={(event) => { setSettings((current) => ({ ...current, automaticallyCheckUpdates: event.target.checked })); }} type="checkbox" /><span>Automatically check every four hours</span></label>
                <label><span>Release channel</span><select onChange={(event) => { const channel = event.target.value; setSettings((current) => ({ ...current, updateChannel: channel === 'stable' || channel === 'beta' ? channel : 'alpha' })); }} value={settings.updateChannel}><option value="stable">Stable</option><option value="beta">Beta</option><option value="alpha">Alpha</option></select></label>
              </div>
              <div aria-live="polite" className={`update-status update-status-${updateStatus?.phase ?? 'idle'}`}>
                <div><strong>{describeUpdateStatus(updateStatus)}</strong><span>Installed version {updateStatus?.currentVersion ?? '...'}</span></div>
                {updateStatus?.phase === 'downloading' ? <progress max={100} value={updateStatus.percent ?? 0} /> : null}
                {updateStatus?.phase === 'downloading' && updateStatus.totalBytes !== null && updateStatus.transferredBytes !== null ? <small>{formatBytes(updateStatus.transferredBytes)} of {formatBytes(updateStatus.totalBytes)} · {formatBytes(updateStatus.bytesPerSecond ?? 0)}/s</small> : null}
                {updateStatus?.releaseName === null || updateStatus?.releaseName === undefined ? null : <p>{updateStatus.releaseName}</p>}
                {updateStatus?.releaseNotes === null || updateStatus?.releaseNotes === undefined ? null : <details><summary>Release notes</summary><pre>{updateStatus.releaseNotes}</pre></details>}
              </div>
              <div className="update-actions">
                <button className="secondary-button" disabled={isUpdateActionBusy || updateStatus === null || updateStatus.phase === 'unsupported' || updateStatus.phase === 'checking' || updateStatus.phase === 'downloading'} onClick={() => { void checkForApplicationUpdate(); }} type="button">{updateStatus?.phase === 'checking' ? 'Checking...' : 'Check for updates'}</button>
                {updateStatus?.phase === 'available' || (updateStatus?.phase === 'error' && updateStatus.availableVersion !== null) ? <button disabled={isUpdateActionBusy} onClick={() => { void downloadApplicationUpdate(); }} type="button">Download update</button> : null}
                {updateStatus?.phase === 'downloaded' ? <button disabled={isUpdateActionBusy || hasActiveOperation} onClick={() => { void installApplicationUpdate(); }} type="button">Restart and install</button> : null}
              </div>
              {updateStatus?.phase === 'downloaded' && hasActiveOperation ? <p className="settings-note">Finish or cancel the active USB or image operation to install safely.</p> : null}
              {updateMessage === null && (updateStatus?.error ?? null) === null ? null : <p className="status-message error-message">{updateMessage ?? updateStatus?.error}</p>}
            </section>
          </div>
          <section className="diagnostics-card">
            <div className="settings-card-heading"><span aria-hidden="true">◈</span><div><h3>System health</h3><p>Read-only runtime and workspace diagnostics.</p></div></div>
            {diagnostics === null ? <p className="status-message">Run a health refresh to load diagnostics.</p> : (
              <dl className="diagnostics-grid">
                <div><dt>BootForge</dt><dd>{diagnostics.appVersion}</dd></div>
                <div><dt>Platform</dt><dd>{diagnostics.platform} / {diagnostics.architecture}</dd></div>
                <div><dt>Electron</dt><dd>{window.secureBootLabs.versions.electron}</dd></div>
                {diagnostics.bundledComponents.map((component) => <div key={component.name}><dt>{component.name}</dt><dd>{component.version} · {component.license}</dd></div>)}
                <div><dt>Detected USBs</dt><dd>{devices.length}</dd></div>
                <div><dt>Temporary volume</dt><dd>{diagnostics.temporaryVolume}</dd></div>
                <div><dt>Workspace free</dt><dd>{formatBytes(diagnostics.temporaryFreeBytes)}</dd></div>
                <div><dt>Stale BootForge items</dt><dd>{diagnostics.staleTemporaryItems}</dd></div>
                <div><dt>Reclaimable space</dt><dd>{formatBytes(diagnostics.staleTemporaryBytes)}</dd></div>
              </dl>
            )}
            <div className="diagnostics-actions">
              <button className="secondary-button" disabled={isDiagnosticsBusy} onClick={() => { void exportDiagnostics(); }} type="button">Export sanitized report</button>
              <button className="danger-secondary" disabled={isDiagnosticsBusy || hasActiveOperation || diagnostics?.staleTemporaryItems === 0} onClick={() => { if (window.confirm('Remove stale BootForge temporary operation files older than one hour?')) void cleanDiagnostics(); }} type="button">Clean stale files</button>
            </div>
            {diagnosticsMessage === null ? null : <p className="status-message diagnostics-message">{diagnosticsMessage}</p>}
          </section>
        </section>
        ) : activeTab === 'activity' ? (
        <section aria-labelledby="activity-center-title" className="activity-center" role="tabpanel">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Persistent local history</p>
              <h2 id="activity-center-title">Activity Center</h2>
              <p>Review recent operations and diagnostics. History stays on this computer.</p>
            </div>
            <button className="danger-secondary" disabled={activityEntries.length === 0 || hasActiveOperation} onClick={() => {
              if (window.confirm('Clear all saved BootForge activity history?')) setActivityEntries([]);
            }} type="button">
              Clear history
            </button>
          </div>
          <div className="activity-summary">
            <div><strong>{activityEntries.length}</strong><span>Recorded</span></div>
            <div><strong>{activityEntries.filter((entry) => entry.status === 'running').length}</strong><span>Active</span></div>
            <div><strong>{activityEntries.filter((entry) => entry.status === 'failed').length}</strong><span>Needs attention</span></div>
          </div>
          {activityEntries.length === 0 ? (
            <div className="activity-empty"><span aria-hidden="true">◇</span><h3>No activity yet</h3><p>BootForge will record image, USB, verification, restore, and download operations here.</p></div>
          ) : (
            <ol className="activity-list">
              {activityEntries.map((entry) => (
                <li className={`activity-entry activity-${entry.status}`} key={entry.id}>
                  <span aria-hidden="true" className="activity-node" />
                  <div className="activity-entry-heading">
                    <div><span className="activity-category">{entry.category}</span><h3>{entry.title}</h3></div>
                    <span className={`badge activity-status ${entry.status}`}>{entry.status}</span>
                  </div>
                  <p>{entry.detail}</p>
                  <time dateTime={entry.timestamp}>{new Date(entry.timestamp).toLocaleString()}</time>
                </li>
              ))}
            </ol>
          )}
        </section>
        ) : activeTab === 'restore' ? (
        <section aria-labelledby="restore-usb-title" className="restore-usb" role="tabpanel">
          <h2 id="restore-usb-title">Restore USB</h2>
          <p>
            Remove the boot image and recreate the selected drive as one empty exFAT volume. This permanently
            erases every partition and all data on the drive.
          </p>
          {selectedDevice === null ? (
            <p className="status-message">Select a physical USB drive to unlock restore.</p>
          ) : (
            <>
              <label>
                <span>Type the exact selected drive name to confirm the destructive restore</span>
                <input
                  autoComplete="off"
                  disabled={isRestoring || isWriting}
                  onChange={(event) => {
                    setRestoreConfirmation(event.target.value);
                    setRestoreResult(null);
                    setRestoreError(null);
                  }}
                  placeholder={selectedDevice.displayName}
                  value={restoreConfirmation}
                />
              </label>
              <p className={isRestoreReady ? 'check-status passed' : 'check-status'}>
                {isRestoreReady
                  ? 'Restore target confirmed.'
                  : `Enter “${selectedDevice.displayName}” exactly to unlock restore.`}
              </p>
              <button disabled={!isRestoreReady || isRestoring || isWriting} onClick={() => void restoreUsb()} type="button">
                {isRestoring ? 'Restoring USB...' : 'Erase and restore USB'}
              </button>
            </>
          )}
          {restoreError === null ? null : <p className="status-message error-message">{restoreError}</p>}
          {restoreResult === null ? null : (
            <p className="write-success">
              {restoreResult.targetDisplayName} was restored as an empty {restoreResult.filesystem} drive.
            </p>
          )}
        </section>
        ) : activeTab === 'verify' ? (
        <section aria-labelledby="verify-usb-title" className="verify-usb" role="tabpanel">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Read only</p>
              <h2 id="verify-usb-title">Verify existing USB</h2>
              <p>Compare an existing USB byte-for-byte with its original image. No drive data will be changed.</p>
            </div>
            <button disabled={isSelectingIso || isVerifyingUsb} onClick={() => void selectIsoImage()} type="button">
              {isSelectingIso ? 'Inspecting image...' : isoImage === null ? 'Choose image' : 'Change image'}
            </button>
          </div>
          <div className="verify-pairing">
            <div><dt>Comparison image</dt><dd>{isoImage?.fileName ?? 'Not selected'}</dd></div>
            <div><dt>USB target</dt><dd>{selectedDevice?.displayName ?? 'Not selected'}</dd></div>
          </div>
          {isoImage?.compatibility?.isWindowsInstaller === true ? <p className="status-message">Filesystem-prepared Windows installer USBs cannot be compared byte-for-byte with their source ISO. BootForge verifies their required installer structure during creation.</p> : null}
          <button disabled={selectedDevice === null || isoImage === null || isoImage.compatibility?.isWindowsInstaller === true || isVerifyingUsb} onClick={() => void verifyUsb()} type="button">
            {isVerifyingUsb ? 'Verifying...' : 'Verify USB without changes'}
          </button>
          {isVerifyingUsb ? <button className="secondary-button" onClick={() => void window.secureBootLabs.verifyUsb.cancel()} type="button">Cancel verification</button> : null}
          {verifyProgress === null ? null : (
            <div className="write-progress">
              <p>{verifyProgress.phase === 'verifying-image' ? 'Re-verifying source image' : verifyProgress.phase === 'verifying-usb' ? 'Reading USB contents' : 'Verification complete'}</p>
              <progress max={verifyProgress.totalBytes} value={verifyProgress.bytesProcessed} />
              <span>{formatBytes(verifyProgress.bytesProcessed)} of {formatBytes(verifyProgress.totalBytes)}</span>
            </div>
          )}
          {verifyError === null ? null : <p className="status-message error-message">{verifyError}</p>}
          {verifyResult === null ? null : (
            <section className={verifyResult.matches ? 'verification-result matched' : 'verification-result mismatch'}>
              <h3>{verifyResult.matches ? 'USB verified' : 'USB does not match'}</h3>
              <p>{verifyResult.matches ? 'The USB contents exactly match the selected image.' : 'The USB digest differs from the selected image. Windows, a booted operating system, or another process may have modified it after writing.'}</p>
              <dl><div><dt>Image SHA-256</dt><dd><code>{verifyResult.imageSha256}</code></dd></div><div><dt>USB SHA-256</dt><dd><code>{verifyResult.usbSha256}</code></dd></div></dl>
            </section>
          )}
        </section>
        ) : activeTab === 'library' ? (
        <section aria-labelledby="image-library-title" className="image-library" role="tabpanel">
          <div className="section-heading">
            <div><p className="eyebrow">Local catalog</p><h2 id="image-library-title">Image Library</h2><p>Verified image metadata is stored locally. Source files are never copied or deleted.</p></div>
            <button disabled={isLibraryBusy} onClick={() => void loadLibrary()} type="button">Refresh</button>
          </div>
          {libraryError === null ? null : <p className="status-message error-message">{libraryError}</p>}
          <section className="trusted-download">
            <div><p className="eyebrow">Publisher verified</p><h3>Download trusted image</h3><p>Paste a direct official image URL and the SHA-256 published alongside it.</p></div>
            <label><span>Publisher</span><select disabled={isDownloading} onChange={(event) => { setDownloadPublisherId(event.target.value as typeof downloadPublisherId); }} value={downloadPublisherId}>{publishers.map((publisher) => <option key={publisher.id} value={publisher.id}>{publisher.name}</option>)}</select></label>
            <p className="trusted-hosts">Approved hosts: {publishers.find((publisher) => publisher.id === downloadPublisherId)?.allowedHosts.join(', ')}</p>
            <a href={publishers.find((publisher) => publisher.id === downloadPublisherId)?.downloadPage} rel="noreferrer" target="_blank">Open official download page ↗</a>
            <label><span>Direct HTTPS image URL</span><input disabled={isDownloading} onChange={(event) => { setDownloadUrl(event.target.value); }} placeholder="https://official-host/image.iso" value={downloadUrl} /></label>
            <label><span>Publisher SHA-256</span><input disabled={isDownloading} maxLength={64} onChange={(event) => { setDownloadChecksum(event.target.value); }} placeholder="64-character SHA-256" value={downloadChecksum} /></label>
            <button disabled={isDownloading || downloadUrl.length === 0 || downloadChecksum.replaceAll(/\s/g, '').length !== 64} onClick={() => void downloadTrustedImage()} type="button">{isDownloading ? 'Downloading and verifying...' : 'Download, verify, and add'}</button>
            {isDownloading ? <button className="secondary-button" onClick={() => void window.secureBootLabs.trustedDownloads.cancel()} type="button">Cancel download</button> : null}
            {downloadProgress === null ? null : <div className="write-progress"><p>Downloading image</p><progress max={downloadProgress.totalBytes ?? Math.max(downloadProgress.bytesReceived, 1)} value={downloadProgress.bytesReceived} /><span>{formatBytes(downloadProgress.bytesReceived)}{downloadProgress.totalBytes === null ? '' : ` of ${formatBytes(downloadProgress.totalBytes)}`}</span></div>}
          </section>
          {libraryEntries.length === 0 ? <p className="status-message">No saved images yet. Choose an image in Create USB, then add it to the library.</p> : (
            <ul className="library-list">
              {libraryEntries.map((entry) => (
                <li className="library-card" key={entry.id}>
                  <div className="library-card-heading"><div><h3>{entry.fileName}</h3><p>{formatBytes(entry.sizeBytes)} · {entry.format.replaceAll('-', ' ')}</p></div><span className={`badge library-${entry.status}`}>{entry.status}</span></div>
                  <dl className="library-metadata"><div><dt>Architecture</dt><dd>{entry.compatibility.architecture}</dd></div><div><dt>Boot modes</dt><dd>{entry.compatibility.bootModes.join(', ') || 'Not detected'}</dd></div><div><dt>Last verified</dt><dd>{new Date(entry.lastVerifiedAt).toLocaleString()}</dd></div></dl>
                  <code>{entry.sha256}</code>
                  <div className="library-actions"><button disabled={isLibraryBusy || entry.status !== 'verified'} onClick={() => void useLibraryImage(entry.id)} type="button">Use image</button><button className="secondary-button" disabled={isLibraryBusy} onClick={() => void reverifyLibraryImage(entry.id)} type="button">Reverify</button><button className="danger-secondary" disabled={isLibraryBusy} onClick={() => void removeLibraryImage(entry.id)} type="button">Remove entry</button></div>
                </li>
              ))}
            </ul>
          )}
        </section>
        ) : (
        <section aria-labelledby="iso-preflight-title" className="iso-preflight" role="tabpanel">
          <div className="section-heading">
            <div>
              <h2 id="iso-preflight-title">Boot image preflight</h2>
              <p>Select an ISO or disk image to inspect its size and checksum before it is ever used.</p>
            </div>
            <button disabled={isSelectingIso} onClick={() => void selectIsoImage()} type="button">
              {isSelectingIso ? (extractionProgress === null ? 'Inspecting image...' : 'Extracting image...') : 'Choose image'}
            </button>
          </div>

          {extractionProgress === null ? null : (
            <div aria-live="polite" className="write-progress extraction-progress">
              <p>Extracting compressed disk image</p>
              <progress max={extractionProgress.totalBytes} value={extractionProgress.bytesProcessed} />
              <span>
                {formatBytes(extractionProgress.bytesProcessed)} of {formatBytes(extractionProgress.totalBytes)} compressed
              </span>
              <button className="secondary-button" onClick={() => void window.secureBootLabs.isoImages.cancelExtraction()} type="button">
                Cancel extraction
              </button>
            </div>
          )}

          {isoError === null ? null : <p className="status-message error-message">{isoError}</p>}

          {isoImage === null ? (
            <p className="status-message">No boot image selected.</p>
          ) : (
            <dl className="iso-details">
              <div>
                <dt>Image</dt>
                <dd>{isoImage.fileName}</dd>
              </div>
              <div>
                <dt>Size</dt>
                <dd>{formatBytes(isoImage.sizeBytes)}</dd>
              </div>
              <div className="checksum-value">
                <dt>{isoImage.sourceSha256 === undefined ? 'SHA-256' : 'Extracted image SHA-256'}</dt>
                <dd>
                  <code>{isoImage.sha256}</code>
                </dd>
              </div>
              {isoImage.sourceSha256 === undefined ? null : (
                <div className="checksum-value">
                  <dt>Downloaded {isoImage.sourceFileName} SHA-256</dt>
                  <dd><code>{isoImage.sourceSha256}</code></dd>
                </div>
              )}
            </dl>
          )}

          {isoImage?.compatibility === undefined ? null : (
            <section aria-labelledby="compatibility-title" className="compatibility-card">
              <div className="compatibility-heading">
                <div>
                  <p className="eyebrow">Read-only analysis</p>
                  <h3 id="compatibility-title">Boot compatibility</h3>
                </div>
                <span className={isoImage.compatibility.warnings.length === 0 ? 'badge bootable' : 'badge warning'}>
                  {isoImage.compatibility.warnings.length === 0
                    ? 'No warnings'
                    : `${String(isoImage.compatibility.warnings.length)} warning${isoImage.compatibility.warnings.length === 1 ? '' : 's'}`}
                </span>
              </div>
              <p>{isoImage.compatibility.summary}</p>
              <dl className="compatibility-grid">
                <div><dt>Image type</dt><dd>{isoImage.compatibility.imageType.replaceAll('-', ' ')}</dd></div>
                <div><dt>Boot modes</dt><dd>{isoImage.compatibility.bootModes.join(', ') || 'Not detected'}</dd></div>
                <div><dt>Architecture</dt><dd>{isoImage.compatibility.architecture}</dd></div>
                <div><dt>Secure Boot</dt><dd>{isoImage.compatibility.secureBoot.replaceAll('-', ' ')}</dd></div>
                <div><dt>Windows installer</dt><dd>{isoImage.compatibility.isWindowsInstaller ? 'Detected' : 'No'}</dd></div>
              </dl>
              {isoImage.compatibility.warnings.length === 0 ? null : (
                <ul className="compatibility-warnings">
                  {isoImage.compatibility.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              )}
              <p className="compatibility-note">Advisory only. Firmware behavior can vary by computer and image publisher.</p>
            </section>
          )}

          {isoImage === null ? null : (
            <button className="secondary-button add-library-button" disabled={isLibraryBusy} onClick={() => void addSelectedToLibrary()} type="button">
              {isLibraryBusy ? 'Saving...' : 'Add image to library'}
            </button>
          )}

          <div className="readiness-summary">
            <h3>Creation preflight</h3>
            {selectedDevice !== null && isoImage !== null ? (
              <p>
                <strong>{isoImage.fileName}</strong> is paired with <strong>{selectedDevice.displayName}</strong>.
                Review is complete; drive modification remains disabled.
              </p>
            ) : (
              <p>Select both a USB drive and a boot image to complete the read-only preflight.</p>
            )}
          </div>

          <section aria-labelledby="safety-gate-title" className="safety-gate">
            <h2 id="safety-gate-title">Safety confirmation</h2>
            <p>
              Complete every check below to lock a reviewed creation plan. Disk modification remains
              disabled.
            </p>

            <div className="safety-checks">
              <label>
                <span>Official download SHA-256</span>
                <input
                  autoComplete="off"
                  disabled={isoImage === null}
                  inputMode="text"
                  maxLength={64}
                  onChange={(event) => {
                    setExpectedChecksum(event.target.value);
                    setDryRunResult(null);
                    setDryRunError(null);
                  }}
                  placeholder="Paste the checksum from the image publisher"
                  value={expectedChecksum}
                />
              </label>
              <p className={checksumMatches ? 'check-status passed' : 'check-status'}>
                {isoImage === null
                  ? 'Choose a boot image to compare its checksum.'
                  : checksumMatches
                    ? 'Checksum verified.'
                    : 'Checksum has not been verified.'}
              </p>

              <p className={isoFitsTarget ? 'check-status passed' : 'check-status'}>
                {selectedDevice === null || isoImage === null
                  ? 'Select a USB drive and boot image to check capacity.'
                  : isoImage.format === 'compressed-raw-image'
                    ? 'Compressed image selected. Choose the extracted .img file to verify required capacity.'
                  : isoFitsTarget
                    ? 'Boot image fits within the selected drive capacity.'
                    : 'Boot image is larger than the selected drive.'}
              </p>

              <label>
                <span>Type the selected drive name to confirm the target</span>
                <input
                  autoComplete="off"
                  disabled={selectedDevice === null}
                  onChange={(event) => {
                    setTargetConfirmation(event.target.value);
                    setDryRunResult(null);
                    setDryRunError(null);
                  }}
                  placeholder={selectedDevice?.displayName ?? 'Select a USB drive first'}
                  value={targetConfirmation}
                />
              </label>
              <p className={targetIsConfirmed ? 'check-status passed' : 'check-status'}>
                {targetIsConfirmed ? 'Target drive confirmed.' : 'Target drive has not been confirmed.'}
              </p>
            </div>

            <div aria-live="polite" className={isCreationPlanReady ? 'creation-plan ready' : 'creation-plan'}>
              <h3>{isCreationPlanReady ? 'Creation plan ready' : 'Creation plan locked'}</h3>
              {isCreationPlanReady ? (
                <>
                  <dl>
                  <div>
                    <dt>Boot image</dt>
                    <dd>{isoImage.fileName}</dd>
                  </div>
                  <div>
                    <dt>Required space</dt>
                    <dd>{formatBytes(isoImage.sizeBytes)}</dd>
                  </div>
                  <div>
                    <dt>Target drive</dt>
                    <dd>{selectedDevice.displayName}</dd>
                  </div>
                  <div>
                    <dt>Planned action</dt>
                    <dd>Not yet enabled — no drive changes will occur.</dd>
                  </div>
                  </dl>
                  <button disabled={isRunningDryRun} onClick={() => void runDryRun()} type="button">
                    {isRunningDryRun ? 'Running dry run...' : 'Run safe dry run'}
                  </button>
                </>
              ) : (
                <p>Verify the image checksum, capacity, and target drive to unlock this review plan.</p>
              )}
            </div>

            {dryRunError === null ? null : <p className="status-message error-message">{dryRunError}</p>}

            {dryRunResult === null ? null : (
              <section aria-live="polite" className="dry-run-result">
                <h3>Dry run passed</h3>
                <p>
                  <strong>{dryRunResult.imageFileName}</strong> can be reviewed for{' '}
                  <strong>{dryRunResult.targetDisplayName}</strong>. No drive operation occurred.
                </p>
                <ul>
                  {dryRunResult.checks.map((check) => (
                    <li key={check}>{check}</li>
                  ))}
                </ul>
              </section>
            )}

            {dryRunResult === null ? null : (
              <section aria-labelledby="final-write-title" className="final-write">
                <h3 id="final-write-title">Final destructive confirmation</h3>
                <p>
                  This will overwrite <strong>{selectedDevice?.displayName}</strong> with{' '}
                  <strong>{isoImage?.fileName}</strong>. All existing data on that USB drive can be lost.
                </p>
                <label>
                  <span>Type “{finalErasePhrase}” to enable writing</span>
                  <input
                    autoComplete="off"
                    disabled={isWriting}
                    onChange={(event) => {
                      setFinalConfirmation(event.target.value);
                      setWriteResult(null);
                      setWriteError(null);
                    }}
                    placeholder={finalErasePhrase}
                    value={finalConfirmation}
                  />
                </label>
                <button disabled={!isWriteReady || isWriting} onClick={() => void startWriting()} type="button">
                  {isWriting ? 'Creating USB...' : isoImage?.compatibility?.isWindowsInstaller === true ? 'Erase and create Windows installer' : 'Erase and create USB'}
                </button>

                {isWriting ? (
                  <button className="secondary-button" onClick={() => void cancelWriting()} type="button">
                    Cancel writing
                  </button>
                ) : null}

                {writeProgress === null ? null : (
                  <div aria-live="polite" className="write-progress">
                    <p>
                      {writeProgress.phase === 'verifying'
                        ? 'Re-verifying image checksum'
                        : writeProgress.phase === 'preparing'
                          ? 'Preparing Windows installer volume'
                        : writeProgress.phase === 'checking-system-space'
                          ? 'Checking Windows conversion workspace'
                          : writeProgress.phase === 'copying'
                            ? 'Copying Windows installer files'
                          : writeProgress.phase === 'converting-installer'
                            ? 'Converting the oversized Windows ESD image'
                          : writeProgress.phase === 'splitting-installer'
                            ? 'Splitting the Windows image for FAT32'
                        : writeProgress.phase === 'writing'
                          ? 'Writing image to USB drive'
                          : writeProgress.phase === 'verifying-write'
                            ? 'Verifying written USB contents'
                            : writeProgress.phase === 'verifying-installer'
                              ? 'Verifying Windows installer structure'
                            : 'Write and verification completed'}
                    </p>
                    {writeProgress.phase === 'checking-system-space' || writeProgress.phase === 'converting-installer' || writeProgress.phase === 'splitting-installer' ? (
                      <>
                        <progress />
                        <span>{writeProgress.phase === 'checking-system-space' ? 'Confirming enough temporary storage before the USB is erased.' : 'Windows DISM is processing the installer. This can take several minutes.'}</span>
                      </>
                    ) : (
                      <>
                        <progress max={writeProgress.totalBytes} value={writeProgress.bytesProcessed} />
                        <span>
                          {formatBytes(writeProgress.bytesProcessed)} of {formatBytes(writeProgress.totalBytes)}
                        </span>
                      </>
                    )}
                  </div>
                )}

                {writeError === null ? null : <p className="status-message error-message">{writeError}</p>}

                {writeResult === null ? null : (
                  <>
                  <p className="write-success">
                    {writeResult.verificationKind === 'byte-for-byte'
                      ? `USB creation completed and verified: ${writeResult.imageFileName} was written to ${writeResult.targetDisplayName}.`
                      : `Windows installer creation completed: required BIOS, UEFI, boot image, and installation files were verified on ${writeResult.targetDisplayName}.`}
                    <br />
                    <code>Source SHA-256: {writeResult.verifiedSha256}</code>
                    <br />
                    {writeResult.verificationKind === 'byte-for-byte'
                      ? 'Switch directly to Verify USB for an independent check before opening the drive in Windows or booting it.'
                      : 'Windows installer media is filesystem-prepared and will not byte-for-byte match the source ISO.'}
                  </p>
                  <section aria-labelledby="boot-readiness-title" className="boot-readiness">
                    <div className="boot-readiness-heading">
                      <div><p className="eyebrow">Hardware validation</p><h3 id="boot-readiness-title">Boot-media readiness</h3></div>
                      <span className={`badge boot-test-${bootTestStatus ?? 'pending'}`}>{bootTestStatus === 'passed' ? 'Boot passed' : bootTestStatus === 'failed' ? 'Boot failed' : bootTestStatus === 'later' ? 'Test deferred' : 'Awaiting test'}</span>
                    </div>
                    <dl className="readiness-facts">
                      <div><dt>Firmware</dt><dd>{isoImage?.compatibility?.bootModes.join(' + ') || 'Not confirmed'}</dd></div>
                      <div><dt>Architecture</dt><dd>{isoImage?.compatibility?.architecture ?? 'Unknown'}</dd></div>
                      <div><dt>Secure Boot</dt><dd>{isoImage?.compatibility?.secureBoot.replaceAll('-', ' ') ?? 'Unknown'}</dd></div>
                      <div><dt>Media verification</dt><dd>{writeResult.verificationKind === 'byte-for-byte' ? 'Exact readback passed' : 'Installer structure passed'}</dd></div>
                    </dl>
                    <ol className="boot-checklist">
                      <li><span>1</span><div><strong>Safely eject the USB</strong><p>Wait for Windows to confirm the device can be removed.</p></div></li>
                      <li><span>2</span><div><strong>Open the firmware boot menu</strong><p>Restart and use your computer’s one-time boot-menu key.</p></div></li>
                      <li><span>3</span><div><strong>Match the expected firmware mode</strong><p>Choose {isoImage?.compatibility?.bootModes.includes('UEFI') === true ? 'the UEFI USB entry' : 'a compatible USB entry'} and adjust Secure Boot only if the image requires it.</p></div></li>
                      <li><span>4</span><div><strong>Confirm the live environment or installer opens</strong><p>Return to BootForge afterward and record the physical boot result.</p></div></li>
                    </ol>
                    <div className="boot-test-actions">
                      <button className="secondary-button" disabled={selectedDevice === null || isEjecting} onClick={() => { void safelyEjectSelectedUsb(); }} type="button">{isEjecting ? 'Ejecting...' : 'Safely eject USB'}</button>
                      <button className="secondary-button" onClick={() => { recordBootTest('later'); }} type="button">Test later</button>
                      <button onClick={() => { recordBootTest('passed'); }} type="button">Boot test passed</button>
                      <button className="danger-secondary" onClick={() => { recordBootTest('failed'); }} type="button">Boot test failed</button>
                      <button className="secondary-button" onClick={() => { void exportReadinessReport(); }} type="button">Export readiness report</button>
                    </div>
                    {bootTestStatus === 'failed' ? <p className="boot-test-guidance">Check firmware mode, image architecture, Secure Boot settings, and try another USB port before recreating the media.</p> : null}
                    {readinessMessage === null ? null : <p className="status-message readiness-message">{readinessMessage}</p>}
                  </section>
                  </>
                )}
              </section>
            )}
          </section>
        </section>
        )}
      </section>
    </main>
    </>
  );
}
