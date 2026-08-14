import { open } from 'node:fs/promises';

import type { BootArchitecture, BootImageCompatibility, BootImageFormat, BootMode } from '@securebootlabs/api';

const inspectionLimit = 64 * 1024 * 1024;
const sectorSize = 2048;

function inferArchitecture(fileName: string, searchableText: string): BootArchitecture {
  const value = `${fileName} ${searchableText}`.toLowerCase();

  if (/arm64|aarch64/.test(value)) return 'ARM64';
  if (/amd64|x86[_-]?64|x64/.test(value)) return 'x86_64';
  if (/i[3-6]86|\bx86\b/.test(value)) return 'x86';
  return 'unknown';
}

function containsMarker(buffer: Buffer, marker: string): boolean {
  const upperMarker = marker.toUpperCase();
  const ascii = buffer.toString('latin1').toUpperCase();
  const utf16le = Buffer.from(upperMarker, 'utf16le');
  const utf16be = Buffer.from(utf16le);

  for (let index = 0; index + 1 < utf16be.length; index += 2) {
    const codeUnit = utf16be.readUInt16LE(index);
    utf16be.writeUInt16BE(codeUnit, index);
  }

  return ascii.includes(upperMarker) || buffer.indexOf(utf16le) !== -1 || buffer.indexOf(utf16be) !== -1;
}

function detectWindowsInstaller(buffer: Buffer): boolean {
  if (containsMarker(buffer, 'BOOT.WIM') || containsMarker(buffer, 'INSTALL.WIM') || containsMarker(buffer, 'INSTALL.ESD')) {
    return true;
  }

  // Some Joliet/UDF Windows images do not expose WIM names in the primary
  // directory. Require the coherent root installer layout; BOOTMGR and a
  // generic SOURCES string alone can also appear inside Linux image payloads.
  return containsMarker(buffer, 'BOOTMGR') &&
    containsMarker(buffer, 'SOURCES') &&
    containsMarker(buffer, 'SETUP.EXE');
}

function inspectElTorito(buffer: Buffer): readonly BootMode[] {
  const modes = new Set<BootMode>();

  for (let sector = 16; sector < 64; sector += 1) {
    const offset = sector * sectorSize;

    if (offset + sectorSize > buffer.length) break;
    if (buffer[offset] !== 0 || buffer.toString('ascii', offset + 1, offset + 6) !== 'CD001') continue;
    if (!buffer.toString('ascii', offset + 7, offset + 39).trim().startsWith('EL TORITO')) continue;

    const catalogLba = buffer.readUInt32LE(offset + 71);
    const catalogOffset = catalogLba * sectorSize;

    if (catalogOffset + 64 > buffer.length) continue;
    const platform = buffer[catalogOffset + 1];
    if (buffer[catalogOffset + 32] === 0x88) modes.add(platform === 0xef ? 'UEFI' : 'Legacy BIOS');

    for (let entry = catalogOffset + 64; entry + 32 <= Math.min(buffer.length, catalogOffset + sectorSize); entry += 32) {
      const indicator = buffer[entry];
      if (indicator === 0x90 || indicator === 0x91) {
        const sectionPlatform = buffer[entry + 1];
        modes.add(sectionPlatform === 0xef ? 'UEFI' : 'Legacy BIOS');
      }
    }
  }

  return [...modes];
}

export async function inspectBootImage(
  filePath: string,
  fileName: string,
  format: BootImageFormat
): Promise<BootImageCompatibility> {
  const file = await open(filePath, 'r');
  const buffer = Buffer.alloc(inspectionLimit);
  let bytesRead = 0;

  try {
    ({ bytesRead } = await file.read(buffer, 0, buffer.length, 0));
  } finally {
    await file.close();
  }

  const sample = buffer.subarray(0, bytesRead);
  const hasMbrSignature = sample.length >= 512 && sample[510] === 0x55 && sample[511] === 0xaa;
  const hasPartitionEntry = sample.length >= 510 && sample.subarray(446, 510).some((value) => value !== 0);
  const hasGpt = sample.length >= 1024 && sample.toString('ascii', 512, 520) === 'EFI PART';
  const isIso9660 = sample.length >= 17 * sectorSize && sample.toString('ascii', 16 * sectorSize + 1, 16 * sectorSize + 6) === 'CD001';
  const elToritoModes = isIso9660 ? inspectElTorito(sample) : [];
  const hasUefiLoader = ['BOOTX64.EFI', 'BOOTIA32.EFI', 'BOOTAA64.EFI'].some((marker) => containsMarker(sample, marker));
  const hasSecureBootLoader = ['SHIMX64.EFI', 'SHIMAA64.EFI', 'MMX64.EFI'].some((marker) => containsMarker(sample, marker));
  const isWindowsInstaller = detectWindowsInstaller(sample);
  const bootModes = new Set<BootMode>(elToritoModes);

  if (hasUefiLoader || hasGpt) bootModes.add('UEFI');
  if (hasMbrSignature && hasPartitionEntry) bootModes.add('Legacy BIOS');

  const hybridIso = isIso9660 && hasMbrSignature && hasPartitionEntry;
  const imageType = isIso9660 ? (hybridIso ? 'hybrid-iso' : 'optical-iso') : format === 'raw-image' ? 'raw-disk-image' : 'unknown';
  const searchableText = sample.toString('latin1');
  const warnings: string[] = [];

  if (isIso9660 && !hybridIso && !isWindowsInstaller) warnings.push('No hybrid partition table was detected; this ISO may be intended for optical media only.');
  if (bootModes.size === 0) warnings.push('No recognized UEFI or Legacy BIOS boot metadata was detected.');
  if (!hasSecureBootLoader && !isWindowsInstaller) warnings.push('A common signed Secure Boot shim was not detected; Secure Boot may need to be disabled.');

  return {
    imageType,
    bootModes: [...bootModes],
    architecture: inferArchitecture(fileName, searchableText),
    secureBoot:
      hasSecureBootLoader || (isWindowsInstaller && hasUefiLoader)
        ? 'likely-supported'
        : isWindowsInstaller
          ? 'unknown'
          : isIso9660 || format === 'raw-image'
            ? 'not-detected'
            : 'unknown',
    isWindowsInstaller,
    summary:
      isWindowsInstaller
        ? 'Windows installer ISO detected. BootForge will use filesystem-aware USB preparation.'
        : bootModes.size === 0
        ? 'Boot compatibility could not be confirmed from the image metadata.'
        : `${[...bootModes].join(' and ')} boot metadata detected.`,
    warnings
  };
}
