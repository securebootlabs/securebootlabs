import { execFile } from 'node:child_process';
import { cp, mkdir, open, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

import type { MultiBootAddRequest, MultiBootAddResult, MultiBootEntry, MultiBootInspection, MultiBootProgress, UsbDevice } from '@securebootlabs/api';

import type { IsoImageService } from '../iso/IsoImageService.js';
import type { UsbDeviceService } from '../usb/UsbDeviceService.js';

const executeFile = promisify(execFile);
const multibootBegin = '# BOOTFORGE MULTIBOOT BEGIN';
const multibootEnd = '# BOOTFORGE MULTIBOOT END';
const multibootBlock = /# BOOTFORGE MULTIBOOT BEGIN[\s\S]*?# BOOTFORGE MULTIBOOT END/g;
type BootProfile = MultiBootEntry['bootProfile'];

interface TargetLayout {
  readonly configPath: string;
  readonly dataRoot: string;
  readonly dataVolumeLabel: string | null;
  readonly dataFilesystem: string;
  readonly freeBytes: number;
  readonly filesystemUuid: string;
}

function isUbuntuEntry(entry: MultiBootEntry): boolean {
  return /^ubuntu[-_]/i.test(entry.fileName);
}

function usbRoot(layout: TargetLayout): string {
  return dirname(dirname(dirname(layout.configPath)));
}

function diskNumber(deviceId: string): string {
  const match = /^windows-usb-disk-(\d+)$/.exec(deviceId);
  if (match?.[1] === undefined) throw new Error('BootForge can only add Multi-Boot images to a USB identified as a physical disk.');
  return match[1];
}

function normalize(value: string): string {
  return value.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function safeName(value: string): string {
  const normalized = value.normalize('NFKD').replaceAll(/[^a-zA-Z0-9._ -]/g, '').trim().replaceAll(/\s+/g, '-').slice(0, 64);
  if (normalized.length === 0) throw new Error('Enter a simple name using letters or numbers for this Multi-Boot entry.');
  return normalized;
}

function detectBootProfile(sample: Buffer, fileName: string): BootProfile | null {
  const contents = sample.toString('latin1').toLowerCase();
  const name = fileName.toLowerCase();
  if (contents.includes('/casper/vmlinuz')) return 'casper';
  if (contents.includes('/live/vmlinuz') && (contents.includes('/live/initrd.img') || contents.includes('/live/initrd'))) return 'debian-live';
  if (contents.includes('/boot/grub/loopback.cfg') && contents.includes('/arch/boot/')) return 'archiso';
  if (/(archlinux|endeavouros)/.test(name)) return 'archiso';
  if (/(elementary|pop-os|zorin|rescuezilla|ubuntu)/.test(name)) return 'casper';
  if (/(debian|clonezilla|gparted|kodachi|openmediavault|\bmx[-_])/.test(name)) return 'debian-live';
  if (/fedora|opensuse|leap/.test(name) || contents.includes('/boot/grub2/grub.cfg')) return 'grub2-config';
  if (/manjaro|nixos/.test(name) || contents.includes('misobasedir')) return 'grub-config';
  return null;
}

async function locate(deviceId: string): Promise<TargetLayout | null> {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$diskNumber = [int][Environment]::GetEnvironmentVariable('BOOTFORGE_MULTIBOOT_DISK')
$disk = Get-Disk -Number $diskNumber -ErrorAction Stop
$physical = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
$isUsb = $disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'
if (-not $isUsb -or $disk.IsBoot -or $disk.IsSystem) { throw 'The selected disk is not a safe Multi-Boot target.' }
$volumes = @()
foreach ($partition in @(Get-Partition -DiskNumber $diskNumber -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -match '^[A-Z]$' })) {
  $volume = Get-Volume -DriveLetter $partition.DriveLetter -ErrorAction SilentlyContinue
  if ($null -ne $volume) {
    $cimVolume = Get-CimInstance Win32_Volume -Filter ("DriveLetter='{0}:'" -f $partition.DriveLetter) -ErrorAction SilentlyContinue
    $serial = if ($null -eq $cimVolume) { $null } else { $cimVolume.SerialNumber }
    $uuid = if ($null -eq $serial) { $null } else { $hex=([Convert]::ToString([UInt32]$serial,16).PadLeft(8,'0').ToUpperInvariant()); ('{0}-{1}' -f $hex.Substring(0,4),$hex.Substring(4,4)) }
    $volumes += [PSCustomObject]@{ Root=('{0}:\' -f $partition.DriveLetter); PartitionType=$partition.Type; Label=$volume.FileSystemLabel; Filesystem=$volume.FileSystem; FreeBytes=[Int64]$volume.SizeRemaining; FilesystemUuid=$uuid }
  }
}
$boot = @($volumes | Where-Object { Test-Path -LiteralPath (Join-Path $_.Root 'EFI\debian\grub.cfg') -PathType Leaf })
if ($boot.Count -ne 1) {
  # Windows can expose the EFI System Partition while denying a normal process
  # access to its files. Keep that distinct from genuinely raw ISO media.
  if (@($volumes | Where-Object { $_.PartitionType -eq 'System' }).Count -eq 1) { 'protected-efi'; exit 0 }
  'null'; exit 0
}
$data = @($volumes | Where-Object { $_.Label -eq 'BOOTFORGE_DATA' } | Select-Object -First 1)
if ($data.Count -eq 0) {
  # Some removable-media drivers drop the volume label after formatting. Use
  # the largest mounted non-boot volume rather than the small EFI partition.
  $data = @($volumes | Where-Object { $_.Root -ne $boot[0].Root } | Sort-Object -Property FreeBytes -Descending | Select-Object -First 1)
}
if ($data.Count -eq 0) { $data = $boot }
[PSCustomObject]@{ ConfigPath=(Join-Path $boot[0].Root 'EFI\debian\grub.cfg'); DataRoot=$data[0].Root; DataVolumeLabel=$data[0].Label; DataFilesystem=$data[0].Filesystem; FreeBytes=$data[0].FreeBytes; FilesystemUuid=$data[0].FilesystemUuid } | ConvertTo-Json -Compress
`;
  const { stdout } = await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, BOOTFORGE_MULTIBOOT_DISK: diskNumber(deviceId) } });
  const output = stdout.trim();
  if (output.length === 0 || output === 'null') return null;
  if (output === 'protected-efi') throw new Error('Windows can see this USB’s UEFI boot partition but is blocking access to it. Restart BootForge as administrator, then inspect and repair the Multi-Boot menu.');
  const value: unknown = JSON.parse(output);
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record['ConfigPath'] !== 'string' || typeof record['DataRoot'] !== 'string' || typeof record['DataFilesystem'] !== 'string' || typeof record['FreeBytes'] !== 'number' || typeof record['FilesystemUuid'] !== 'string') return null;
  return { configPath: record['ConfigPath'], dataRoot: record['DataRoot'], dataVolumeLabel: typeof record['DataVolumeLabel'] === 'string' ? record['DataVolumeLabel'] : null, dataFilesystem: record['DataFilesystem'], freeBytes: record['FreeBytes'], filesystemUuid: record['FilesystemUuid'] };
}

function manifestPath(layout: TargetLayout): string { return join(layout.dataRoot, 'BOOTFORGE', 'multiboot.json'); }

async function readEntries(layout: TargetLayout): Promise<readonly MultiBootEntry[]> {
  const path = manifestPath(layout);
  const raw = await readFile(path, 'utf8').catch(() => '[]');
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null) return [];
      const value = entry as Record<string, unknown>;
      if (typeof value['id'] !== 'string' || typeof value['label'] !== 'string' || typeof value['fileName'] !== 'string' || typeof value['sizeBytes'] !== 'number') return [];
      const bootProfile: BootProfile = value['bootProfile'] === 'debian-live' || value['bootProfile'] === 'archiso' || value['bootProfile'] === 'grub-config' || value['bootProfile'] === 'grub2-config' ? value['bootProfile'] : 'casper';
      return [{ id: value['id'], label: value['label'], fileName: value['fileName'], sizeBytes: value['sizeBytes'], bootProfile }];
    });
  } catch { return []; }
}

function renderEntries(layout: TargetLayout, entries: readonly MultiBootEntry[]): string {
  const menus = entries.map((entry) => {
    const path = `/ISOs/${entry.fileName}`;
    const entryId = `bootforge-${entry.id.replaceAll(/[^a-z0-9-]/gi, '-')}`;
    const boot = isUbuntuEntry(entry)
      // Ubuntu's own GRUB binary is deployed during add/repair. It avoids an
      // EFI memory-allocation failure observed with the generic BootForge
      // GRUB binary on large Ubuntu desktop images.
      ? `  insmod chain\n  insmod search_fs_file\n  # GRUB's root may be a firmware placeholder at this point. Locate the\n  # BootForge EFI partition explicitly before chainloading Ubuntu GRUB.\n  search --no-floppy --file --set=bootforge_esp /EFI/debian/grub.cfg\n  chainloader ($bootforge_esp)/EFI/debian/native/${entryId}/grubx64.efi`
      : entry.bootProfile === 'grub-config'
      ? `  root=(loop)\n  configfile /boot/grub/grub.cfg`
      : entry.bootProfile === 'grub2-config'
        ? `  root=(loop)\n  configfile /boot/grub2/grub.cfg`
        : entry.bootProfile === 'archiso'
      ? `  set iso_path=$isofile\n  export iso_path\n  root=(loop)\n  configfile /boot/grub/loopback.cfg`
      : entry.bootProfile === 'debian-live'
        ? `  linux (loop)/live/vmlinuz boot=live components findiso=$isofile\n  initrd (loop)/live/initrd.img`
        : `  linux (loop)/casper/vmlinuz boot=casper iso-scan/filename=$isofile noprompt\n  initrd (loop)/casper/initrd`;
    return `menuentry '${entry.label.replaceAll("'", '')}' --id '${entryId}' {\n  insmod exfat\n  insmod loopback\n  insmod iso9660\n  insmod linux\n  insmod search\n  insmod search_fs_uuid\n  set isofile='${path}'\n  # Search the physical exFAT data volume first, then make the ISO its own\n  # root. This is GRUB's canonical loopback sequence and avoids retaining a\n  # stale device variable from a previous menu attempt.\n  search --no-floppy --fs-uuid --set=root ${layout.filesystemUuid}\n  loopback loop ($root)$isofile\n  set root=(loop)\n${boot}\n}`;
  });
  // Do not auto-boot an ISO.  Some firmware reports an unsuccessful automatic
  // loopback attempt as a failed default *and* fallback boot, which hides the
  // useful BootForge menu and can make a healthy USB look broken.  The operator
  // should always choose the intended entry from the themed menu.
  return `${multibootBegin}\nset default=0\nset timeout=-1\n${entries.length === 0 ? '# No ISO entries have been added yet.' : menus.join('\n\n')}\n${multibootEnd}`;
}

async function writeCatalog(layout: TargetLayout, entries: readonly MultiBootEntry[]): Promise<void> {
  const config = await readFile(layout.configPath, 'utf8');
  const block = renderEntries(layout, entries);
  const updated = config.includes(multibootBegin) ? config.replace(multibootBlock, block) : `${config.trimEnd()}\n\n${block}\n`;
  const configTemp = `${layout.configPath}.bootforge-new`;
  const manifest = manifestPath(layout);
  await mkdir(join(layout.dataRoot, 'BOOTFORGE'), { recursive: true });
  await writeFile(`${manifest}.bootforge-new`, JSON.stringify(entries, null, 2), 'utf8');
  await rename(`${manifest}.bootforge-new`, manifest);
  await writeFile(configTemp, updated, 'utf8');
  await rename(configTemp, layout.configPath);
  // A catalog entry is only useful if GRUB's actual configuration received the
  // corresponding menu block. Verify the persisted file so callers never show
  // a successful repair when Windows redirected or rejected the ESP write.
  const persisted = await readFile(layout.configPath, 'utf8');
  if (!persisted.includes(multibootBegin) || !persisted.includes('set timeout=-1')) {
    throw new Error('Windows did not persist the repaired GRUB menu on the USB boot partition. Run BootForge as administrator and try again.');
  }
  for (const entry of entries) {
    if (!persisted.includes(`/ISOs/${entry.fileName}`)) {
      throw new Error(`Windows did not persist the GRUB entry for ${entry.label}. Run BootForge as administrator and try again.`);
    }
  }
}

async function deployUbuntuNativeRuntime(layout: TargetLayout, entries: readonly MultiBootEntry[]): Promise<void> {
  for (const entry of entries.filter(isUbuntuEntry)) {
    const entryId = `bootforge-${entry.id.replaceAll(/[^a-z0-9-]/gi, '-')}`;
    const sourceIso = join(layout.dataRoot, 'ISOs', entry.fileName);
    const root = usbRoot(layout);
    const vendorGrub = join(root, 'boot', 'grub');
    const nativeDirectory = join(dirname(layout.configPath), 'native', entryId);
    await mkdir(vendorGrub, { recursive: true });
    await mkdir(nativeDirectory, { recursive: true });
    const script = String.raw`
$ErrorActionPreference = 'Stop'
$iso = [Environment]::GetEnvironmentVariable('BOOTFORGE_UBUNTU_ISO')
$modules = [Environment]::GetEnvironmentVariable('BOOTFORGE_UBUNTU_MODULES')
$loader = [Environment]::GetEnvironmentVariable('BOOTFORGE_UBUNTU_LOADER')
$image = $null
try {
  $image = Mount-DiskImage -ImagePath $iso -Access ReadOnly -PassThru -ErrorAction Stop
  $volume = $image | Get-Volume | Select-Object -First 1
  if ($null -eq $volume -or $null -eq $volume.DriveLetter) { throw 'Windows could not mount the Ubuntu ISO volume.' }
  $root = ('{0}:\' -f $volume.DriveLetter)
  Copy-Item -LiteralPath (Join-Path $root 'boot\grub\x86_64-efi') -Destination $modules -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $root 'EFI\boot\grubx64.efi') -Destination $loader -Force
} finally {
  if ($null -ne $image) { Dismount-DiskImage -ImagePath $iso -ErrorAction SilentlyContinue }
}
`;
    await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      env: { ...process.env, BOOTFORGE_UBUNTU_ISO: sourceIso, BOOTFORGE_UBUNTU_MODULES: vendorGrub, BOOTFORGE_UBUNTU_LOADER: join(nativeDirectory, 'grubx64.efi') }
    });
    const config = `set default=0\nset timeout=0\ninsmod part_gpt\ninsmod exfat\ninsmod loopback\ninsmod iso9660\ninsmod linux\ninsmod search\ninsmod search_fs_uuid\n\nmenuentry 'Start Ubuntu' {\n  set isofile='/ISOs/${entry.fileName}'\n  search --no-floppy --fs-uuid --set=root ${layout.filesystemUuid}\n  loopback loop ($root)$isofile\n  set root=(loop)\n  set gfxpayload=keep\n  linux /casper/vmlinuz iso-scan/filename=$isofile --- quiet splash\n  initrd /casper/initrd\n}\n`;
    await writeFile(join(vendorGrub, 'grub.cfg'), config, 'utf8');
  }
}

