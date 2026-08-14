import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type {
  CreationWriteProgress,
  CreationWriteRequest,
  CreationWriteResult,
  IsoImage,
  UsbDevice
} from '@securebootlabs/api';

import type { IsoImageService } from '../iso/IsoImageService.js';
import type { UsbDeviceService } from '../usb/UsbDeviceService.js';
import { writeWindowsInstaller } from './WindowsInstallerWriteService.js';

const blockSize = 4 * 1024 * 1024;
const executeFile = promisify(execFile);

function normalizeChecksum(value: string): string {
  return value.replaceAll(/\s/g, '').toLowerCase();
}

function normalizeConfirmation(value: string): string {
  return value.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Writing was cancelled. The USB drive may contain a partial image and must not be used.');
  }
}

interface PhysicalDriveTarget {
  readonly diskIndex: string;
  readonly path: string;
}

function toPhysicalDriveTarget(diskIndex: string): PhysicalDriveTarget {
  return { diskIndex, path: `\\\\.\\PhysicalDrive${diskIndex}` };
}

async function getPhysicalDriveTarget(deviceId: string): Promise<PhysicalDriveTarget> {
  const match = /^windows-usb-disk-(\d+)$/.exec(deviceId);

  if (match !== null) {
    const [, diskIndex] = match;

    if (diskIndex === undefined) {
      throw new Error('BootForge could not safely resolve this removable drive to a physical disk.');
    }

    return toPhysicalDriveTarget(diskIndex);
  }

  const volumeMatch = /^windows-usb-volume-([A-Z]:)$/i.exec(deviceId);

  if (volumeMatch === null || volumeMatch[1] === undefined) {
    throw new Error('BootForge could not safely resolve this removable drive to a physical disk.');
  }

  const volumeLetter = volumeMatch[1].toUpperCase();
  const resolveVolumeScript = `
$ErrorActionPreference = 'Stop'
$volume = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${volumeLetter}'"
if ($null -eq $volume) { throw 'Selected removable volume was not found.' }
$partition = @(Get-CimAssociatedInstance -InputObject $volume -Association Win32_LogicalDiskToPartition | Select-Object -First 1)[0]
if ($null -eq $partition) { throw 'Selected removable volume has no disk partition.' }
$disk = @(Get-CimAssociatedInstance -InputObject $partition -Association Win32_DiskDriveToDiskPartition | Select-Object -First 1)[0]
if ($null -eq $disk) { throw 'Selected removable volume has no physical disk.' }
[int]$disk.Index
`;
  const { stdout } = await executeFile(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', resolveVolumeScript],
    { encoding: 'utf8', windowsHide: true }
  );
  const diskIndex = stdout.trim();

  if (!/^\d+$/.test(diskIndex)) {
    throw new Error('BootForge could not safely resolve this removable drive to a physical disk.');
  }

  return toPhysicalDriveTarget(diskIndex);
}

async function dismountTargetVolumes(diskIndex: string): Promise<void> {
  const dismountScript = `
$ErrorActionPreference = 'Stop'
$disk = Get-Disk -Number ${diskIndex}
if ($disk.IsBoot -or $disk.IsSystem) { throw 'BootForge will not change the state of a system disk.' }
$driveLetters = @(Get-Partition -DiskNumber ${diskIndex} | Where-Object { $null -ne $_.DriveLetter } | Select-Object -ExpandProperty DriveLetter)
foreach ($driveLetter in $driveLetters) {
  & fsutil.exe volume dismount "$($driveLetter):"
  if ($LASTEXITCODE -ne 0) { throw "Windows could not dismount $($driveLetter):" }
}
`;

  await executeFile(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', dismountScript],
    { encoding: 'utf8', windowsHide: true }
  );
}

function validatePlan(
  request: CreationWriteRequest,
  image: IsoImage | null,
  target: UsbDevice | undefined
): asserts image is IsoImage & { readonly filePath: string } {
  if (image === null) {
    throw new Error('Choose a boot image before creating a USB drive.');
  }

  if (image.format === 'compressed-raw-image') {
    throw new Error('Choose the extracted .img file before creating a USB drive.');
  }

  if (target === undefined) {
    throw new Error('The selected USB drive is no longer connected. Refresh and select it again.');
  }

  if (image.sizeBytes > target.capacityBytes) {
    throw new Error('The selected boot image is larger than the selected USB drive.');
  }

  if (normalizeChecksum(request.expectedSha256) !== (image.sourceSha256 ?? image.sha256)) {
    throw new Error('The provided checksum does not match the selected boot image.');
  }

  if (
    typeof request.finalConfirmation !== 'string' ||
    normalizeConfirmation(request.finalConfirmation) !== normalizeConfirmation(`ERASE ${target.displayName}`)
  ) {
    throw new Error('The final erase confirmation does not match the selected USB drive.');
  }
}

