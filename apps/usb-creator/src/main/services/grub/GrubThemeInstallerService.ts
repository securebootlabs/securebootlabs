import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import type { GrubBootloaderInstallRequest, GrubBootloaderInstallResult, GrubBootloaderPrepareRequest, GrubThemeInspection, GrubThemeInstallRequest, GrubThemeInstallResult, UsbDevice } from '@securebootlabs/api';

import type { UsbDeviceService } from '../usb/UsbDeviceService.js';

const executeFile = promisify(execFile);
const beginMarker = '# BOOTFORGE SBL THEME BEGIN';
const endMarker = '# BOOTFORGE SBL THEME END';
const installedThemeBlock = /# BOOTFORGE SBL THEME BEGIN[\s\S]*?# BOOTFORGE SBL THEME END/g;
const bootloaderSha256 = '80cd4771d21b0d50fa492d02295c8634be01da6713765a69b96d93fc5e071ddd';

interface LocatedGrub {
  readonly root: string;
  readonly configPath: string;
  readonly relativeConfig: string;
  readonly volumeLabel: string | null;
  readonly filesystem: string | null;
}

interface InstallVolume {
  readonly root: string;
  readonly volumeLabel: string | null;
  readonly filesystem: string;
}

function diskNumber(deviceId: string): string {
  const match = /^windows-usb-disk-(\d+)$/.exec(deviceId);
  if (match?.[1] === undefined) throw new Error('BootForge can only install a GRUB theme on a USB identified as a physical disk.');
  return match[1];
}

function normalizeConfirmation(value: string): string {
  return value.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

async function locate(deviceId: string): Promise<readonly LocatedGrub[]> {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$diskNumber = [int][Environment]::GetEnvironmentVariable('BOOTFORGE_GRUB_DISK')
$disk = Get-Disk -Number $diskNumber -ErrorAction Stop
$physical = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
$isUsb = $disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'
if (-not $isUsb -or $disk.IsBoot -or $disk.IsSystem) { throw 'The selected disk is not a safe USB theme target.' }
$results = @()
foreach ($partition in @(Get-Partition -DiskNumber $diskNumber -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -match '^[A-Z]$' })) {
  $volume = Get-Volume -DriveLetter $partition.DriveLetter -ErrorAction SilentlyContinue
  $root = ('{0}:\' -f $partition.DriveLetter)
  foreach ($relative in @('boot\grub\grub.cfg', 'grub\grub.cfg', 'EFI\BOOT\grub.cfg', 'EFI\debian\grub.cfg')) {
    $candidate = Join-Path $root $relative
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      $results += [PSCustomObject]@{ Root=$root; ConfigPath=$candidate; RelativeConfig=$relative; VolumeLabel=$volume.FileSystemLabel; Filesystem=$volume.FileSystem }
    }
  }
}

ConvertTo-Json -InputObject @($results) -Compress
`;
  const { stdout } = await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, BOOTFORGE_GRUB_DISK: diskNumber(deviceId) }
  });
  const parsed: unknown = JSON.parse(stdout.trim().length === 0 ? '[]' : stdout);
  const records = Array.isArray(parsed) ? parsed : [parsed];
  return records.flatMap((record) => {
    if (typeof record !== 'object' || record === null) return [];
    const value = record as Record<string, unknown>;
    if (typeof value['Root'] !== 'string' || typeof value['ConfigPath'] !== 'string' || typeof value['RelativeConfig'] !== 'string') return [];
    return [{ root: value['Root'], configPath: value['ConfigPath'], relativeConfig: value['RelativeConfig'], volumeLabel: typeof value['VolumeLabel'] === 'string' ? value['VolumeLabel'] : null, filesystem: typeof value['Filesystem'] === 'string' ? value['Filesystem'] : null }];
  });
}

async function locateInstallVolumes(deviceId: string): Promise<readonly InstallVolume[]> {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$diskNumber = [int][Environment]::GetEnvironmentVariable('BOOTFORGE_GRUB_DISK')
$disk = Get-Disk -Number $diskNumber -ErrorAction Stop
$physical = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
$isUsb = $disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'
if (-not $isUsb -or $disk.IsBoot -or $disk.IsSystem) { throw 'The selected disk is not a safe USB bootloader target.' }
$results = @()
foreach ($partition in @(Get-Partition -DiskNumber $diskNumber -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -match '^[A-Z]$' })) {
  $volume = Get-Volume -DriveLetter $partition.DriveLetter -ErrorAction SilentlyContinue
  if ($null -ne $volume -and $volume.FileSystem -eq 'FAT32') {
    $results += [PSCustomObject]@{ Root="$($partition.DriveLetter):\"; VolumeLabel=$volume.FileSystemLabel; Filesystem=$volume.FileSystem }
  }
}
ConvertTo-Json -InputObject @($results) -Compress
`;
  const { stdout } = await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, BOOTFORGE_GRUB_DISK: diskNumber(deviceId) }
  });
  const parsed: unknown = JSON.parse(stdout.trim().length === 0 ? '[]' : stdout);
  const records = Array.isArray(parsed) ? parsed : [parsed];
  return records.flatMap((record) => {
    if (typeof record !== 'object' || record === null) return [];
    const value = record as Record<string, unknown>;
    if (typeof value['Root'] !== 'string' || value['Filesystem'] !== 'FAT32') return [];
    return [{ root: value['Root'], volumeLabel: typeof value['VolumeLabel'] === 'string' ? value['VolumeLabel'] : null, filesystem: value['Filesystem'] }];
  });
}

