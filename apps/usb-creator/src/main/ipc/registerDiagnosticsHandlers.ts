import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { readdir, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { tmpdir } from 'node:os';

import type { DiagnosticsCleanupResult, DiagnosticsSnapshot } from '@securebootlabs/api';

import { isWindowOperationActive } from './registerWindowControlHandlers.js';

const staleAgeMs = 60 * 60 * 1000;
const ownedTemporaryName = /^bootforge-(?:windows|verify|write|restore|ventoy)-/;

async function listStaleTemporaryItems(): Promise<readonly { path: string; size: number }[]> {
  const root = tmpdir();
  const entries = await readdir(root, { withFileTypes: true });
  const candidates = entries.filter((entry) => ownedTemporaryName.test(entry.name));
  const items = await Promise.all(candidates.map(async (entry) => {
    const path = join(root, entry.name);
    const metadata = await stat(path).catch(() => null);
    if (metadata === null || Date.now() - metadata.mtimeMs < staleAgeMs) return null;
    return { path, size: metadata.size };
  }));
  return items.filter((item): item is { path: string; size: number } => item !== null);
}

async function snapshot(): Promise<DiagnosticsSnapshot> {
  const filesystem = await statfs(tmpdir());
  const staleItems = await listStaleTemporaryItems();
  return {
    appVersion: app.getVersion(),
    platform: process.platform,
    architecture: process.arch,
    bundledComponents: [{ name: 'Ventoy', version: '1.1.12', license: 'GPL-3.0-or-later' }],
    temporaryVolume: parse(tmpdir()).root,
    temporaryFreeBytes: filesystem.bavail * filesystem.bsize,
    staleTemporaryItems: staleItems.length,
    staleTemporaryBytes: staleItems.reduce((total, item) => total + item.size, 0)
  };
}

export function registerDiagnosticsHandlers(): void {
  ipcMain.handle('diagnostics:snapshot', () => snapshot());
  ipcMain.handle('diagnostics:cleanup', async (event): Promise<DiagnosticsCleanupResult> => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window === null || isWindowOperationActive(window)) throw new Error('Wait for the active BootForge operation to finish before cleaning temporary files.');
    const items = await listStaleTemporaryItems();
    await Promise.all(items.map((item) => rm(item.path, { recursive: true, force: true })));
    return { removedItems: items.length, removedBytes: items.reduce((total, item) => total + item.size, 0) };
  });
  ipcMain.handle('diagnostics:export', async (event, report: unknown): Promise<boolean> => {
    if (typeof report !== 'string' || report.length === 0 || report.length > 1_000_000) throw new Error('The diagnostic report is invalid.');
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window === null) throw new Error('BootForge could not open the export dialog.');
    const result = await dialog.showSaveDialog(window, {
      title: 'Export BootForge diagnostics',
      defaultPath: `bootforge-diagnostics-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON report', extensions: ['json'] }]
    });
    if (result.canceled) return false;
    await writeFile(result.filePath, report, 'utf8');
    return true;
  });
}