async function copyIso(sourcePath: string, destinationPath: string, totalBytes: number, report: (progress: MultiBootProgress) => void): Promise<void> {
  const source = await open(sourcePath, 'r');
  const destination = await open(destinationPath, 'w');
  const buffer = Buffer.alloc(4 * 1024 * 1024);
  let copied = 0;
  try {
    for (;;) {
      const { bytesRead } = await source.read(buffer, 0, buffer.length, copied);
      if (bytesRead === 0) break;
      await destination.write(buffer, 0, bytesRead, copied);
      copied += bytesRead;
      report({ phase: 'copying-iso', bytesProcessed: copied, totalBytes });
    }
  } finally {
    await destination.close();
    await source.close();
  }
}

export class MultiBootService {
  constructor(private readonly devices: UsbDeviceService, private readonly images: IsoImageService, private readonly grubModulesSource: string) {}

  async inspect(targetDeviceId: string): Promise<MultiBootInspection> {
    const layout = await locate(targetDeviceId);
    if (layout === null) return { ready: false, dataVolumeLabel: null, dataFilesystem: null, freeBytes: null, entries: [], reason: 'Install the BootForge GRUB USB layout first. Raw-burned ISO media cannot safely host a Multi-Boot catalog.' };
    const config = await readFile(layout.configPath, 'utf8');
    if (!config.includes('BootForge GRUB is ready')) return { ready: false, dataVolumeLabel: null, dataFilesystem: null, freeBytes: null, entries: [], reason: 'This USB uses a GRUB layout that BootForge did not create, so Multi-Boot will not modify it.' };
    return { ready: true, dataVolumeLabel: layout.dataVolumeLabel, dataFilesystem: layout.dataFilesystem, freeBytes: layout.freeBytes, entries: await readEntries(layout), reason: null };
  }

