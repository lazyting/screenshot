# Save the clipboard image (if any) to a PNG and print its size.
# Usage: powershell -Sta -File clip.ps1 -Out D:\...\clip.png
param([string]$Out = "D:\project\my\screenshot\.dev\clip.png")
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -eq $img) { Write-Output "no-image"; exit 0 }
$img.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
Write-Output "$($img.Width)x$($img.Height) -> $Out"
$img.Dispose()