function assertInside(root: string, path: string): void {
  const relation = relative(resolve(root), resolve(path));
  if (relation.startsWith(`..${sep}`) || relation === '..' || resolve(path) === resolve(root)) throw new Error('BootForge rejected an unsafe GRUB theme path.');
}

function themePaths(target: LocatedGrub): { directory: string; grubPath: string } {
  const configDirectory = dirname(target.configPath);
  const directory = join(configDirectory, 'themes', 'securebootlabs');
  assertInside(target.root, directory);
  const relativeTheme = relative(target.root, join(directory, 'theme.txt')).replaceAll('\\', '/');
  return { directory, grubPath: `/${relativeTheme}` };
}

export class GrubThemeInstallerService {
  constructor(
    private readonly devices: UsbDeviceService,
    private readonly themeSource: string,
    private readonly bootloaderSource: string,
    private readonly grubModulesSource: string
  ) {}

  async inspect(targetDeviceId: string): Promise<GrubThemeInspection> {
    const locations = await locate(targetDeviceId);
    if (locations.length === 0) {
      const volumes = await locateInstallVolumes(targetDeviceId);
      const canInstallBootloader = volumes.length === 1;
      const bootloaderInstallReason = canInstallBootloader ? null : volumes.length === 0
        ? 'GRUB installation requires one Windows-readable FAT32 partition on the selected USB.'
        : 'Multiple FAT32 partitions were found. BootForge will not guess which partition should become bootable.';
      return { detected: false, volumeLabel: volumes[0]?.volumeLabel ?? null, filesystem: volumes[0]?.filesystem ?? null, configurationLocation: null, alreadyInstalled: false, canInstallBootloader, canPrepareBootloader: !canInstallBootloader, bootloaderInstallReason };
    }
    if (locations.length > 1) throw new Error('Multiple GRUB configurations were found on this USB. BootForge will not guess which one to modify.');
    const target = locations[0];
    if (target === undefined) throw new Error('BootForge could not read the detected GRUB configuration.');
    const config = await readFile(target.configPath, 'utf8');
    return { detected: true, volumeLabel: target.volumeLabel, filesystem: target.filesystem, configurationLocation: target.relativeConfig.replaceAll('\\', '/'), alreadyInstalled: config.includes(beginMarker), canInstallBootloader: false, canPrepareBootloader: false, bootloaderInstallReason: null };
  }

  async install(request: GrubThemeInstallRequest): Promise<GrubThemeInstallResult> {
    const available = await this.devices.listDevices();
    const device: UsbDevice | undefined = available.find((item) => item.id === request.targetDeviceId);
    if (device === undefined) throw new Error('The selected USB is no longer connected.');
    if (normalizeConfirmation(request.finalConfirmation) !== normalizeConfirmation(`INSTALL THEME ${device.displayName}`)) throw new Error('The GRUB theme confirmation does not match the selected USB.');
    const locations = await locate(device.id);
    if (locations.length !== 1) throw new Error(locations.length === 0 ? 'No supported GRUB configuration was found on the selected USB.' : 'Multiple GRUB configurations were found; BootForge will not choose one automatically.');
    const target = locations[0];
    if (target === undefined) throw new Error('BootForge could not read the detected GRUB configuration.');
    const { directory, grubPath } = themePaths(target);
    const original = await readFile(target.configPath, 'utf8');
    const backupPath = `${target.configPath}.bootforge-backup`;
    const backupExists = await stat(backupPath).then(() => true).catch(() => false);
    if (!backupExists) await writeFile(backupPath, original, 'utf8');
    await mkdir(directory, { recursive: true });
    await cp(this.themeSource, directory, { recursive: true, force: true });
    const block = `${beginMarker}\nset theme=${grubPath}\nexport theme\n${endMarker}`;
    const updatedExistingInstall = installedThemeBlock.test(original);
    installedThemeBlock.lastIndex = 0;
    const updated = updatedExistingInstall ? original.replace(installedThemeBlock, block) : `${original.trimEnd()}\n\n${block}\n`;
    const temporaryConfig = `${target.configPath}.bootforge-new`;
    await writeFile(temporaryConfig, updated, 'utf8');
    await rename(temporaryConfig, target.configPath);
    return { targetDisplayName: device.displayName, configurationLocation: target.relativeConfig.replaceAll('\\', '/'), backupCreated: !backupExists, updatedExistingInstall };
  }

