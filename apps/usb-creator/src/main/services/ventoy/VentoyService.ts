import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { MultiBootProgress, UsbDevice, VentoyAddRequest, VentoyAddResult, VentoyBulkCandidate, VentoyBulkAddRequest, VentoyCatalogEntry, VentoyInspection, VentoyInstallRequest, VentoyInstallResult, VentoyRemoveRequest, VentoyVerificationResult } from '@securebootlabs/api';
import type { UsbDeviceService } from '../usb/UsbDeviceService.js';
import type { IsoImageService } from '../iso/IsoImageService.js';

const executeFile = promisify(execFile);

export function getVentoyDiskNumber(id: string): string {
  const match = /^windows-usb-disk-(\d+)$/.exec(id);
  if (match?.[1] === undefined) throw new Error('BootForge can only install Ventoy to a USB identified as a physical disk.');
  return match[1];
}
function normalize(value: string): string { return value.normalize('NFKC').trim().replaceAll(/\s+/g, ' ').toLocaleLowerCase('en-US'); }
export function getVentoyCategory(fileName: string): VentoyCatalogEntry['category'] { const name=fileName.toLocaleLowerCase('en-US'); if(/windows|win11|win10|winpe/.test(name)) return 'Windows'; if(/clonezilla|gparted|rescuezilla|hiren|ubcd|truenas/.test(name)) return 'Recovery'; if(/kali|kodachi|security|parrot/.test(name)) return 'Security'; if(/ubuntu|debian|fedora|arch|endeavouros|manjaro|zorin|pop-os|nixos|opensuse|elementary|mx/.test(name)) return 'Linux'; return 'Other'; }
async function sha256(path: string): Promise<string> { const file=await open(path,'r'); const hash=createHash('sha256'); const buffer=Buffer.alloc(4*1024*1024); let offset=0; try { for(;;){const {bytesRead}=await file.read(buffer,0,buffer.length,offset); if(!bytesRead) break; hash.update(buffer.subarray(0,bytesRead)); offset+=bytesRead;} return hash.digest('hex'); } finally { await file.close(); } }

function ventoyInstallFailure(error: unknown, elevatedDetail: string): Error {
  const nativeDetail = error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : '';
  const detail = `${nativeDetail}\n${elevatedDetail}`;
  if (/canceled by the user|cancelled by the user|operation was canceled|1223/i.test(detail)) {
    return new Error('Ventoy installation was cancelled because administrator permission was not approved.');
  }
  if (/access (?:is )?denied|eacces|administrator|elevation|privilege/i.test(detail)) {
    return new Error('Windows did not grant administrator permission for the Ventoy installation. Approve the UAC prompt and try again.');
  }
  const safeDetail = elevatedDetail.replaceAll(/[\r\n]+/g, ' ').trim().slice(0, 300);
  return new Error(safeDetail.length > 0 ? `Windows could not install Ventoy: ${safeDetail}` : 'Windows could not install Ventoy on the selected USB.');
}

export class VentoyService {
  private cancelRequested = false;
  constructor(private readonly devices: UsbDeviceService, private readonly images: IsoImageService, private readonly runtime: string, private readonly themeSource: string, private readonly desktopDirectory: string) {}
  cancel(): void { this.cancelRequested = true; }

