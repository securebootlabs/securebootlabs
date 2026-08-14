import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { RestoreUsbRequest, RestoreUsbResult, UsbDevice } from '@securebootlabs/api';

import type { UsbDeviceService } from '../usb/UsbDeviceService.js';

const executeFile = promisify(execFile);

function normalizeConfirmation(value: string): string {
  return value.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

interface NativeCommandError extends Error {
  readonly stderr?: unknown;
}

function getRestoreFailure(error: unknown, elevatedDetail = ''): Error {
  const nativeStderr = error instanceof Error && 'stderr' in error ? (error as NativeCommandError).stderr : undefined;
  const stderr = `${typeof nativeStderr === 'string' ? nativeStderr : ''}\n${elevatedDetail}`;

  if (/access (?:is )?denied|administrator|elevation|privilege/i.test(stderr)) {
    return new Error('Windows did not grant administrator privileges for the USB restore. Approve the UAC prompt and try again.');
  }

  if (/canceled by the user|cancelled by the user|operation was canceled/i.test(stderr)) {
    return new Error('USB restore was cancelled at the Windows administrator prompt. No restore operation was started.');
  }

  if (/write protected|read-only/i.test(stderr)) {
    return new Error('Windows reports that the selected USB drive is write-protected.');
  }

  if (/in use|being used|dismount/i.test(stderr)) {
    return new Error('Windows could not restore the USB because a volume on it is still in use. Close any open files and try again.');
  }

  if (/not supported|unsupported|file system/i.test(stderr)) {
    return new Error('Windows could not create an exFAT volume on the selected USB drive.');
  }

  const safeDetail = elevatedDetail.replaceAll(/[\r\n]+/g, ' ').trim().slice(0, 240);

  return new Error(
    safeDetail.length > 0
      ? `Windows could not safely restore the selected USB drive: ${safeDetail}`
      : 'Windows could not safely restore the selected USB drive.'
  );
}

export function getRestoreDiskIndex(deviceId: string): string {
  const match = /^windows-usb-disk-(\d+)$/.exec(deviceId);

  if (match?.[1] === undefined) {
    throw new Error('BootForge can only restore a USB drive that Windows identifies as a physical disk.');
  }

  return match[1];
}

async function resolveRestoreDiskIndex(deviceId: string): Promise<string> {
  const directMatch = /^windows-usb-disk-(\d+)$/.exec(deviceId);

  if (directMatch?.[1] !== undefined) {
    return directMatch[1];
  }

  const volumeMatch = /^windows-usb-volume-([A-Z]:)$/i.exec(deviceId);

  if (volumeMatch?.[1] === undefined) {
    throw new Error('BootForge could not safely resolve this removable drive to a physical disk.');
  }

  const resolveVolumeScript = `
$ErrorActionPreference = 'Stop'
$volumeLetter = [Environment]::GetEnvironmentVariable('BOOTFORGE_RESTORE_VOLUME')
if ($volumeLetter -notmatch '^[A-Z]:$') { throw 'Invalid restore volume.' }
$volume = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$volumeLetter'"
if ($null -eq $volume -or $volume.DriveType -ne 2) { throw 'Selected removable volume was not found.' }
$partition = @(Get-CimAssociatedInstance -InputObject $volume -Association Win32_LogicalDiskToPartition | Select-Object -First 1)[0]
if ($null -eq $partition) { throw 'Selected removable volume has no disk partition.' }
$physicalDisk = @(Get-CimAssociatedInstance -InputObject $partition -Association Win32_DiskDriveToDiskPartition | Select-Object -First 1)[0]
if ($null -eq $physicalDisk) { throw 'Selected removable volume has no physical disk.' }
[int]$physicalDisk.Index
`;

  try {
    const { stdout } = await executeFile(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', resolveVolumeScript],
      {
        encoding: 'utf8',
        env: { ...process.env, BOOTFORGE_RESTORE_VOLUME: volumeMatch[1].toUpperCase() },
        windowsHide: true
      }
    );
    const diskIndex = stdout.trim();

    if (/^\d+$/.test(diskIndex)) {
      return diskIndex;
    }
  } catch {
    // The renderer never receives native command details or a guessed target.
  }

  throw new Error('BootForge could not safely resolve this removable drive to a physical disk.');
}

export function validateRestoreRequest(request: RestoreUsbRequest, target: UsbDevice | undefined): asserts target is UsbDevice {
  if (typeof request.targetDeviceId !== 'string' || request.targetDeviceId.length === 0) {
    throw new Error('Choose a USB drive before restoring it.');
  }

  if (target === undefined) {
    throw new Error('The selected USB drive is no longer connected. Refresh and select it again.');
  }

  if (
    typeof request.finalConfirmation !== 'string' ||
    normalizeConfirmation(request.finalConfirmation) !== normalizeConfirmation(`RESTORE ${target.displayName}`)
  ) {
    throw new Error('The final restore confirmation does not match the selected USB drive.');
  }
}

const restoreScript = `
$ErrorActionPreference = 'Stop'
$resultPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_RESTORE_RESULT')
try {
$diskNumberText = [Environment]::GetEnvironmentVariable('BOOTFORGE_RESTORE_DISK')
if ($diskNumberText -notmatch '^\\d+$') { throw 'Invalid restore target.' }
$diskNumber = [int]$diskNumberText
$disk = Get-Disk -Number $diskNumber -ErrorAction Stop
$physicalDisk = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
$isUsb = $disk.BusType -eq 'USB' -or $physicalDisk.InterfaceType -eq 'USB' -or $physicalDisk.PNPDeviceID -like 'USB*'
if (-not $isUsb) { throw 'BootForge will only restore a disk connected over USB.' }
if ($disk.IsBoot -or $disk.IsSystem) { throw 'BootForge will not restore a boot or system disk.' }
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Administrator privileges are required to restore a USB drive.'
}
if ($disk.IsOffline) { Set-Disk -Number $diskNumber -IsOffline $false -ErrorAction Stop }
if ($disk.IsReadOnly) { Set-Disk -Number $diskNumber -IsReadOnly $false -ErrorAction Stop }
Clear-Disk -Number $diskNumber -RemoveData -RemoveOEM -Confirm:$false -ErrorAction Stop
$disk = Get-Disk -Number $diskNumber -ErrorAction Stop
if ($disk.PartitionStyle -eq 'RAW') {
  Initialize-Disk -Number $diskNumber -PartitionStyle GPT -ErrorAction Stop
} elseif ($disk.PartitionStyle -ne 'GPT' -and $disk.PartitionStyle -ne 'MBR') {
  throw "BootForge cannot safely reuse the disk's $($disk.PartitionStyle) partition style."
}
$partition = New-Partition -DiskNumber $diskNumber -UseMaximumSize -AssignDriveLetter -ErrorAction Stop
$partition | Format-Volume -FileSystem exFAT -NewFileSystemLabel 'BOOTFORGE USB' -Confirm:$false -Force -ErrorAction Stop | Out-Null
Update-HostStorageCache -ErrorAction SilentlyContinue
  Set-Content -LiteralPath $resultPath -Value 'OK' -Encoding UTF8
} catch {
  Set-Content -LiteralPath $resultPath -Value $_.Exception.Message -Encoding UTF8
  exit 1
}
`;

const elevationLauncherScript = `
$ErrorActionPreference = 'Stop'
$encodedCommand = [Environment]::GetEnvironmentVariable('BOOTFORGE_RESTORE_COMMAND')
if ($encodedCommand -notmatch '^[A-Za-z0-9+/=]+$') { throw 'Invalid restore command.' }
$process = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @(
  '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', $encodedCommand
)
if ($process.ExitCode -ne 0) { throw "Elevated USB restore failed with exit code $($process.ExitCode)." }
`;

/** Destructive restore path. Target identity and safety are rechecked immediately before formatting. */
export class RestoreUsbService {
  private isRestoring = false;

  constructor(private readonly usbDeviceService: UsbDeviceService) {}

  async restore(request: RestoreUsbRequest): Promise<RestoreUsbResult> {
    if (this.isRestoring) {
      throw new Error('A USB restore task is already running.');
    }

    this.isRestoring = true;

    try {
      const devices = await this.usbDeviceService.listDevices();
      const target = devices.find((device) => device.id === request.targetDeviceId);
      validateRestoreRequest(request, target);
      const diskIndex = await resolveRestoreDiskIndex(target.id);
      const resultPath = join(tmpdir(), `bootforge-restore-${randomUUID()}.result`);

      try {
        const encodedRestoreCommand = Buffer.from(restoreScript, 'utf16le').toString('base64');

        await executeFile(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', elevationLauncherScript],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              BOOTFORGE_RESTORE_COMMAND: encodedRestoreCommand,
              BOOTFORGE_RESTORE_DISK: diskIndex,
              BOOTFORGE_RESTORE_RESULT: resultPath
            },
            windowsHide: true
          }
        );
      } catch (error) {
        const elevatedDetail = await readFile(resultPath, 'utf8').catch(() => '');
        throw getRestoreFailure(error, elevatedDetail);
      } finally {
        await rm(resultPath, { force: true }).catch(() => undefined);
      }

      return { targetDisplayName: target.displayName, filesystem: 'exFAT' };
    } finally {
      this.isRestoring = false;
    }
  }
}