  async installBootloader(request: GrubBootloaderInstallRequest): Promise<GrubBootloaderInstallResult> {
    const available = await this.devices.listDevices();
    const device = available.find((item) => item.id === request.targetDeviceId);
    if (device === undefined) throw new Error('The selected USB is no longer connected.');
    if (normalizeConfirmation(request.finalConfirmation) !== normalizeConfirmation(`INSTALL GRUB ${device.displayName}`)) throw new Error('The GRUB bootloader confirmation does not match the selected USB.');
    if ((await locate(device.id)).length !== 0) throw new Error('GRUB is already present. Inspect the USB again and use the theme-only installer.');
    const volumes = await locateInstallVolumes(device.id);
    if (volumes.length !== 1) throw new Error(volumes.length === 0 ? 'A single Windows-readable FAT32 partition is required.' : 'Multiple FAT32 partitions were found; BootForge will not select one automatically.');
    const target = volumes[0];
    if (target === undefined) throw new Error('BootForge could not access the selected FAT32 partition.');
    return this.deployBootloader(device, target);
  }

  async prepareAndInstallBootloader(request: GrubBootloaderPrepareRequest): Promise<GrubBootloaderInstallResult> {
    const available = await this.devices.listDevices();
    const device = available.find((item) => item.id === request.targetDeviceId);
    if (device === undefined) throw new Error('The selected USB is no longer connected.');
    if (normalizeConfirmation(request.finalConfirmation) !== normalizeConfirmation(`ERASE AND INSTALL GRUB ${device.displayName}`)) throw new Error('The destructive GRUB confirmation does not match the selected USB.');
    if ((await locate(device.id)).length !== 0) throw new Error('GRUB is already present. BootForge stopped before erasing anything.');
    const resultPath = join(tmpdir(), `bootforge-grub-prepare-${randomUUID()}.result`);
    const prepareScript = String.raw`
$ErrorActionPreference = 'Stop'
$resultPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_GRUB_RESULT')
try {
  $diskNumber = [int][Environment]::GetEnvironmentVariable('BOOTFORGE_GRUB_DISK')
  $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  $physical = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
  $isUsb = $disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'
  if (-not $isUsb -or $disk.IsBoot -or $disk.IsSystem) { throw 'The selected disk is not a safe USB bootloader target.' }
  if ($disk.Size -lt 768MB) { throw 'The selected USB is too small for the BootForge GRUB layout.' }
  if ($disk.IsOffline) { Set-Disk -Number $diskNumber -IsOffline $false -ErrorAction Stop }
  if ($disk.IsReadOnly) { Set-Disk -Number $diskNumber -IsReadOnly $false -ErrorAction Stop }
  Clear-Disk -Number $diskNumber -RemoveData -RemoveOEM -Confirm:$false -ErrorAction Stop
  $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  if ($disk.PartitionStyle -eq 'RAW') {
    Initialize-Disk -Number $diskNumber -PartitionStyle GPT -ErrorAction Stop
  } elseif ($disk.PartitionStyle -eq 'MBR') {
    # Clear-Disk can preserve MBR even after removing every partition. The disk
    # is empty at this point, so convert it before creating the UEFI layout.
    Set-Disk -Number $diskNumber -PartitionStyle GPT -ErrorAction Stop
  } elseif ($disk.PartitionStyle -ne 'GPT') {
    throw "Windows retained the $($disk.PartitionStyle) partition style after clearing the USB."
  }
  $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  if ($disk.PartitionStyle -ne 'GPT') { throw 'Windows could not convert the cleared USB to the GPT layout required for UEFI GRUB.' }
  $efiSize = [Math]::Min([Int64](1GB), [Int64]($disk.Size - 128MB))
  $efi = New-Partition -DiskNumber $diskNumber -Size $efiSize -AssignDriveLetter -GptType '{C12A7328-F81F-11D2-BA4B-00A0C93EC93B}' -ErrorAction Stop
  $efi | Format-Volume -FileSystem FAT32 -NewFileSystemLabel 'BOOTFORGE_EFI' -Confirm:$false -Force -ErrorAction Stop | Out-Null
  if (($disk.Size - $efiSize) -gt 512MB) {
    $data = New-Partition -DiskNumber $diskNumber -UseMaximumSize -AssignDriveLetter -GptType '{EBD0A0A2-B9E5-4433-87C0-68B6B72699C7}' -ErrorAction Stop
    $data | Format-Volume -FileSystem exFAT -NewFileSystemLabel 'BOOTFORGE_DATA' -Confirm:$false -Force -ErrorAction Stop | Out-Null
  }
  Set-Content -LiteralPath $resultPath -Value "$($efi.DriveLetter):\" -Encoding ASCII
} catch {
  Set-Content -LiteralPath $resultPath -Value "ERROR:$($_.Exception.Message)" -Encoding UTF8
  exit 1
}
`;
    const launcher = String.raw`
$encoded = [Environment]::GetEnvironmentVariable('BOOTFORGE_GRUB_COMMAND')
$process = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$encoded)
if ($process.ExitCode -ne 0) { throw "Elevated GRUB preparation failed with exit code $($process.ExitCode)." }
`;
    try {
      await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launcher], {
        encoding: 'utf8', windowsHide: true, env: { ...process.env, BOOTFORGE_GRUB_COMMAND: Buffer.from(prepareScript, 'utf16le').toString('base64'), BOOTFORGE_GRUB_DISK: diskNumber(device.id), BOOTFORGE_GRUB_RESULT: resultPath }
      });
      const result = (await readFile(resultPath, 'utf8')).trim();
      if (result.startsWith('ERROR:')) throw new Error(result.slice(6));
      if (!/^[A-Z]:\\$/i.test(result)) throw new Error('Windows did not return the prepared GRUB partition.');
      return await this.deployBootloader(device, { root: result, volumeLabel: 'BOOTFORGE_EFI', filesystem: 'FAT32' });
    } catch (error) {
      const detail = await readFile(resultPath, 'utf8').catch(() => '');
      const safeDetail = detail.replace(/^ERROR:/, '').replaceAll(/[\r\n]+/g, ' ').trim().slice(0, 240);
      throw new Error(safeDetail.length > 0 ? `Windows could not prepare the USB for GRUB: ${safeDetail}` : 'Windows could not prepare the USB for GRUB. Approve the administrator prompt and try again.', { cause: error });
    } finally {
      await rm(resultPath, { force: true }).catch(() => undefined);
    }
  }

  private async deployBootloader(device: UsbDevice, target: InstallVolume): Promise<GrubBootloaderInstallResult> {
    const bootloader = await readFile(this.bootloaderSource);
    if (createHash('sha256').update(bootloader).digest('hex') !== bootloaderSha256) throw new Error('The bundled GRUB bootloader failed its integrity check. Reinstall BootForge before trying again.');
    const efiDirectory = join(target.root, 'EFI', 'BOOT');
    const grubDirectory = join(target.root, 'EFI', 'debian');
    const bootloaderPath = join(efiDirectory, 'BOOTX64.EFI');
    const backupPath = `${bootloaderPath}.bootforge-backup`;
    for (const path of [efiDirectory, grubDirectory, bootloaderPath, backupPath]) assertInside(target.root, path);
    const existingBootloader = await stat(bootloaderPath).then(() => true).catch(() => false);
    const existingBackup = await stat(backupPath).then(() => true).catch(() => false);
    await mkdir(efiDirectory, { recursive: true });
    await mkdir(grubDirectory, { recursive: true });
    if (existingBootloader && !existingBackup) await cp(bootloaderPath, backupPath);
    await writeFile(`${bootloaderPath}.bootforge-new`, bootloader);
    await rename(`${bootloaderPath}.bootforge-new`, bootloaderPath);
    const modulesDirectory = join(grubDirectory, 'x86_64-efi');
    assertInside(target.root, modulesDirectory);
    await cp(this.grubModulesSource, modulesDirectory, { recursive: true, force: true });
    const themeDirectory = join(grubDirectory, 'themes', 'securebootlabs');
    assertInside(target.root, themeDirectory);
    await mkdir(themeDirectory, { recursive: true });
    await cp(this.themeSource, themeDirectory, { recursive: true, force: true });
    const configPath = join(grubDirectory, 'grub.cfg');
    const config = `set default=0\nset timeout=10\n\ninsmod all_video\ninsmod gfxterm\ninsmod png\ninsmod exfat\ninsmod loopback\ninsmod iso9660\nterminal_output gfxterm\nset theme=/EFI/debian/themes/securebootlabs/theme.txt\nexport theme\n\nmenuentry 'BootForge GRUB is ready' {\n  echo 'Add boot entries with BootForge Multi-Boot.'\n  sleep 5\n}\n\nmenuentry 'UEFI firmware settings' { fwsetup }\nmenuentry 'Restart computer' { reboot }\nmenuentry 'Shut down computer' { halt }\n`;
    await writeFile(`${configPath}.bootforge-new`, config, 'utf8');
    await rename(`${configPath}.bootforge-new`, configPath);
    return { targetDisplayName: device.displayName, configurationLocation: 'EFI/debian/grub.cfg', previousBootloaderBackedUp: existingBootloader && !existingBackup };
  }
}