  private async dataRoot(id: string): Promise<{ root: string; filesystem: string; freeBytes: number } | null> {
    const number = getVentoyDiskNumber(id);
    const script = String.raw`$d=Get-Disk -Number ([int][Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_DISK')) -ErrorAction Stop; $p=Get-Partition -DiskNumber $d.Number | Where-Object { $_.DriveLetter -match '^[A-Z]$' } | Sort-Object Size -Descending | Select-Object -First 1; if ($null -eq $p) { 'null' } else { $v=Get-Volume -DriveLetter $p.DriveLetter; $r=('{0}:\\' -f $p.DriveLetter); if (Test-Path -LiteralPath (Join-Path $r 'ventoy')) { [PSCustomObject]@{Root=$r;Filesystem=$v.FileSystem;FreeBytes=[Int64]$v.SizeRemaining}|ConvertTo-Json -Compress } else {'null'} }`;
    const { stdout } = await executeFile('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], { encoding:'utf8', windowsHide:true, env:{...process.env,BOOTFORGE_VENTOY_DISK:number} });
    if (stdout.trim() === 'null' || stdout.trim() === '') return null;
    const value = JSON.parse(stdout) as { Root:string; Filesystem:string; FreeBytes:number };
    return { root:value.Root, filesystem:value.Filesystem, freeBytes:value.FreeBytes };
  }
  async scanDesktopIsoFolder(): Promise<readonly VentoyBulkCandidate[]> { const root=join(this.desktopDirectory,'ISO'); const walk=async (folder:string):Promise<VentoyBulkCandidate[]> => { const items=await readdir(folder,{withFileTypes:true}).catch(()=>[]); const found:VentoyBulkCandidate[]=[]; for (const item of items) { const path=join(folder,item.name); if (item.isDirectory()) found.push(...await walk(path)); else if (item.isFile() && /\.(iso|img|wim|vhd|vhdx)$/i.test(item.name)) { const info=await stat(path); found.push({fileName:item.name,sizeBytes:info.size,sourcePath:path}); } } return found; }; return walk(root); }
  async verify(targetDeviceId: string): Promise<VentoyVerificationResult> { const device=(await this.devices.listDevices()).find(item=>item.id===targetDeviceId); if(!device) throw new Error('The selected USB is no longer connected.'); const data=await this.dataRoot(device.id); if(!data) throw new Error('Ventoy was not detected on this USB.'); const sources=new Map((await this.scanDesktopIsoFolder()).map(item=>[item.fileName.toLocaleLowerCase('en-US'),item.sourcePath])); const files=(await readdir(join(data.root,'ISO'),{withFileTypes:true}).catch(()=>[])).filter(item=>item.isFile() && /\.(iso|img|wim|vhd|vhdx)$/i.test(item.name)); const entries=[]; for(const file of files){const usbSha256=await sha256(join(data.root,'ISO',file.name)); const source=sources.get(file.name.toLocaleLowerCase('en-US')); const sourceSha256=source===undefined?null:await sha256(source); entries.push({fileName:file.name,usbSha256,sourceSha256,status:sourceSha256===null?'source-missing':sourceSha256===usbSha256?'verified':'mismatch'} as const);} return {targetDisplayName:device.displayName,entries}; }
  private async copyIso(sourcePath: string, destination: string, progressBase: number, totalBytes: number, report: (progress: MultiBootProgress) => void): Promise<number> {
    const input = await open(sourcePath, 'r');
    const output = await open(destination, 'w');
    const buffer = Buffer.alloc(4 * 1024 * 1024);
    let copied = 0;
    let completed = false;

    try {
      for (;;) {
        if (this.cancelRequested) throw new Error('Ventoy ISO copy was cancelled.');
        const { bytesRead } = await input.read(buffer, 0, buffer.length, copied);
        if (bytesRead === 0) break;
        const { bytesWritten } = await output.write(buffer, 0, bytesRead, copied);
        if (bytesWritten !== bytesRead) throw new Error('Windows could not fully write the ISO data to the USB.');
        copied += bytesRead;
        report({ phase: 'copying-iso', bytesProcessed: progressBase + copied, totalBytes });
      }
      completed = true;
      return copied;
    } finally {
      try {
        await output.close();
      } finally {
        await input.close();
      }
      if (!completed) await rm(destination, { force: true });
    }
  }

  async bulkAdd(request: VentoyBulkAddRequest, report: (progress: MultiBootProgress) => void = () => undefined): Promise<void> {
    this.cancelRequested = false;
    try {
      const device = (await this.devices.listDevices()).find((item) => item.id === request.targetDeviceId);
      if (!device) throw new Error('The selected USB is no longer connected.');
      if (normalize(request.finalConfirmation) !== normalize(`ADD ${String(request.fileNames.length)} ISOS ${device.displayName}`)) throw new Error('The bulk-copy confirmation does not match.');
      const candidates = (await this.scanDesktopIsoFolder()).filter((item) => request.fileNames.includes(item.fileName));
      if (candidates.length !== request.fileNames.length) throw new Error('One or more selected Desktop ISO files are no longer available.');
      const data = await this.dataRoot(device.id);
      if (!data) throw new Error('Ventoy was not detected on this USB.');
      const folder = join(data.root, 'ISO');
      await mkdir(folder, { recursive: true });
      const total = candidates.reduce((sum, item) => sum + item.sizeBytes, 0);
      if (total > data.freeBytes) throw new Error('The selected images will not fit in the Ventoy data partition.');

      let copied = 0;
      for (const item of candidates) {
        const destination = join(folder, item.fileName);
        if (await stat(destination).then(() => true).catch(() => false)) throw new Error(`${item.fileName} is already present on the Ventoy USB.`);
        copied += await this.copyIso(item.sourcePath, destination, copied, total, report);
      }
      report({ phase: 'complete', bytesProcessed: copied, totalBytes: total });
    } finally {
      this.cancelRequested = false;
    }
  }
  async inspect(targetDeviceId: string): Promise<VentoyInspection> { const data=await this.dataRoot(targetDeviceId); if (data===null) return {ready:false,dataFilesystem:null,freeBytes:null,entries:[]}; const files=(await readdir(join(data.root,'ISO'),{withFileTypes:true}).catch(()=>[])).filter(item=>item.isFile() && /\.(iso|img|wim|vhd|vhdx)$/i.test(item.name)); const entries=await Promise.all(files.map(async item=>({fileName:item.name,sizeBytes:(await stat(join(data.root,'ISO',item.name))).size,category:getVentoyCategory(item.name)}))); return {ready:true,dataFilesystem:data.filesystem,freeBytes:data.freeBytes,entries}; }
  async add(request: VentoyAddRequest, report: (progress: MultiBootProgress) => void = () => undefined): Promise<VentoyAddResult> {
    this.cancelRequested = false;
    try {
      const device = (await this.devices.listDevices()).find((item) => item.id === request.targetDeviceId);
      if (!device) throw new Error('The selected USB is no longer connected.');
      if (normalize(request.finalConfirmation) !== normalize(`ADD ISO ${device.displayName}`)) throw new Error('The ISO-copy confirmation does not match the selected USB.');
      const source = this.images.getSelectedImageSource();
      if (!source || source.image.format !== 'iso') throw new Error('Select an ISO before adding it to Ventoy.');
      const data = await this.dataRoot(device.id);
      if (!data) throw new Error('Ventoy was not detected on this USB.');
      if (source.image.sizeBytes > data.freeBytes) throw new Error('The selected ISO will not fit in the Ventoy data partition.');
      const folder = join(data.root, 'ISO');
      await mkdir(folder, { recursive: true });
      const destination = join(folder, source.image.fileName);
      if (await stat(destination).then(() => true).catch(() => false)) throw new Error('This ISO is already present on the Ventoy USB.');
      const copied = await this.copyIso(source.filePath, destination, 0, source.image.sizeBytes, report);
      report({ phase: 'complete', bytesProcessed: copied, totalBytes: source.image.sizeBytes });
      return { targetDisplayName: device.displayName, fileName: source.image.fileName };
    } finally {
      this.cancelRequested = false;
    }
  }
  async remove(request: VentoyRemoveRequest): Promise<void> { const device=(await this.devices.listDevices()).find(x=>x.id===request.targetDeviceId); if (!device) throw new Error('The selected USB is no longer connected.'); if (normalize(request.finalConfirmation)!==normalize(`REMOVE ${request.fileName}`)) throw new Error('The removal confirmation does not match the ISO filename.'); if (request.fileName !== request.fileName.replaceAll(/[\\/:*?"<>|]/g,'')) throw new Error('BootForge rejected an unsafe ISO filename.'); const data=await this.dataRoot(device.id); if (!data) throw new Error('Ventoy was not detected on this USB.'); const target=join(data.root,'ISO',request.fileName); if (!(await stat(target).then(value=>value.isFile()).catch(()=>false))) throw new Error('The selected ISO is no longer present on the Ventoy USB.'); await rm(target); }

  async install(request: VentoyInstallRequest): Promise<VentoyInstallResult> {
    const device: UsbDevice | undefined = (await this.devices.listDevices()).find((item) => item.id === request.targetDeviceId);
    if (device === undefined) throw new Error('The selected USB is no longer connected.');
    if (normalize(request.finalConfirmation) !== normalize(`ERASE AND INSTALL VENTOY ${device.displayName}`)) throw new Error('The Ventoy confirmation does not match the selected USB.');
    const number = getVentoyDiskNumber(device.id);
    const safety = String.raw`$d=Get-Disk -Number ([int][Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_DISK')) -ErrorAction Stop; $p=Get-CimInstance Win32_DiskDrive -Filter ("Index=" + $d.Number); if (($d.BusType -ne 'USB' -and $p.InterfaceType -ne 'USB' -and $p.PNPDeviceID -notlike 'USB*') -or $d.IsBoot -or $d.IsSystem) { throw 'The selected disk is not a safe Ventoy target.' }`;
    await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', safety], { windowsHide: true, env: { ...process.env, BOOTFORGE_VENTOY_DISK: number } });
    const executable = join(this.runtime, 'Ventoy2Disk.exe');
    const operationId = randomUUID();
    const resultPath = join(tmpdir(), `bootforge-ventoy-${operationId}.result.json`);
    const errorPath = join(tmpdir(), `bootforge-ventoy-${operationId}.error.txt`);
    const elevatedScript = String.raw`
$ErrorActionPreference = 'Stop'
$diskNumber = [int][Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_DISK')
$executable = [Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_EXE')
$runtime = [Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_RUNTIME')
$resultPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_RESULT')
$errorPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_ERROR')
try {
  $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  $physical = Get-CimInstance Win32_DiskDrive -Filter ("Index=" + $disk.Number)
  $isUsb = $disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'
  if (-not $isUsb -or $disk.IsBoot -or $disk.IsSystem) { throw 'The selected disk is not a safe Ventoy target.' }
  if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'The bundled Ventoy executable is missing.' }

  $process = Start-Process -FilePath $executable -WorkingDirectory $runtime -Wait -PassThru -ArgumentList @(
    'VTOYCLI', '/I', ('/PhyDrive:{0}' -f $diskNumber), '/GPT', '/FS:EXFAT'
  )
  if ($process.ExitCode -ne 0) { throw "Ventoy exited with code $($process.ExitCode)." }

  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  $partition = $null
  while ($null -eq $partition -and [DateTime]::UtcNow -lt $deadline) {
    $partition = Get-Partition -DiskNumber $diskNumber -ErrorAction SilentlyContinue |
      Where-Object { $_.DriveLetter -match '^[A-Z]$' } |
      Sort-Object Size -Descending |
      Select-Object -First 1
    if ($null -eq $partition) { Start-Sleep -Milliseconds 500 }
  }
  if ($null -eq $partition) { throw 'Ventoy installed but Windows did not mount its data partition.' }
  Set-Volume -DriveLetter $partition.DriveLetter -NewFileSystemLabel 'BootForge' -ErrorAction Stop
  $volume = Get-Volume -DriveLetter $partition.DriveLetter -ErrorAction Stop
  [PSCustomObject]@{ Root=('{0}:\' -f $partition.DriveLetter); Filesystem=$volume.FileSystem } |
    ConvertTo-Json -Compress |
    Set-Content -LiteralPath $resultPath -Encoding UTF8
  exit 0
} catch {
  Set-Content -LiteralPath $errorPath -Value $_.Exception.Message -Encoding UTF8
  exit 1
}`;
    const encodedCommand = Buffer.from(elevatedScript, 'utf16le').toString('base64');
    const launcher = String.raw`
$ErrorActionPreference = 'Stop'
$encoded = [Environment]::GetEnvironmentVariable('BOOTFORGE_VENTOY_COMMAND')
if ($encoded -notmatch '^[A-Za-z0-9+/=]+$') { throw 'Invalid Ventoy installer command.' }
$process = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @(
  '-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', $encoded
)
exit $process.ExitCode`;
    try {
      await executeFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launcher], {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          BOOTFORGE_VENTOY_COMMAND: encodedCommand,
          BOOTFORGE_VENTOY_DISK: number,
          BOOTFORGE_VENTOY_ERROR: errorPath,
          BOOTFORGE_VENTOY_EXE: executable,
          BOOTFORGE_VENTOY_RESULT: resultPath,
          BOOTFORGE_VENTOY_RUNTIME: this.runtime
        }
      });
    } catch (error) {
      const elevatedDetail = await readFile(errorPath, 'utf8').catch(() => '');
      const failure = ventoyInstallFailure(error, elevatedDetail);
      await Promise.all([rm(resultPath, { force: true }), rm(errorPath, { force: true })]).catch(() => undefined);
      throw failure;
    }
    const resultText = await readFile(resultPath, 'utf8').catch(() => '');
    if (resultText.trim().length === 0) {
      await Promise.all([rm(resultPath, { force: true }), rm(errorPath, { force: true })]).catch(() => undefined);
      throw new Error('Ventoy installed but Windows did not return the mounted USB layout. Reconnect the USB and inspect it again.');
    }
    const layout = JSON.parse(resultText) as { Root: string; Filesystem: string };
    await Promise.all([rm(resultPath, { force: true }), rm(errorPath, { force: true })]).catch(() => undefined);
    const themeTarget = join(layout.Root, 'ventoy', 'theme', 'securebootlabs');
    await mkdir(themeTarget, { recursive: true });
    await cp(this.themeSource, themeTarget, { recursive: true, force: true });
    await writeFile(join(layout.Root, 'ventoy', 'ventoy.json'), JSON.stringify({ control: [{ VTOY_MENU_TIMEOUT: '10' }], theme: { file: '/ventoy/theme/securebootlabs/theme.txt', display_mode: 'GUI' } }, null, 2), 'utf8');
    return { targetDisplayName: device.displayName, dataFilesystem: layout.Filesystem, themeInstalled: true };
  }
}
