import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { inspectBootImage } from './BootImageInspector.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporaryImage(name: string, contents: Buffer): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'bootforge-inspector-test-'));
  temporaryDirectories.push(directory);
  const path = join(directory, name);
  await writeFile(path, contents);
  return path;
}

describe('boot image compatibility inspector', () => {
  it('detects a partitioned raw image and architecture hint', async () => {
    const contents = Buffer.alloc(4096);
    contents[446 + 4] = 0x0c;
    contents[510] = 0x55;
    contents[511] = 0xaa;
    const path = await temporaryImage('appliance-x86_64.img', contents);

    const result = await inspectBootImage(path, 'appliance-x86_64.img', 'raw-image');

    expect(result.imageType).toBe('raw-disk-image');
    expect(result.bootModes).toContain('Legacy BIOS');
    expect(result.architecture).toBe('x86_64');
  });

  it('warns when an ISO has no hybrid partition table', async () => {
    const contents = Buffer.alloc(40 * 2048);
    const descriptor = 16 * 2048;
    contents[descriptor] = 1;
    contents.write('CD001', descriptor + 1, 'ascii');
    const path = await temporaryImage('optical.iso', contents);

    const result = await inspectBootImage(path, 'optical.iso', 'iso');

    expect(result.imageType).toBe('optical-iso');
    expect(result.warnings.some((warning) => warning.includes('optical media'))).toBe(true);
  });

  it('detects Windows installer file markers', async () => {
    const contents = Buffer.alloc(40 * 2048);
    const descriptor = 16 * 2048;
    contents[descriptor] = 1;
    contents.write('CD001', descriptor + 1, 'ascii');
    contents.write('SOURCES\\BOOT.WIM', descriptor + 256, 'ascii');
    const path = await temporaryImage('windows.iso', contents);

    const result = await inspectBootImage(path, 'windows.iso', 'iso');

    expect(result.isWindowsInstaller).toBe(true);
    expect(result.summary).toContain('filesystem-aware');
    expect(result.warnings.some((warning) => warning.includes('hybrid partition'))).toBe(false);
    expect(result.warnings.some((warning) => warning.includes('Secure Boot shim'))).toBe(false);
  });

  it('detects Joliet Windows installer markers encoded as UTF-16BE', async () => {
    const contents = Buffer.alloc(40 * 2048);
    const descriptor = 16 * 2048;
    contents[descriptor] = 1;
    contents.write('CD001', descriptor + 1, 'ascii');
    const bootManager = Buffer.from('\u0000B\u0000O\u0000O\u0000T\u0000M\u0000G\u0000R', 'latin1');
    const sources = Buffer.from('\u0000S\u0000O\u0000U\u0000R\u0000C\u0000E\u0000S', 'latin1');
    const setup = Buffer.from('\u0000S\u0000E\u0000T\u0000U\u0000P\u0000.\u0000E\u0000X\u0000E', 'latin1');
    bootManager.copy(contents, descriptor + 256);
    sources.copy(contents, descriptor + 512);
    setup.copy(contents, descriptor + 768);
    const path = await temporaryImage('windows-joliet.iso', contents);

    const result = await inspectBootImage(path, 'windows-joliet.iso', 'iso');

    expect(result.isWindowsInstaller).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('hybrid partition'))).toBe(false);
    expect(result.warnings.some((warning) => warning.includes('Secure Boot shim'))).toBe(false);
  });

  it('does not classify Linux payload text as a Windows installer', async () => {
    const contents = Buffer.alloc(40 * 2048);
    const descriptor = 16 * 2048;
    contents[descriptor] = 1;
    contents.write('CD001', descriptor + 1, 'ascii');
    contents.write('BOOTMGR SOURCES', descriptor + 256, 'ascii');
    const path = await temporaryImage('garuda-mokka.iso', contents);

    const result = await inspectBootImage(path, 'garuda-mokka.iso', 'iso');

    expect(result.isWindowsInstaller).toBe(false);
    expect(result.summary).not.toContain('Windows installer');
  });
});
