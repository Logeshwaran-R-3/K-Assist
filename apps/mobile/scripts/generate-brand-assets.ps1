# Batch 4: regenerate launcher icon + splash PNGs in brand colours.
# Brand: bg #1F74BA (matches values/ic_launcher_background.xml + web header),
# bag #F8D706 with white handle (matches drawable-v24/ic_launcher_foreground.xml).
# Safe to re-run: overwrites PNGs in place, preserving each splash canvas size.
# Requires Windows PowerShell + System.Drawing (no installs).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Join-Path $PSScriptRoot '..\android\app\src\main\res'
$bg = [System.Drawing.Color]::FromArgb(0x1F, 0x74, 0xBA)
$bag = [System.Drawing.Color]::FromArgb(0xF8, 0xD7, 0x06)
$white = [System.Drawing.Color]::White

function Draw-Bag($g, [double]$cx, [double]$cy, [double]$w) {
    # Bag body in a 108-unit viewport (same path as the vector foreground),
    # scaled to width $w and centred on ($cx,$cy).
    $s = [double]$w / 108.0
    $ox = $cx - 54.0 * $s; $oy = $cy - 54.0 * $s
    $pts = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF([float]($ox + 32.0 * $s), [float]($oy + 42.0 * $s))),
        (New-Object System.Drawing.PointF([float]($ox + 76.0 * $s), [float]($oy + 42.0 * $s))),
        (New-Object System.Drawing.PointF([float]($ox + 80.0 * $s), [float]($oy + 86.0 * $s))),
        (New-Object System.Drawing.PointF([float]($ox + 28.0 * $s), [float]($oy + 86.0 * $s)))
    )
    $brush = New-Object System.Drawing.SolidBrush($bag)
    $g.FillPolygon($brush, $pts)
    $brush.Dispose()
    $pen = New-Object System.Drawing.Pen($white, [float](5.0 * $s))
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $rect = New-Object System.Drawing.RectangleF([float]($ox + 44.0 * $s), [float]($oy + 22.0 * $s), [float](20.0 * $s), [float](20.0 * $s))
    $g.DrawArc($pen, $rect, 180, 180)
    $pen.Dispose()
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
        Draw-Bag $g ($size / 2) ($size / 2) ($size * 0.95)
        $g.Dispose()
        Save-Canvas $bmp (Join-Path $dir "$kind.png")
    }
    $fgSize = [int](108 * $size / 48)
    $bmp = New-Object System.Drawing.Bitmap($fgSize, $fgSize)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    Draw-Bag $g ($fgSize / 2) ($fgSize / 2) ($fgSize * 0.95)
    $g.Dispose()
    Save-Canvas $bmp (Join-Path $dir 'ic_launcher_foreground.png')
}

# --- Splash screens: same canvas sizes, brand bg + bag + wordmark ---
Get-ChildItem $root -Recurse -Filter 'splash.png' | ForEach-Object {
    $src = [System.Drawing.Image]::FromFile($_.FullName)
    $w = $src.Width; $h = $src.Height; $src.Dispose()
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear($bg)
    $min = [Math]::Min($w, $h)
    Draw-Bag $g ($w / 2) ($h / 2 - $min * 0.06) ($min * 0.42)
    $font = New-Object System.Drawing.Font([System.Drawing.FontFamily]::GenericSansSerif, [float]($min / 11), [System.Drawing.FontStyle]::Bold)
    $fmt = New-Object System.Drawing.StringFormat
    $fmt.Alignment = [System.Drawing.StringAlignment]::Center
    $brush = New-Object System.Drawing.SolidBrush($white)
    $rect = New-Object System.Drawing.RectangleF([float]0, [float](($h / 2) + ($min * 0.10)), [float]$w, [float]($min * 0.2))
    $g.DrawString('K-Assist', $font, $brush, $rect, $fmt)
    $brush.Dispose(); $font.Dispose(); $fmt.Dispose(); $g.Dispose()
    Save-Canvas $bmp $_.FullName
    "splash $($_.Directory.Name) ${w}x${h}"
}
'brand assets regenerated'
