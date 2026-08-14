import { ipcMain } from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { UsbDeviceService } from '../services/usb/UsbDeviceService.js';

const executeFile = promisify(execFile);

function getDiskNumber(deviceId: string): string {
  const match = /^windows-usb-disk-(\d+)$/.exec(deviceId);
  if (match?.[1] === undefined) throw new Error('BootForge can only safely eject a physical USB disk identified by Windows.');
  return match[1];
}

export function registerUsbDeviceHandlers(deviceService: UsbDeviceService): void {
  ipcMain.handle('usb-devices:list', () => deviceService.listDevices());
  ipcMain.handle('usb-devices:eject', async (_event, deviceId: string): Promise<void> => {
    const diskNumber = getDiskNumber(deviceId);
    const script = String.raw`$ErrorActionPreference='Stop'; $disk=Get-Disk -Number ([int][Environment]::GetEnvironmentVariable('BOOTFORGE_EJECT_DISK')) -ErrorAction Stop; $physical=Get-CimInstance Win32_DiskDrive -Filter ("Index=" + $disk.Number); $isUsb=$disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'; if(-not $isUsb -or $disk.IsBoot -or $disk.IsSystem){throw 'The selected disk is not a safe USB eject target.'}; $partition=Get-Partition -DiskNumber $disk.Number -ErrorAction Stop | Where-Object { $_.DriveLetter -match '^[A-Z]$' } | Select-Object -First 1; if($null -eq $partition){throw 'Windows did not expose a removable drive letter for this USB.'}; $shell=New-Object -ComObject Shell.Application; $item=$shell.NameSpace(17).ParseName($partition.DriveLetter + ':'); if($null -eq $item){throw 'Windows could not locate the USB volume for safe removal.'}; $item.InvokeVerb('Eject')`;
    try {
      await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        env: { ...process.env, BOOTFORGE_EJECT_DISK: diskNumber }
      });
    } catch {
      throw new Error('Windows could not safely eject this USB. Close any File Explorer windows using it, then use the Windows Safely Remove Hardware icon.');
    }
  });
}
