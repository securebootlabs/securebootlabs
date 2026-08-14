import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CreationWriteProgress, IsoImage } from '@securebootlabs/api';

export interface WindowsInstallerWriteResult {
  readonly bytesCopied: number;
}

export async function writeWindowsInstaller(
  image: IsoImage & { readonly filePath: string },
  diskIndex: string,
  signal: AbortSignal,
  report: (progress: CreationWriteProgress) => void
): Promise<WindowsInstallerWriteResult> {
  const id = randomUUID();
  const progressPath = join(tmpdir(), `bootforge-windows-${id}.progress`);
  const resultPath = join(tmpdir(), `bootforge-windows-${id}.result`);
  const errorPath = join(tmpdir(), `bootforge-windows-${id}.error`);
  const cancelPath = join(tmpdir(), `bootforge-windows-${id}.cancel`);
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$imagePath = [Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_ISO')
$diskNumber = [int][Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_DISK')
$progressPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_PROGRESS')
$resultPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_RESULT')
$errorPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_ERROR')
$cancelPath = [Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_CANCEL')
$mounted = $null
$convertedWim = $null
$operation = 'preparing the USB drive'
function Set-BootForgeProgress {
  param([string[]]$Lines)
  try {
    Set-Content -LiteralPath $progressPath -Value $Lines -Encoding ASCII -ErrorAction Stop
  } catch {
    # Progress is best-effort. The renderer may briefly hold the file while polling it.
  }
}
try {
  Set-BootForgeProgress -Lines @('PHASE:preparing')
  $operation = 'validating the selected USB drive'
  $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  $physical = Get-CimInstance Win32_DiskDrive -Filter "Index=$diskNumber"
  $isUsb = $disk.BusType -eq 'USB' -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USB*'
  if (-not $isUsb) { throw 'BootForge will only prepare a Windows installer on a USB disk.' }
  if ($disk.IsBoot -or $disk.IsSystem) { throw 'BootForge will not modify a boot or system disk.' }
  if ($disk.IsOffline) { Set-Disk -Number $diskNumber -IsOffline $false -ErrorAction Stop }
  if ($disk.IsReadOnly) { Set-Disk -Number $diskNumber -IsReadOnly $false -ErrorAction Stop }

  $operation = 'mounting the Windows installer ISO'
  $mounted = Mount-DiskImage -ImagePath $imagePath -PassThru -ErrorAction Stop
  $operation = 'locating the mounted Windows installer volume'
  if ([string]::IsNullOrWhiteSpace([string]$mounted.DevicePath)) { throw 'Windows did not return a device path for the mounted installer ISO.' }
  $mountedImage = Get-DiskImage -DevicePath $mounted.DevicePath -ErrorAction Stop
  $sourceVolume = Get-Volume -DiskImage $mountedImage -ErrorAction Stop | Where-Object { ([string]$_.DriveLetter) -match '^[A-Za-z]$' } | Select-Object -First 1
  if ($null -eq $sourceVolume) { throw 'Windows could not locate the mounted installer volume.' }
  $sourceDriveLetter = ([string]$sourceVolume.DriveLetter).ToUpperInvariant()
  if ($sourceDriveLetter -notmatch '^[A-Z]$') { throw 'The mounted Windows installer does not have a valid drive letter.' }
  $sourceRoot = ('{0}:\' -f $sourceDriveLetter)
  $systemDriveRoot = [IO.Path]::GetPathRoot([Environment]::GetFolderPath('Windows'))
  if ($sourceRoot -ieq $systemDriveRoot) { throw 'Windows associated the installer ISO with the system volume. BootForge stopped before reading or erasing anything.' }
  if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'bootmgr')) -or -not (Test-Path -LiteralPath (Join-Path $sourceRoot 'sources\boot.wim'))) {
    throw 'The mounted volume does not contain the required Windows installer files.'
  }
  $operation = 'reading files from the mounted Windows installer ISO'
  $files = @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -File -Force)
  $totalBytes = [Int64]($files | Measure-Object -Property Length -Sum).Sum
  if ($totalBytes -le 0) { throw 'The Windows installer ISO contains no readable files.' }
  if ($totalBytes -gt 31GB) { throw "The Windows installer contents exceed BootForge's 32 GB FAT32 installer partition." }
  $installWim = $files | Where-Object { $_.FullName.Substring($sourceRoot.Length).Replace('/', '\').ToLowerInvariant() -eq 'sources\install.wim' } | Select-Object -First 1
  $installEsd = $files | Where-Object { $_.FullName.Substring($sourceRoot.Length).Replace('/', '\').ToLowerInvariant() -eq 'sources\install.esd' } | Select-Object -First 1
  $oversizedInstallImage = if ($null -ne $installWim -and $installWim.Length -gt 4GB) { $installWim } elseif ($null -ne $installEsd -and $installEsd.Length -gt 4GB) { $installEsd } else { $null }

  $operation = 'checking temporary workspace for Windows image conversion'
  Set-BootForgeProgress -Lines @('PHASE:checking-system-space', "TOTAL:$totalBytes")
  if ($null -ne $installEsd -and $installEsd.Length -gt 4GB) {
    $tempRoot = [IO.Path]::GetPathRoot([IO.Path]::GetTempPath())
    $tempDriveName = $tempRoot.TrimEnd('\').TrimEnd(':')
    $tempDrive = Get-PSDrive -Name $tempDriveName -PSProvider FileSystem -ErrorAction Stop
    $requiredTempBytes = [Int64]($installEsd.Length * 2 + 1GB)
    $availableTempBytes = [Int64]$tempDrive.Free
    if ($availableTempBytes -lt $requiredTempBytes) {
      $requiredGb = [Math]::Ceiling($requiredTempBytes / 1GB)
      $availableGb = [Math]::Floor($availableTempBytes / 1GB)
      throw "Oversized install.esd conversion needs approximately $requiredGb GB free on $tempRoot, but only $availableGb GB is available. BootForge stopped before erasing the USB."
    }
  }

  $operation = 'clearing existing USB partitions'
  Clear-Disk -Number $diskNumber -RemoveData -RemoveOEM -Confirm:$false -ErrorAction Stop
  $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  $remainingPartitions = @(Get-Partition -DiskNumber $diskNumber -ErrorAction SilentlyContinue)
  if ($remainingPartitions.Count -ne 0) { throw 'Windows could not remove every partition from the selected USB drive.' }
  if ($disk.PartitionStyle -eq 'RAW') {
    $operation = 'initializing the USB partition table'
    Initialize-Disk -Number $diskNumber -PartitionStyle MBR -ErrorAction Stop
    $disk = Get-Disk -Number $diskNumber -ErrorAction Stop
  } elseif ($disk.PartitionStyle -ne 'MBR' -and $disk.PartitionStyle -ne 'GPT') {
    throw "BootForge cannot prepare a USB with partition style $($disk.PartitionStyle)."
  }
  $operation = 'creating the Windows installer partition'
  $usableSize = [Math]::Min([Int64](32GB), [Int64]$disk.Size - [Int64](16MB))
  if ($disk.PartitionStyle -eq 'MBR') {
    $partition = New-Partition -DiskNumber $diskNumber -Size $usableSize -AssignDriveLetter -MbrType IFS -ErrorAction Stop
    Set-Partition -DiskNumber $diskNumber -PartitionNumber $partition.PartitionNumber -IsActive $true -ErrorAction Stop
  } else {
    $partition = New-Partition -DiskNumber $diskNumber -Size $usableSize -AssignDriveLetter -GptType '{EBD0A0A2-B9E5-4433-87C0-68B6B72699C7}' -ErrorAction Stop
  }
  $operation = 'formatting the Windows installer partition as FAT32'
  $volume = $partition | Format-Volume -FileSystem FAT32 -NewFileSystemLabel 'BOOTFORGE_WIN' -Confirm:$false -Force -ErrorAction Stop
  $targetRoot = "$($partition.DriveLetter):\"
  $copied = [Int64]0
  $operation = 'copying Windows installer files to the USB drive'
  Set-BootForgeProgress -Lines @('PHASE:copying', "TOTAL:$totalBytes")

  foreach ($file in $files) {
    if (Test-Path -LiteralPath $cancelPath) { throw 'Windows installer creation was cancelled.' }
    $relative = $file.FullName.Substring($sourceRoot.Length)
    if ($null -ne $oversizedInstallImage -and $file.FullName -eq $oversizedInstallImage.FullName) { continue }
    if ($file.Length -gt 4GB) { throw "FAT32 cannot store the installer file $relative because it exceeds 4 GB." }
    $operation = "copying installer file $relative"
    $destination = Join-Path $targetRoot $relative
    $destinationDirectory = Split-Path -Parent $destination
    if (-not (Test-Path -LiteralPath $destinationDirectory)) { New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null }
    $sourceStream = $null
    $destinationStream = $null
    try {
      $sourceStream = [IO.File]::Open($file.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
      $destinationStream = [IO.File]::Open($destination, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
      $copyBuffer = New-Object byte[] (4MB)
      while (($chunkBytes = $sourceStream.Read($copyBuffer, 0, $copyBuffer.Length)) -gt 0) {
        if (Test-Path -LiteralPath $cancelPath) { throw 'Windows installer creation was cancelled.' }
        $destinationStream.Write($copyBuffer, 0, $chunkBytes)
        $copied += $chunkBytes
        Set-BootForgeProgress -Lines @('PHASE:copying', "COPIED:$copied", "TOTAL:$totalBytes")
      }
      $destinationStream.Flush()
    } finally {
      if ($null -ne $destinationStream) { $destinationStream.Dispose() }
      if ($null -ne $sourceStream) { $sourceStream.Dispose() }
    }
  }

  if ($null -ne $oversizedInstallImage) {
    if (Test-Path -LiteralPath $cancelPath) { throw 'Windows installer creation was cancelled.' }
    $splitSource = $oversizedInstallImage.FullName
    if ($oversizedInstallImage.Extension -ieq '.esd') {
      $operation = 'reading editions from install.esd'
      Set-BootForgeProgress -Lines @('PHASE:converting-installer', "COPIED:$copied", "TOTAL:$totalBytes")
      $convertedWim = Join-Path ([IO.Path]::GetTempPath()) "bootforge-windows-$([Guid]::NewGuid().ToString('N')).wim"
      $imageInfo = @(& dism.exe /English /Get-WimInfo "/WimFile:$($oversizedInstallImage.FullName)" 2>&1)
      if ($LASTEXITCODE -ne 0) { throw "DISM could not inspect install.esd: $($imageInfo | Select-Object -Last 1)" }
      $imageIndexes = @($imageInfo | ForEach-Object { if ($_ -match '^Index\s*:\s*(\d+)\s*$') { [int]$Matches[1] } })
      if ($imageIndexes.Count -eq 0) { throw 'DISM did not find any Windows editions in install.esd.' }
      foreach ($imageIndex in $imageIndexes) {
        if (Test-Path -LiteralPath $cancelPath) { throw 'Windows installer creation was cancelled.' }
        $operation = "exporting Windows edition $imageIndex from install.esd"
        Set-BootForgeProgress -Lines @('PHASE:converting-installer', "COPIED:$copied", "TOTAL:$totalBytes")
        $exportOutput = @(& dism.exe /English /Export-Image "/SourceImageFile:$($oversizedInstallImage.FullName)" "/SourceIndex:$imageIndex" "/DestinationImageFile:$convertedWim" /Compress:max /CheckIntegrity 2>&1)
        if ($LASTEXITCODE -ne 0) { throw ('DISM could not export Windows edition {0}: {1}' -f $imageIndex, ($exportOutput | Select-Object -Last 1)) }
      }
      $splitSource = $convertedWim
    }
    $operation = 'splitting the Windows installation image for FAT32'
    Set-BootForgeProgress -Lines @('PHASE:splitting-installer', "COPIED:$copied", "TOTAL:$totalBytes")
    $splitTarget = Join-Path $targetRoot 'sources\install.swm'
    $splitOutput = @(& dism.exe /English /Split-Image "/ImageFile:$splitSource" "/SWMFile:$splitTarget" /FileSize:3800 2>&1)
    if ($LASTEXITCODE -ne 0) { throw "DISM could not split the Windows installation image: $($splitOutput | Select-Object -Last 1)" }
    $copied += $oversizedInstallImage.Length
    Set-BootForgeProgress -Lines @('PHASE:copying', "COPIED:$copied", "TOTAL:$totalBytes")
  }

  Set-BootForgeProgress -Lines @('PHASE:verifying-installer', "COPIED:$copied", "TOTAL:$totalBytes")
  $required = @('bootmgr', 'boot\BCD', 'sources\boot.wim')
  foreach ($relative in $required) { if (-not (Test-Path -LiteralPath (Join-Path $targetRoot $relative))) { throw "Required Windows installer file is missing: $relative" } }
  $hasUefi = (Test-Path -LiteralPath (Join-Path $targetRoot 'efi\boot\bootx64.efi')) -or (Test-Path -LiteralPath (Join-Path $targetRoot 'efi\boot\bootaa64.efi'))
  if (-not $hasUefi) { throw 'The copied installer does not contain a recognized UEFI bootloader.' }
  $hasInstallImage = (Test-Path -LiteralPath (Join-Path $targetRoot 'sources\install.wim')) -or (Test-Path -LiteralPath (Join-Path $targetRoot 'sources\install.swm')) -or (Test-Path -LiteralPath (Join-Path $targetRoot 'sources\install.esd'))
  if (-not $hasInstallImage) { throw 'The copied installer does not contain a Windows installation image.' }
  Update-HostStorageCache -ErrorAction SilentlyContinue
  Set-Content -LiteralPath $resultPath -Value $copied -Encoding ASCII
} catch {
  Set-Content -LiteralPath $errorPath -Value ('{0}: {1}' -f $operation, $_.Exception.Message) -Encoding UTF8
  exit 1
} finally {
  if ($null -ne $convertedWim) { Remove-Item -LiteralPath $convertedWim -Force -ErrorAction SilentlyContinue }
  if ($null -ne $mounted) { Dismount-DiskImage -ImagePath $imagePath -ErrorAction SilentlyContinue }
}
`;
  const launcher = `
$ErrorActionPreference = 'Stop'
$encoded=[Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_COMMAND')
$errorPath=[Environment]::GetEnvironmentVariable('BOOTFORGE_WINDOWS_ERROR')
try {
  $process=Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$encoded)
  if ($process.ExitCode -ne 0 -and -not (Test-Path -LiteralPath $errorPath)) {
    Set-Content -LiteralPath $errorPath -Value "The elevated installer process exited with code $($process.ExitCode)." -Encoding UTF8
  }
  exit $process.ExitCode
} catch {
  Set-Content -LiteralPath $errorPath -Value ('Windows could not start the elevated installer process: {0}' -f $_.Exception.Message) -Encoding UTF8
  exit 1
}
`;

  return new Promise((resolve, reject) => {
    let progressText = '';
    const poll = async (): Promise<void> => {
      const value = await readFile(progressPath, 'utf8').catch(() => '');
      if (value === progressText) return;
      progressText = value;
      const phase = /PHASE:([a-z-]+)/.exec(value)?.[1];
      const copied = Number(/COPIED:(\d+)/.exec(value)?.[1] ?? 0);
      const total = Number(/TOTAL:(\d+)/.exec(value)?.[1] ?? image.sizeBytes);
      if (phase === 'preparing') report({ phase: 'preparing', bytesProcessed: 0, totalBytes: image.sizeBytes });
      else if (phase === 'checking-system-space') report({ phase: 'checking-system-space', bytesProcessed: 0, totalBytes: total });
      else if (phase === 'copying') report({ phase: 'copying', bytesProcessed: copied, totalBytes: total });
      else if (phase === 'converting-installer') report({ phase: 'converting-installer', bytesProcessed: copied, totalBytes: total });
      else if (phase === 'splitting-installer') report({ phase: 'splitting-installer', bytesProcessed: copied, totalBytes: total });
      else if (phase === 'verifying-installer') report({ phase: 'verifying-installer', bytesProcessed: copied, totalBytes: total });
    };
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', launcher], {
      env: { ...process.env, BOOTFORGE_WINDOWS_COMMAND: Buffer.from(script, 'utf16le').toString('base64'), BOOTFORGE_WINDOWS_ISO: image.filePath, BOOTFORGE_WINDOWS_DISK: diskIndex, BOOTFORGE_WINDOWS_PROGRESS: progressPath, BOOTFORGE_WINDOWS_RESULT: resultPath, BOOTFORGE_WINDOWS_ERROR: errorPath, BOOTFORGE_WINDOWS_CANCEL: cancelPath },
      windowsHide: true
    });
    const timer = setInterval(() => void poll(), 250);
    const cancel = (): void => { void writeFile(cancelPath, 'cancel', 'utf8'); };
    signal.addEventListener('abort', cancel, { once: true });
    child.once('error', () => { reject(new Error('Windows could not start installer creation.')); });
    child.once('close', (code) => { void (async () => {
      clearInterval(timer); signal.removeEventListener('abort', cancel); await poll();
      const result = Number((await readFile(resultPath, 'utf8').catch(() => '')).trim());
      const error = (await readFile(errorPath, 'utf8').catch(() => '')).trim();
      await Promise.all([progressPath, resultPath, errorPath, cancelPath].map((path) => rm(path, { force: true }))).catch(() => undefined);
      if (signal.aborted) reject(new Error('Windows installer creation was cancelled. The USB may be incomplete.'));
      else if (code === 0 && Number.isFinite(result)) resolve({ bytesCopied: result });
      else reject(new Error(error.length > 0 ? `Windows installer creation failed: ${error}` : 'Windows installer creation failed.'));
    })(); });
  });
}
