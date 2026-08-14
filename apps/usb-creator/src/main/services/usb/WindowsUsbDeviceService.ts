import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { UsbDevice, UsbFilesystem, UsbPartitionScheme } from '@securebootlabs/api';

import type { UsbDeviceService } from './UsbDeviceService.js';

const executeFile = promisify(execFile);

const powershellInventoryScript = `
$ErrorActionPreference = 'Stop'

$storageDisks = @(Get-Disk -ErrorAction SilentlyContinue)
$usbDiskNumbers = @($storageDisks | Where-Object { $_.BusType -eq 'USB' } | Select-Object -ExpandProperty Number)
$devices = @(Get-CimInstance Win32_DiskDrive | Where-Object {
  $_.InterfaceType -eq 'USB' -or $_.PNPDeviceID -like 'USB*' -or $usbDiskNumbers -contains [uint32]$_.Index
} | ForEach-Object {
  $disk = $_
  $storageDisk = $storageDisks | Where-Object { $_.Number -eq [uint32]$disk.Index } | Select-Object -First 1
  $partitions = @(Get-CimAssociatedInstance -InputObject $disk -Association Win32_DiskDriveToDiskPartition -ErrorAction SilentlyContinue)
  $logicalDisks = @(
    foreach ($partition in $partitions) {
      Get-CimAssociatedInstance -InputObject $partition -Association Win32_LogicalDiskToPartition -ErrorAction SilentlyContinue
    }
  )
  $logicalDisk = $logicalDisks | Select-Object -First 1
  $hasBootPartition = @($partitions | Where-Object { $_.IsActive -or $_.Type -eq 'System' }).Count -gt 0
  $displayName = if ([string]::IsNullOrWhiteSpace($disk.Model)) { "USB disk $($disk.Index)" } else { $disk.Model.Trim() }

  [PSCustomObject]@{
    Id = "disk-$($disk.Index)"
    DisplayName = $displayName
    Manufacturer = $disk.Manufacturer
    CapacityBytes = [Int64]$disk.Size
    Filesystem = if ($null -eq $logicalDisk) { $null } else { $logicalDisk.FileSystem }
    PartitionScheme = if ($null -eq $storageDisk) { $null } else { [string]$storageDisk.PartitionStyle }
    IsBootable = $hasBootPartition
  }
})

if ($devices.Count -eq 0) {
  $devices = @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 2 } | ForEach-Object {
    $volume = $_
    $displayName = if ([string]::IsNullOrWhiteSpace($volume.VolumeName)) {
      "Removable drive ($($volume.DeviceID))"
    } else {
      "$($volume.VolumeName.Trim()) ($($volume.DeviceID))"
    }

    [PSCustomObject]@{
      Id = "volume-$($volume.DeviceID)"
      DisplayName = $displayName
      Manufacturer = $null
      CapacityBytes = [Int64]$volume.Size
      Filesystem = $volume.FileSystem
      PartitionScheme = $null
      IsBootable = $false
    }
  })
}

ConvertTo-Json -InputObject $devices -Compress -Depth 3
`;

interface WindowsDiskRecord {
  readonly Id?: unknown;
  readonly DisplayName?: unknown;
  readonly Manufacturer?: unknown;
  readonly CapacityBytes?: unknown;
  readonly Filesystem?: unknown;
  readonly PartitionScheme?: unknown;
  readonly IsBootable?: unknown;
}

function toOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmedValue = value.trim();

  return trimmedValue.length === 0 ? null : trimmedValue;
}

function toCapacityBytes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return null;
  }

  return value;
}

function toFilesystem(value: unknown): UsbFilesystem | null {
  switch (toOptionalString(value)?.toUpperCase()) {
    case 'EXFAT':
      return 'exFAT';
    case 'FAT32':
      return 'FAT32';
    case 'NTFS':
      return 'NTFS';
    default:
      return null;
  }
}

function toPartitionScheme(value: unknown): UsbPartitionScheme | null {
  switch (toOptionalString(value)?.toUpperCase()) {
    case 'GPT':
      return 'GPT';
    case 'MBR':
      return 'MBR';
    default:
      return null;
  }
}

function toUsbDevice(record: WindowsDiskRecord): UsbDevice | null {
  const id = toOptionalString(record.Id);
  const displayName = toOptionalString(record.DisplayName);
  const capacityBytes = toCapacityBytes(record.CapacityBytes);

  if (id === null || displayName === null || capacityBytes === null) {
    return null;
  }

  return {
    id: `windows-usb-${id}`,
    displayName,
    manufacturer: toOptionalString(record.Manufacturer),
    capacityBytes,
    filesystem: toFilesystem(record.Filesystem),
    partitionScheme: toPartitionScheme(record.PartitionScheme),
    isBootable: record.IsBootable === true
  };
}

export function parseWindowsUsbDeviceInventory(output: string): readonly UsbDevice[] {
  if (output.trim().length === 0) {
    return [];
  }

  const parsed: unknown = JSON.parse(output);
  const records: readonly unknown[] = Array.isArray(parsed) ? parsed : [parsed];

  return records.flatMap((record) => {
    if (record === null || typeof record !== 'object') {
      return [];
    }

    const device = toUsbDevice(record);

    return device === null ? [] : [device];
  });
}

/**
 * Windows Storage cmdlets are used exclusively for inventory. The command is
 * fixed, runs without a profile, accepts no renderer input, and has no write
 * cmdlets such as Format-Volume, Clear-Disk, or Set-Disk.
 */
export class WindowsUsbDeviceService implements UsbDeviceService {
  async listDevices(): Promise<readonly UsbDevice[]> {
    const { stdout } = await executeFile(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', powershellInventoryScript],
      {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
        windowsHide: true
      }
    );

    return parseWindowsUsbDeviceInventory(stdout);
  }
}
