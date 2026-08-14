import { app, BrowserWindow } from 'electron';
import electronUpdater, { type UpdateInfo } from 'electron-updater';

import type {
  ApplicationUpdatePreferences,
  ApplicationUpdateStatus,
  UpdateChannel
} from '@securebootlabs/api';

import { getUpdateInstallBlockReason } from './UpdateSafety.js';

const { autoUpdater } = electronUpdater;
const automaticCheckIntervalMs = 4 * 60 * 60 * 1000;

function releaseNotesText(notes: UpdateInfo['releaseNotes']): string | null {
  if (typeof notes === 'string') return notes.trim() || null;
  if (!Array.isArray(notes)) return null;
  const text = notes.map((entry) => `${entry.version}: ${entry.note ?? ''}`).join('\n\n').trim();
  return text || null;
}

export class ApplicationUpdateService {
  private status: ApplicationUpdateStatus;
  private automaticCheckTimer: NodeJS.Timeout | null = null;
  private initialAutomaticCheckTimer: NodeJS.Timeout | null = null;
  private preferences: ApplicationUpdatePreferences = { automaticallyCheck: true, channel: 'alpha' };

  constructor(
    private readonly isOperationActive: () => boolean,
    private readonly packaged = app.isPackaged
  ) {
    this.status = {
      phase: packaged ? 'idle' : 'unsupported',
      currentVersion: app.getVersion(),
      availableVersion: null,
      releaseName: null,
      releaseNotes: null,
      percent: null,
      transferredBytes: null,
      totalBytes: null,
      bytesPerSecond: null,
      error: null
    };

    if (!packaged) return;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.autoRunAppAfterInstall = true;
    autoUpdater.fullChangelog = true;

    autoUpdater.on('checking-for-update', () => { this.update({ phase: 'checking', error: null }); });
    autoUpdater.on('update-available', (info) => { this.updateFromInfo('available', info); });
    autoUpdater.on('update-not-available', (info) => { this.updateFromInfo('not-available', info); });
    autoUpdater.on('download-progress', (progress) => {
      this.update({
        phase: 'downloading',
        percent: Math.max(0, Math.min(progress.percent, 100)),
        transferredBytes: progress.transferred,
        totalBytes: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
        error: null
      });
    });
    autoUpdater.on('update-downloaded', (info) => { this.updateFromInfo('downloaded', info); });
    autoUpdater.on('error', (error) => { this.update({ phase: 'error', error: error.message }); });
  }

  getStatus(): ApplicationUpdateStatus {
    return this.status;
  }

  setPreferences(preferences: ApplicationUpdatePreferences): ApplicationUpdateStatus {
    const channel = preferences.channel;
    this.preferences = { automaticallyCheck: preferences.automaticallyCheck, channel };
    if (this.packaged) this.configureChannel(channel);
    this.scheduleAutomaticChecks();
    return this.status;
  }

  async check(): Promise<ApplicationUpdateStatus> {
    this.ensurePackaged();
    if (this.status.phase === 'checking' || this.status.phase === 'downloading') return this.status;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      this.update({ phase: 'error', error: error instanceof Error ? error.message : 'The update check failed.' });
    }
    return this.status;
  }

  async download(): Promise<ApplicationUpdateStatus> {
    this.ensurePackaged();
    if (this.status.phase !== 'available' && this.status.phase !== 'error') {
      throw new Error('Check for a BootForge update before downloading it.');
    }
    this.update({ phase: 'downloading', percent: 0, transferredBytes: 0, totalBytes: null, bytesPerSecond: null, error: null });
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      this.update({ phase: 'error', error: error instanceof Error ? error.message : 'The update download failed.' });
    }
    return this.status;
  }

  install(): void {
    this.ensurePackaged();
    const reason = getUpdateInstallBlockReason(this.status.phase, this.isOperationActive());
    if (reason !== null) throw new Error(reason);
    autoUpdater.quitAndInstall(false, true);
  }

  dispose(): void {
    if (this.automaticCheckTimer !== null) clearInterval(this.automaticCheckTimer);
    if (this.initialAutomaticCheckTimer !== null) clearTimeout(this.initialAutomaticCheckTimer);
    this.automaticCheckTimer = null;
    this.initialAutomaticCheckTimer = null;
  }

  private configureChannel(channel: UpdateChannel): void {
    autoUpdater.channel = channel === 'stable' ? 'latest' : channel;
    autoUpdater.allowPrerelease = channel !== 'stable';
    autoUpdater.allowDowngrade = false;
  }

  private scheduleAutomaticChecks(): void {
    if (this.automaticCheckTimer !== null) clearInterval(this.automaticCheckTimer);
    if (this.initialAutomaticCheckTimer !== null) clearTimeout(this.initialAutomaticCheckTimer);
    this.automaticCheckTimer = null;
    this.initialAutomaticCheckTimer = null;
    if (!this.packaged || !this.preferences.automaticallyCheck) return;
    this.initialAutomaticCheckTimer = setTimeout(() => {
      this.initialAutomaticCheckTimer = null;
      void this.check();
    }, 3_000);
    this.initialAutomaticCheckTimer.unref();
    this.automaticCheckTimer = setInterval(() => { void this.check(); }, automaticCheckIntervalMs);
    this.automaticCheckTimer.unref();
  }

  private updateFromInfo(phase: 'available' | 'not-available' | 'downloaded', info: UpdateInfo): void {
    this.update({
      phase,
      availableVersion: phase === 'not-available' ? null : info.version,
      releaseName: info.releaseName ?? null,
      releaseNotes: releaseNotesText(info.releaseNotes),
      percent: phase === 'downloaded' ? 100 : null,
      error: null
    });
  }

  private update(changes: Partial<ApplicationUpdateStatus>): void {
    this.status = { ...this.status, ...changes };
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('application-update:status', this.status);
    }
  }

  private ensurePackaged(): void {
    if (!this.packaged) throw new Error('Application updates are available in installed BootForge builds only.');
  }
}
