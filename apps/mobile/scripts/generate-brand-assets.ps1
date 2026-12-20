# Regenerate launcher icon + splash PNGs from assets/Logo.png.
# Source: transparent near-square 1517x1513 mark (apps/mobile/assets/Logo.png).
# Brand bg #1F74BA (matches values/ic_launcher_background.xml + web header).
# Adaptive foregrounds keep the mark in the central safe zone (62% width) on
# transparency; legacy + round icons sit on the brand bg (88% width); splash
# screens keep their existing canvas sizes with the mark + wordmark.
# Safe to re-run: overwrites PNGs in place. Requires System.Drawing only.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Join-Path $PSScriptRoot '..\android\app\src\main\res'
$logoPath = Join-Path $PSScriptRoot '..\assets\Logo.png'
if (-not (Test-Path $logoPath)) { throw "Logo source not found: $logoPath" }
$logo = [System.Drawing.Image]::FromFile($logoPath)
$bg = [System.Drawing.Color]::FromArgb(0x1F, 0x74, 0xBA)
$white = [System.Drawing.Color]::White

function Draw-Logo($g, [double]$cx, [double]$cy, [double]$w) {
    # Aspect-preserving draw of Logo.png centred on ($cx,$cy); never stretches.
    $h = $w * $logo.Height / $logo.Width
    $dest = New-Object System.Drawing.RectangleF([float]($cx - $w / 2), [float]($cy - $h / 2), [float]$w, [float]$h)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
    $g.DrawImage($logo, $dest)
}

function Save-Canvas($bmp, $path) {
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

# --- Launcher icons (full-bleed brand bg) + foregrounds (transparent) + round ---
$densities = @{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
foreach ($name in $densities.Keys) {
    $size = $densities[$name]
    $dir = Join-Path $root "mipmap-$name"
    foreach ($kind in @('ic_launcher', 'ic_launcher_round')) {
        $bmp = New-Object System.Drawing.Bitmap($size, $size)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        if ($kind -eq 'ic_launcher_round') {
            $path = New-Object System.Drawing.Drawing2D.GraphicsPath
            $path.AddEllipse(0, 0, $size, $size)
            $g.SetClip($path); $path.Dispose()
        }
        $g.Clear($bg)
        Draw-Logo $g ($size / 2) ($size / 2) ($size * 0.88)
        $g.Dispose()
        Save-Canvas $bmp (Join-Path $dir "$kind.png")
    }
    $fgSize = [int](108 * $size / 48)
    $bmp = New-Object System.Drawing.Bitmap($fgSize, $fgSize)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    Draw-Logo $g ($fgSize / 2) ($fgSize / 2) ($fgSize * 0.62)
    $g.Dispose()
    Save-Canvas $bmp (Join-Path $dir 'ic_launcher_foreground.png')
}

# --- Splash screens: same canvas sizes, brand bg + logo + wordmark ---
Get-ChildItem $root -Recurse -Filter 'splash.png' | ForEach-Object {
    $src = [System.Drawing.Image]::FromFile($_.FullName)
    $w = $src.Width; $h = $src.Height; $src.Dispose()
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear($bg)
    $min = [Math]::Min($w, $h)
    Draw-Logo $g ($w / 2) ($h / 2 - $min * 0.12) ($min * 0.42)
    $font = New-Object System.Drawing.Font([System.Drawing.FontFamily]::GenericSansSerif, [float]($min / 11), [System.Drawing.FontStyle]::Bold)
    $fmt = New-Object System.Drawing.StringFormat
    $fmt.Alignment = [System.Drawing.StringAlignment]::Center
    $brush = New-Object System.Drawing.SolidBrush($white)
    $rect = New-Object System.Drawing.RectangleF([float]0, [float](($h / 2) + ($min * 0.16)), [float]$w, [float]($min * 0.2))
    $g.DrawString('K-Assist', $font, $brush, $rect, $fmt)
    $brush.Dispose(); $font.Dispose(); $fmt.Dispose(); $g.Dispose()
    Save-Canvas $bmp $_.FullName
    "splash $($_.Directory.Name) ${w}x${h}"
}
$logo.Dispose()
'brand assets regenerated from Logo.png'