  async add(request: MultiBootAddRequest, report: (progress: MultiBootProgress) => void = () => undefined): Promise<MultiBootAddResult> {
    const device: UsbDevice | undefined = (await this.devices.listDevices()).find((item) => item.id === request.targetDeviceId);
    if (device === undefined) throw new Error('The selected USB is no longer connected.');
    if (normalize(request.finalConfirmation) !== normalize(`ADD ISO ${device.displayName}`)) throw new Error('The Multi-Boot confirmation does not match the selected USB.');
    const source = this.images.getSelectedImageSource();
    if (source === null || source.image.format !== 'iso') throw new Error('Select a Linux ISO before adding it to Multi-Boot.');
    const file = await open(source.filePath, 'r');
    const sample = Buffer.alloc(64 * 1024 * 1024);
    let bytesRead = 0;
    try { ({ bytesRead } = await file.read(sample, 0, sample.length, 0)); }
    finally { await file.close(); }
    const bootProfile = detectBootProfile(sample.subarray(0, bytesRead), source.image.fileName);
    if (bootProfile === null) throw new Error('This ISO does not use a supported Multi-Boot layout. BootForge supports the recognized Linux live families in your ISO collection.');
    const layout = await locate(device.id);
    if (layout === null) throw new Error('The selected USB does not contain a BootForge GRUB layout.');
    if (!(await readFile(layout.configPath, 'utf8')).includes('BootForge GRUB is ready')) throw new Error('This GRUB configuration was not created by BootForge. It will not be modified by Multi-Boot.');
    if (source.image.sizeBytes > layout.freeBytes) throw new Error('The selected ISO will not fit in the available Multi-Boot storage.');
    const label = safeName(request.label);
    const fileName = `${safeName(basename(source.image.fileName, '.iso'))}.iso`;
    const destination = join(layout.dataRoot, 'ISOs', fileName);
    await mkdir(join(layout.dataRoot, 'ISOs'), { recursive: true });
    await cp(this.grubModulesSource, join(dirname(layout.configPath), 'x86_64-efi'), { recursive: true, force: true });
    const existing = await stat(destination).then(() => true).catch(() => false);
    if (!existing) await copyIso(source.filePath, destination, source.image.sizeBytes, report);
    else report({ phase: 'copying-iso', bytesProcessed: source.image.sizeBytes, totalBytes: source.image.sizeBytes });
    const entries = await readEntries(layout);
    const entry: MultiBootEntry = { id: fileName.toLowerCase(), label, fileName, sizeBytes: source.image.sizeBytes, bootProfile };
    const updated = [...entries.filter((item) => item.id !== entry.id), entry];
    report({ phase: 'updating-menu', bytesProcessed: source.image.sizeBytes, totalBytes: source.image.sizeBytes });
    await deployUbuntuNativeRuntime(layout, updated);
    await writeCatalog(layout, updated);
    report({ phase: 'complete', bytesProcessed: source.image.sizeBytes, totalBytes: source.image.sizeBytes });
    return { targetDisplayName: device.displayName, entry };
  }

  async repair(targetDeviceId: string, report: (progress: MultiBootProgress) => void = () => undefined): Promise<MultiBootInspection> {
    const device = (await this.devices.listDevices()).find((item) => item.id === targetDeviceId);
    if (device === undefined) throw new Error('The selected USB is no longer connected.');
    const layout = await locate(device.id);
    if (layout === null) throw new Error('The selected USB does not contain a BootForge GRUB layout.');
    if (!(await readFile(layout.configPath, 'utf8')).includes('BootForge GRUB is ready')) throw new Error('This GRUB configuration was not created by BootForge. It will not be modified.');
    report({ phase: 'repairing-menu', bytesProcessed: 0, totalBytes: 1 });
    await cp(this.grubModulesSource, join(dirname(layout.configPath), 'x86_64-efi'), { recursive: true, force: true });
    const entries = await readEntries(layout);
    await deployUbuntuNativeRuntime(layout, entries);
    await writeCatalog(layout, entries);
    report({ phase: 'complete', bytesProcessed: 1, totalBytes: 1 });
    return this.inspect(device.id);
  }
}