async function hashImage(
  image: IsoImage & { readonly filePath: string },
  signal: AbortSignal,
  reportProgress: (progress: CreationWriteProgress) => void
): Promise<void> {
  const source = await open(image.filePath, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(blockSize);
  let position = 0;

  try {
    while (position < image.sizeBytes) {
      throwIfCancelled(signal);
      const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, image.sizeBytes - position), position);

      if (bytesRead === 0) {
        throw new Error('The selected boot image changed while it was being verified.');
      }

      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
      reportProgress({ phase: 'verifying', bytesProcessed: position, totalBytes: image.sizeBytes });
    }
  } finally {
    await source.close();
  }

  if (hash.digest('hex') !== image.sha256) {
    throw new Error('The selected boot image changed after preflight. No USB drive was written.');
  }
}

async function writeImage(
  image: IsoImage & { readonly filePath: string },
  physicalDriveTarget: PhysicalDriveTarget,
  signal: AbortSignal,
  reportProgress: (progress: CreationWriteProgress) => void
): Promise<string> {
  const nativeWriterScript = `
$ErrorActionPreference = 'Stop'
$sourcePath = [Environment]::GetEnvironmentVariable('BOOTFORGE_SOURCE_PATH')
$targetPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_TARGET_PATH')
$imageSize = [Int64]::Parse([Environment]::GetEnvironmentVariable('BOOTFORGE_IMAGE_SIZE'))
$diskNumberText = [Environment]::GetEnvironmentVariable('BOOTFORGE_DISK_INDEX')
$cancelPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_CANCEL_PATH')
$progressPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_PROGRESS_PATH')
$errorPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_ERROR_PATH')
$phase = 'validating target'
try {
if ($diskNumberText -notmatch '^[0-9]+$') { throw 'Invalid physical disk target.' }
$diskNumber = [int]$diskNumberText
$disk = Get-Disk -Number $diskNumber -ErrorAction Stop
$physicalDisk = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
$isUsb = $disk.BusType -eq 'USB' -or $physicalDisk.InterfaceType -eq 'USB' -or $physicalDisk.PNPDeviceID -like 'USB*'
if (-not $isUsb) { throw 'BootForge will only write to a disk connected over USB.' }
if ($disk.IsBoot -or $disk.IsSystem) { throw 'BootForge will not write to a boot or system disk.' }
if ($disk.IsOffline) { Set-Disk -Number $diskNumber -IsOffline $false -ErrorAction Stop }
if ($disk.IsReadOnly) { Set-Disk -Number $diskNumber -IsReadOnly $false -ErrorAction Stop }
Clear-Disk -Number $diskNumber -RemoveData -RemoveOEM -Confirm:$false -ErrorAction Stop
Update-HostStorageCache -ErrorAction SilentlyContinue
$nativeIoSource = @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

public static class BootForgeRawIo {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(
        string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ReadFile(
        SafeFileHandle handle, byte[] buffer, uint bytesToRead, out uint bytesRead, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool WriteFile(
        SafeFileHandle handle, byte[] buffer, uint bytesToWrite, out uint bytesWritten, IntPtr overlapped);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FlushFileBuffers(SafeFileHandle handle);

    public static void WriteImage(string sourcePath, string targetPath, string progressPath, string cancelPath) {
        const uint GENERIC_WRITE = 0x40000000;
        const uint FILE_SHARE_READ = 1;
        const uint FILE_SHARE_WRITE = 2;
        const uint OPEN_EXISTING = 3;
        using (FileStream source = new FileStream(sourcePath, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (SafeFileHandle target = CreateFile(targetPath, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                   IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero)) {
            if (target.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            byte[] buffer = new byte[4194304];
            long written = 0;
            int count;
            while ((count = source.Read(buffer, 0, buffer.Length)) > 0) {
                if (File.Exists(cancelPath)) throw new OperationCanceledException("Writing was cancelled by the user.");
                uint bytesWritten;
                if (!WriteFile(target, buffer, (uint)count, out bytesWritten, IntPtr.Zero))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (bytesWritten != count) throw new IOException("Windows completed only part of a raw USB write block.");
                written += bytesWritten;
                File.AppendAllText(progressPath, "PROGRESS:" + written + Environment.NewLine);
            }
            if (!FlushFileBuffers(target)) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }

    public static string HashPrefix(string path, long length, string progressPath, string cancelPath) {
        const uint GENERIC_READ = 0x80000000;
        const uint FILE_SHARE_READ = 1;
        const uint FILE_SHARE_WRITE = 2;
        const uint OPEN_EXISTING = 3;
        using (SafeFileHandle handle = CreateFile(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                   IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            using (SHA256 sha = SHA256.Create()) {
                byte[] buffer = new byte[4194304];
                long verified = 0;
                while (verified < length) {
                    if (File.Exists(cancelPath)) throw new OperationCanceledException("Verification was cancelled by the user.");
                    uint requested = (uint)Math.Min(buffer.Length, length - verified);
                    uint bytesRead;
                    if (!ReadFile(handle, buffer, requested, out bytesRead, IntPtr.Zero))
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                    if (bytesRead == 0) throw new EndOfStreamException("The USB ended before all written bytes could be verified.");
                    sha.TransformBlock(buffer, 0, (int)bytesRead, buffer, 0);
                    verified += bytesRead;
                    File.AppendAllText(progressPath, "VERIFY_PROGRESS:" + verified + Environment.NewLine);
                }
                sha.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                return BitConverter.ToString(sha.Hash).Replace("-", "").ToLowerInvariant();
            }
        }
    }
}
'@
$phase = 'loading native USB I/O'
Add-Type -TypeDefinition $nativeIoSource -Language CSharp
$phase = 'writing physical USB'
[BootForgeRawIo]::WriteImage($sourcePath, $targetPath, $progressPath, $cancelPath)
$phase = 'reading physical USB for verification'
$digest = [BootForgeRawIo]::HashPrefix($targetPath, $imageSize, $progressPath, $cancelPath)
Add-Content -LiteralPath $progressPath -Value "VERIFY_HASH:$digest" -Encoding ASCII
} catch {
  Set-Content -LiteralPath $errorPath -Value "$($phase): $($_.Exception.Message)" -Encoding UTF8
  exit 1
}
`;

  const elevationLauncherScript = `
$ErrorActionPreference = 'Stop'
$encodedCommand = [Environment]::GetEnvironmentVariable('BOOTFORGE_WRITE_COMMAND')
if ($encodedCommand -notmatch '^[A-Za-z0-9+/=]+$') { throw 'Invalid writer command.' }
$process = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @(
  '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', $encodedCommand
)
exit $process.ExitCode
`;

  const operationId = randomUUID();
  const progressPath = join(tmpdir(), `bootforge-write-${operationId}.progress`);
  const errorPath = join(tmpdir(), `bootforge-write-${operationId}.error`);
  const cancelPath = join(tmpdir(), `bootforge-write-${operationId}.cancel`);
  const encodedWriterCommand = Buffer.from(nativeWriterScript, 'utf16le').toString('base64');

  return new Promise<string>((resolve, reject) => {
    let processedProgressLength = 0;
    let progressRemainder = '';
    let launcherError = '';
    let verifiedSha256: string | null = null;
    const processProgress = async (): Promise<void> => {
      const progressOutput = await readFile(progressPath, 'utf8').catch(() => '');
      const newOutput = progressOutput.slice(processedProgressLength);
      processedProgressLength = progressOutput.length;

      const progressLines = `${progressRemainder}${newOutput}`.split(/\r?\n/);
      progressRemainder = progressLines.pop() ?? '';

      for (const line of progressLines) {
        const match = /^PROGRESS:(\d+)$/.exec(line.trim());

        if (match?.[1] !== undefined) {
          reportProgress({ phase: 'writing', bytesProcessed: Number(match[1]), totalBytes: image.sizeBytes });
          continue;
        }

        const verifyProgressMatch = /^VERIFY_PROGRESS:(\d+)$/.exec(line.trim());

        if (verifyProgressMatch?.[1] !== undefined) {
          reportProgress({
            phase: 'verifying-write',
            bytesProcessed: Number(verifyProgressMatch[1]),
            totalBytes: image.sizeBytes
          });
          continue;
        }

        const verifyHashMatch = /^VERIFY_HASH:([a-f0-9]{64})$/.exec(line.trim());

        if (verifyHashMatch?.[1] !== undefined) {
          verifiedSha256 = verifyHashMatch[1];
        }
      }
    };
    const writer = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', elevationLauncherScript],
      {
        env: {
          ...process.env,
          BOOTFORGE_WRITE_COMMAND: encodedWriterCommand,
          BOOTFORGE_SOURCE_PATH: image.filePath,
          BOOTFORGE_TARGET_PATH: physicalDriveTarget.path,
          BOOTFORGE_DISK_INDEX: physicalDriveTarget.diskIndex,
          BOOTFORGE_IMAGE_SIZE: image.sizeBytes.toString(),
          BOOTFORGE_PROGRESS_PATH: progressPath,
          BOOTFORGE_ERROR_PATH: errorPath,
          BOOTFORGE_CANCEL_PATH: cancelPath
        },
        windowsHide: true
      }
    );
    const cancelWriter = (): void => {
      void writeFile(cancelPath, 'cancel', 'utf8');
    };
    const progressTimer = setInterval(() => void processProgress(), 250);

    signal.addEventListener('abort', cancelWriter, { once: true });
    writer.stderr.setEncoding('utf8');
    writer.stderr.on('data', (chunk: string) => {
      launcherError += chunk;
    });
    writer.once('error', () => {
      clearInterval(progressTimer);
      signal.removeEventListener('abort', cancelWriter);
      reject(new Error('Windows could not start the native USB writer.'));
    });
    writer.once('close', (exitCode) => {
      void (async (): Promise<void> => {
      clearInterval(progressTimer);
      signal.removeEventListener('abort', cancelWriter);
      await processProgress();
      const nativeError = `${launcherError}\n${await readFile(errorPath, 'utf8').catch(() => '')}`
        .replaceAll(/[\r\n]+/g, ' ')
        .trim();
      await Promise.all([
        rm(progressPath, { force: true }),
        rm(errorPath, { force: true }),
        rm(cancelPath, { force: true })
      ]).catch(() => undefined);

      if (signal.aborted) {
        reject(new Error('Writing was cancelled. The USB drive may contain a partial image and must not be used.'));
      } else if (exitCode === 0 && verifiedSha256 !== null) {
        resolve(verifiedSha256);
      } else {
        reject(
          new Error(
            nativeError.length > 0
              ? `Windows could not write the image to the selected USB drive: ${nativeError.slice(0, 300)}`
              : 'Windows could not write the image to the selected USB drive. Approve the administrator prompt and try again.'
          )
        );
      }
      })();
    });
  });
}

