# Capture the virtual screen (or a region of it) to a PNG. Physical pixels.
# Usage: shot.ps1 [-Out file.png] [-X 0] [-Y 0] [-W 0] [-H 0]
param([string]$Out = "D:\project\my\screenshot\.dev\shot.png", [int]$X = -99999, [int]$Y = -99999, [int]$W = 0, [int]$H = 0)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DpiAware { [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v); }
"@
[DpiAware]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
if ($X -eq -99999) { $X = $b.Left }
if ($Y -eq -99999) { $Y = $b.Top }
if ($W -le 0) { $W = $b.Width }
if ($H -le 0) { $H = $b.Height }
$bmp = New-Object System.Drawing.Bitmap $W, $H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size)
$g.Dispose()
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "$X,$Y ${W}x${H} -> $Out"
