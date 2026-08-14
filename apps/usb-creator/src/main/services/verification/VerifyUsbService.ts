import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { IsoImage, UsbDevice, VerifyUsbProgress, VerifyUsbRequest, VerifyUsbResult } from '@securebootlabs/api';

import type { IsoImageService } from '../iso/IsoImageService.js';
import type { UsbDeviceService } from '../usb/UsbDeviceService.js';

const executeFile = promisify(execFile);

async function resolveDiskIndex(deviceId: string): Promise<string> {
  const direct = /^windows-usb-disk-(\d+)$/.exec(deviceId);
  if (direct?.[1] !== undefined) return direct[1];
  const volume = /^windows-usb-volume-([A-Z]:)$/i.exec(deviceId);
  if (volume?.[1] === undefined) throw new Error('BootForge could not safely resolve this USB to a physical disk.');

  const script = `
$ErrorActionPreference = 'Stop'
$letter = [Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_VOLUME')
$logical = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$letter'"
if ($null -eq $logical -or $logical.DriveType -ne 2) { throw 'Removable volume not found.' }
$partition = @(Get-CimAssociatedInstance -InputObject $logical -Association Win32_LogicalDiskToPartition | Select-Object -First 1)[0]
$disk = @(Get-CimAssociatedInstance -InputObject $partition -Association Win32_DiskDriveToDiskPartition | Select-Object -First 1)[0]
if ($null -eq $disk) { throw 'Physical disk not found.' }
[int]$disk.Index
`;
  const { stdout } = await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, BOOTFORGE_VERIFY_VOLUME: volume[1].toUpperCase() },
    windowsHide: true
  });
  const diskIndex = stdout.trim();
  if (!/^\d+$/.test(diskIndex)) throw new Error('BootForge could not safely resolve this USB to a physical disk.');
  return diskIndex;
}

async function hashImage(
  image: IsoImage & { readonly filePath: string },
  signal: AbortSignal,
  report: (progress: VerifyUsbProgress) => void
): Promise<string> {
  const hash = createHash('sha256');
  let processed = 0;
  const stream = createReadStream(image.filePath, { signal });
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
    processed += (chunk as Buffer).length;
    report({ phase: 'verifying-image', bytesProcessed: processed, totalBytes: image.sizeBytes });
  }
  return hash.digest('hex');
}