/**
 * The only write-capable service. It accepts a freshly enumerated physical USB
 * disk, re-verifies the image first, and writes only that image's bytes.
 */
export class CreationWriteService {
  private activeController: AbortController | null = null;

  constructor(
    private readonly isoImageService: IsoImageService,
    private readonly usbDeviceService: UsbDeviceService
  ) {}

  cancel(): void {
    this.activeController?.abort();
  }

  async write(
    request: CreationWriteRequest,
    reportProgress: (progress: CreationWriteProgress) => void
  ): Promise<CreationWriteResult> {
    if (this.activeController !== null) {
      throw new Error('A USB creation task is already running.');
    }

    const controller = new AbortController();
    this.activeController = controller;

    try {
      const devices = await this.usbDeviceService.listDevices();
      const target = devices.find((device) => device.id === request.targetDeviceId);
      const image = this.isoImageService.getSelectedImage();
      validatePlan(request, image, target);

      if (target === undefined) {
        throw new Error('The selected USB drive is no longer connected. Refresh and select it again.');
      }

      const physicalDriveTarget = await getPhysicalDriveTarget(target.id);

      await hashImage(image, controller.signal, reportProgress);
      throwIfCancelled(controller.signal);

      if (image.format === 'iso' && image.compatibility?.isWindowsInstaller === true) {
        const windowsResult = await writeWindowsInstaller(
          image,
          physicalDriveTarget.diskIndex,
          controller.signal,
          reportProgress
        );
        reportProgress({ phase: 'complete', bytesProcessed: windowsResult.bytesCopied, totalBytes: windowsResult.bytesCopied });
        return {
          imageFileName: image.fileName,
          targetDisplayName: target.displayName,
          bytesWritten: windowsResult.bytesCopied,
          verifiedSha256: image.sha256,
          verificationKind: 'windows-installer-structure'
        };
      }

      await dismountTargetVolumes(physicalDriveTarget.diskIndex);

      const verifiedSha256 = await writeImage(image, physicalDriveTarget, controller.signal, reportProgress);

      if (verifiedSha256 !== image.sha256) {
        throw new Error('Post-write verification failed. The USB contents do not match the selected image.');
      }

      reportProgress({ phase: 'complete', bytesProcessed: image.sizeBytes, totalBytes: image.sizeBytes });

      return {
        imageFileName: image.fileName,
        targetDisplayName: target.displayName,
        bytesWritten: image.sizeBytes,
        verifiedSha256,
        verificationKind: 'byte-for-byte'
      };
    } finally {
      this.activeController = null;
    }
  }
}
