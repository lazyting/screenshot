# Creates a plain WinForms window for testing window detection.
param([int]$X = 4300, [int]$Y = 150, [int]$W = 700, [int]$H = 450, [int]$LifeSec = 45, [string]$Title = "SnapLite Detect Test")
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.Text = $Title
$f.StartPosition = 'Manual'
$f.Location = New-Object System.Drawing.Point($X, $Y)
$f.Size = New-Object System.Drawing.Size($W, $H)
$f.BackColor = [System.Drawing.Color]::FromArgb(245, 240, 225)
$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = "Hello from helper window"
$lbl.Font = New-Object System.Drawing.Font("Segoe UI", 16)
$lbl.AutoSize = $true
$lbl.Location = New-Object System.Drawing.Point(30, 30)
$f.Controls.Add($lbl)
$btn = New-Object System.Windows.Forms.Button
$btn.Text = "OK"
$btn.Location = New-Object System.Drawing.Point(30, 90)
$btn.Size = New-Object System.Drawing.Size(120, 40)
$f.Controls.Add($btn)
$t = New-Object System.Windows.Forms.Timer
$t.Interval = $LifeSec * 1000
$t.Add_Tick({ $f.Close() })
$t.Start()
[System.Windows.Forms.Application]::Run($f)