async function hashUsb(
  diskIndex: string,
  imageSize: number,
  signal: AbortSignal,
  report: (progress: VerifyUsbProgress) => void
): Promise<string> {
  const id = randomUUID();
  const progressPath = join(tmpdir(), `bootforge-verify-${id}.progress`);
  const resultPath = join(tmpdir(), `bootforge-verify-${id}.result`);
  const errorPath = join(tmpdir(), `bootforge-verify-${id}.error`);
  const cancelPath = join(tmpdir(), `bootforge-verify-${id}.cancel`);
  const nativeScript = `
$ErrorActionPreference = 'Stop'
$diskNumber = [int][Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_DISK')
$length = [Int64]::Parse([Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_LENGTH'))
$progressPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_PROGRESS')
$resultPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_RESULT')
$errorPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_ERROR')
$cancelPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_CANCEL')
try {
  $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  $physical = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
  $isUsb = $disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'
  if (-not $isUsb) { throw 'BootForge will only verify a disk connected over USB.' }
  if ($disk.IsBoot -or $disk.IsSystem) { throw 'BootForge will not open a boot or system disk.' }
  if ($length -gt [Int64]$disk.Size) { throw 'The selected image is larger than the USB drive.' }
  $code = @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;
public static class BootForgeVerifier {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string n,uint a,uint s,IntPtr x,uint c,uint f,IntPtr t);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool ReadFile(SafeFileHandle h,byte[] b,uint n,out uint r,IntPtr o);
  public static string Hash(string path,long length,string progress,string cancel) {
    using (var h=CreateFile(path,0x80000000,3,IntPtr.Zero,3,0,IntPtr.Zero)) {
      if(h.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
      using(var sha=SHA256.Create()) { var b=new byte[4194304]; long done=0;
        while(done<length) { if(File.Exists(cancel)) throw new OperationCanceledException();
          uint ask=(uint)Math.Min(b.Length,length-done), got;
          if(!ReadFile(h,b,ask,out got,IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
          if(got==0) throw new EndOfStreamException(); sha.TransformBlock(b,0,(int)got,b,0); done+=got;
          File.AppendAllText(progress,done+Environment.NewLine); }
        sha.TransformFinalBlock(Array.Empty<byte>(),0,0);
        return BitConverter.ToString(sha.Hash).Replace("-","").ToLowerInvariant(); }
    }
  }
}
'@
  Add-Type -TypeDefinition $code -Language CSharp
  $slash = [char]92
  $devicePath = "$slash$slash.$slash" + "PhysicalDrive$diskNumber"
  $digest = [BootForgeVerifier]::Hash($devicePath, $length, $progressPath, $cancelPath)
  Set-Content -LiteralPath $resultPath -Value $digest -Encoding ASCII
} catch { Set-Content -LiteralPath $errorPath -Value $_.Exception.Message -Encoding UTF8; exit 1 }
`;
  const launcher = `
$encoded=[Environment]::GetEnvironmentVariable('BOOTFORGE_VERIFY_COMMAND')
$p=Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$encoded)
exit $p.ExitCode
`;

  return new Promise<string>((resolve, reject) => {
    let seen = 0;
    const poll = async (): Promise<void> => {
      const lines = (await readFile(progressPath, 'utf8').catch(() => '')).trim().split(/\r?\n/);
      if (lines.length > seen) {
        seen = lines.length;
        const value = Number(lines.at(-1));
        if (Number.isFinite(value)) report({ phase: 'verifying-usb', bytesProcessed: value, totalBytes: imageSize });
      }
    };
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launcher], {
      env: {
        ...process.env,
        BOOTFORGE_VERIFY_COMMAND: Buffer.from(nativeScript, 'utf16le').toString('base64'),
        BOOTFORGE_VERIFY_DISK: diskIndex,
        BOOTFORGE_VERIFY_LENGTH: imageSize.toString(),
        BOOTFORGE_VERIFY_PROGRESS: progressPath,
        BOOTFORGE_VERIFY_RESULT: resultPath,
        BOOTFORGE_VERIFY_ERROR: errorPath,
        BOOTFORGE_VERIFY_CANCEL: cancelPath
      },
      windowsHide: true
    });
    const timer = setInterval(() => void poll(), 250);
    const cancel = (): void => {
      void writeFile(cancelPath, 'cancel', 'utf8');
    };
    signal.addEventListener('abort', cancel, { once: true });
    child.once('error', () => {
      reject(new Error('Windows could not start USB verification.'));
    });
    child.once('close', (code) => {
      void (async () => {
        clearInterval(timer);
        signal.removeEventListener('abort', cancel);
        await poll();
        const digest = (await readFile(resultPath, 'utf8').catch(() => '')).trim();
        const error = (await readFile(errorPath, 'utf8').catch(() => '')).trim();
        await Promise.all([progressPath, resultPath, errorPath, cancelPath].map((path) => rm(path, { force: true }))).catch(() => undefined);
        if (signal.aborted) reject(new Error('USB verification was cancelled. No drive changes occurred.'));
        else if (code === 0 && /^[a-f0-9]{64}$/.test(digest)) resolve(digest);
        else reject(new Error(error.length > 0 ? `Windows could not verify the USB: ${error}` : 'Windows could not verify the USB.'));
      })();
    });
  });
}

export class VerifyUsbService {
  private controller: AbortController | null = null;
  constructor(private readonly images: IsoImageService, private readonly devices: UsbDeviceService) {}
  cancel(): void { this.controller?.abort(); }

  async verify(request: VerifyUsbRequest, report: (progress: VerifyUsbProgress) => void): Promise<VerifyUsbResult> {
    if (this.controller !== null) throw new Error('A USB verification task is already running.');
    const controller = new AbortController();
    this.controller = controller;
    try {
      const image = this.images.getSelectedImage();
      if (image === null) throw new Error('Choose an image before verifying a USB drive.');
      const devices = await this.devices.listDevices();
      const target: UsbDevice | undefined = devices.find((device) => device.id === request.targetDeviceId);
      if (target === undefined) throw new Error('The selected USB drive is no longer connected.');
      if (image.sizeBytes > target.capacityBytes) throw new Error('The selected image is larger than the USB drive.');
      const imageSha256 = await hashImage(image, controller.signal, report);
      if (imageSha256 !== image.sha256) throw new Error('The selected image changed before verification.');
      const diskIndex = await resolveDiskIndex(target.id);
      const usbSha256 = await hashUsb(diskIndex, image.sizeBytes, controller.signal, report);
      report({ phase: 'complete', bytesProcessed: image.sizeBytes, totalBytes: image.sizeBytes });
      return { imageFileName: image.fileName, targetDisplayName: target.displayName, imageSha256, usbSha256, matches: imageSha256 === usbSha256, bytesVerified: image.sizeBytes };
    } finally { this.controller = null; }
  }
}
