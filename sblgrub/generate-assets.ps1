$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backgroundPath = Join-Path $root 'background.png'
$logoPath = Join-Path $root 'sbl-logo.png'

function New-Color([string]$hex, [int]$alpha = 255) {
  $value = $hex.TrimStart('#')
  return [Drawing.Color]::FromArgb($alpha, [Convert]::ToInt32($value.Substring(0, 2), 16), [Convert]::ToInt32($value.Substring(2, 2), 16), [Convert]::ToInt32($value.Substring(4, 2), 16))
}

function Save-Slice([string]$name, [int]$width, [int]$height, [Drawing.Color]$fill, [Drawing.Color]$line) {
  $bitmap = New-Object Drawing.Bitmap $width, $height
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.Clear($fill)
    if ($line.A -gt 0) {
      $pen = New-Object Drawing.Pen $line, 1
      try { $graphics.DrawRectangle($pen, 0, 0, ($width - 1), ($height - 1)) } finally { $pen.Dispose() }
    }
    $bitmap.Save((Join-Path $root $name), [Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}

$bitmap = New-Object Drawing.Bitmap 1920, 1080
$graphics = [Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
$graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
try {
  $backgroundBrush = New-Object Drawing.Drawing2D.LinearGradientBrush ([Drawing.Rectangle]::new(0, 0, 1920, 1080)), (New-Color '#030711'), (New-Color '#0b1730'), 25
  $graphics.FillRectangle($backgroundBrush, 0, 0, 1920, 1080)
  $backgroundBrush.Dispose()

  $gridPen = New-Object Drawing.Pen (New-Color '#4de4ff' 18), 1
  for ($x = 0; $x -lt 1920; $x += 48) { $graphics.DrawLine($gridPen, $x, 0, $x, 1080) }
  for ($y = 0; $y -lt 1080; $y += 48) { $graphics.DrawLine($gridPen, 0, $y, 1920, $y) }
  $gridPen.Dispose()

  $cyanGlow = New-Object Drawing.SolidBrush (New-Color '#4de4ff' 22)
  $violetGlow = New-Object Drawing.SolidBrush (New-Color '#9b7bff' 18)
  $graphics.FillEllipse($cyanGlow, -300, -420, 1050, 1050)
  $graphics.FillEllipse($violetGlow, 1320, -180, 850, 850)
  $cyanGlow.Dispose(); $violetGlow.Dispose()

  $panelBrush = New-Object Drawing.SolidBrush (New-Color '#061426' 205)
  $panelPen = New-Object Drawing.Pen (New-Color '#4de4ff' 62), 2
  $graphics.FillRectangle($panelBrush, 125, 225, 1125, 635)
  $graphics.DrawRectangle($panelPen, 125, 225, 1125, 635)
  $graphics.FillRectangle($panelBrush, 1375, 225, 420, 635)
  $graphics.DrawRectangle($panelPen, 1375, 225, 420, 635)
  $panelBrush.Dispose(); $panelPen.Dispose()

  $accentPen = New-Object Drawing.Pen (New-Color '#9b7bff' 180), 3
  $graphics.DrawLine($accentPen, 125, 225, 360, 225)
  $graphics.DrawLine($accentPen, 1560, 860, 1795, 860)
  $accentPen.Dispose()

  if (Test-Path -LiteralPath $logoPath) {
    $logo = [Drawing.Image]::FromFile($logoPath)
    try {
      $ratio = [Math]::Min(300 / $logo.Width, 300 / $logo.Height)
      $logoWidth = [int]($logo.Width * $ratio)
      $logoHeight = [int]($logo.Height * $ratio)
      $graphics.DrawImage($logo, (1585 - [int]($logoWidth / 2)), 335, $logoWidth, $logoHeight)
    } finally { $logo.Dispose() }
  }

  $brandFont = New-Object Drawing.Font 'Segoe UI', 25, ([Drawing.FontStyle]::Bold)
  $smallFont = New-Object Drawing.Font 'Consolas', 12, ([Drawing.FontStyle]::Regular)
  $whiteBrush = New-Object Drawing.SolidBrush (New-Color '#edf7ff')
  $cyanBrush = New-Object Drawing.SolidBrush (New-Color '#4de4ff')
  $mutedBrush = New-Object Drawing.SolidBrush (New-Color '#7891ac')
  $center = New-Object Drawing.StringFormat
  $center.Alignment = [Drawing.StringAlignment]::Center
  $graphics.DrawString('SECUREBOOTLABS', $brandFont, $whiteBrush, ([Drawing.RectangleF]::new(1400, 650, 370, 50)), $center)
  $graphics.DrawString('TRUSTED BOOT ENVIRONMENT', $smallFont, $cyanBrush, ([Drawing.RectangleF]::new(1400, 705, 370, 30)), $center)
  $graphics.DrawString('IMAGE INTEGRITY  /  FIRMWARE TRUST  /  CONTROLLED BOOT', $smallFont, $mutedBrush, 125, 1015)
  $brandFont.Dispose(); $smallFont.Dispose(); $whiteBrush.Dispose(); $cyanBrush.Dispose(); $mutedBrush.Dispose(); $center.Dispose()

  $bitmap.Save($backgroundPath, [Drawing.Imaging.ImageFormat]::Png)
} finally {
  $graphics.Dispose()
  $bitmap.Dispose()
}

$transparent = [Drawing.Color]::Transparent
$selectFill = New-Color '#17455f' 215
$selectLine = New-Color '#4de4ff' 210
$terminalFill = New-Color '#030b17' 238
$terminalLine = New-Color '#4d789d' 180

foreach ($prefix in @('select', 'terminal')) {
  $fill = if ($prefix -eq 'select') { $selectFill } else { $terminalFill }
  $line = if ($prefix -eq 'select') { $selectLine } else { $terminalLine }
  Save-Slice "${prefix}_c.png" 8 8 $fill $transparent
  Save-Slice "${prefix}_n.png" 8 4 $fill $line
  Save-Slice "${prefix}_s.png" 8 4 $fill $line
  Save-Slice "${prefix}_e.png" 4 8 $fill $line
  Save-Slice "${prefix}_w.png" 4 8 $fill $line
  Save-Slice "${prefix}_ne.png" 4 4 $fill $line
  Save-Slice "${prefix}_nw.png" 4 4 $fill $line
  Save-Slice "${prefix}_se.png" 4 4 $fill $line
  Save-Slice "${prefix}_sw.png" 4 4 $fill $line
}

foreach ($style in @(
  @{ Name = 'scrollbar_thumb'; Fill = (New-Color '#4de4ff' 220) },
  @{ Name = 'scrollbar_frame'; Fill = (New-Color '#172a40' 200) },
  @{ Name = 'progress_bar'; Fill = (New-Color '#12243a' 235) },
  @{ Name = 'progress_highlight'; Fill = (New-Color '#4de4ff' 235) }
)) {
  Save-Slice "$($style.Name)_c.png" 8 8 $style.Fill $transparent
  Save-Slice "$($style.Name)_n.png" 8 2 $style.Fill $transparent
  Save-Slice "$($style.Name)_s.png" 8 2 $style.Fill $transparent
  Save-Slice "$($style.Name)_e.png" 2 8 $style.Fill $transparent
  Save-Slice "$($style.Name)_w.png" 2 8 $style.Fill $transparent
  Save-Slice "$($style.Name)_ne.png" 2 2 $style.Fill $transparent
  Save-Slice "$($style.Name)_nw.png" 2 2 $style.Fill $transparent
  Save-Slice "$($style.Name)_se.png" 2 2 $style.Fill $transparent
  Save-Slice "$($style.Name)_sw.png" 2 2 $style.Fill $transparent
}

Write-Host "Generated SecureBootLabs GRUB assets in $root"
