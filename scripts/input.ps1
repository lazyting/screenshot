# Tiny input simulator for automated UI self-tests (physical pixel coordinates).
# Usage: powershell -Sta -ExecutionPolicy Bypass -File input.ps1 -Script "move 100 200; down; move 400 300 12; up; key 0x0D; sleep 400"
param([Parameter(Mandatory = $true)][string]$Script)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Sim {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  public static void Key(byte vk, bool down) {
    byte sc = (byte)MapVirtualKey(vk, 0);
    keybd_event(vk, sc, down ? 0u : 2u, UIntPtr.Zero);
  }
}
"@
[Sim]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

$LDOWN = 0x0002; $LUP = 0x0004; $RDOWN = 0x0008; $RUP = 0x0010; $WHEEL = 0x0800

function Parse-Vk([string]$k) {
  if ($k -match '^0x') { return [byte][Convert]::ToInt32($k.Substring(2), 16) }
  $map = @{ enter = 0x0D; esc = 0x1B; ctrl = 0x11; shift = 0x10; alt = 0x12; f1 = 0x70; f2 = 0x71; f3 = 0x72; f4 = 0x73; f5 = 0x74; f6 = 0x75; f7 = 0x76; f8 = 0x77; f9 = 0x78; f10 = 0x79; f11 = 0x7A; f12 = 0x7B; tab = 0x09; back = 0x08; del = 0x2E; left = 0x25; up = 0x26; right = 0x27; down = 0x28; space = 0x20 }
  $l = $k.ToLower()
  if ($map.ContainsKey($l)) { return [byte]$map[$l] }
  return [byte][int][char]$k.ToUpper()[0]
}

foreach ($raw in $Script -split ';') {
  $cmd = $raw.Trim()
  if (-not $cmd) { continue }
  $p = $cmd -split '\s+'
  switch ($p[0].ToLower()) {
    'move' {
      $x = [int]$p[1]; $y = [int]$p[2]
      $steps = if ($p.Count -gt 3) { [int]$p[3] } else { 0 }
      if ($steps -le 0) { [Sim]::SetCursorPos($x, $y) | Out-Null }
      else {
        $pt = New-Object Sim+POINT
        [Sim]::GetCursorPos([ref]$pt) | Out-Null
        for ($i = 1; $i -le $steps; $i++) {
          $nx = [int]($pt.X + ($x - $pt.X) * $i / $steps)
          $ny = [int]($pt.Y + ($y - $pt.Y) * $i / $steps)
          [Sim]::SetCursorPos($nx, $ny) | Out-Null
          Start-Sleep -Milliseconds 25
        }
      }
    }
    'down' { [Sim]::mouse_event($LDOWN, 0, 0, 0, [UIntPtr]::Zero) }
    'up' { [Sim]::mouse_event($LUP, 0, 0, 0, [UIntPtr]::Zero) }
    'rdown' { [Sim]::mouse_event($RDOWN, 0, 0, 0, [UIntPtr]::Zero) }
    'rup' { [Sim]::mouse_event($RUP, 0, 0, 0, [UIntPtr]::Zero) }
    'rclick' {
      [Sim]::SetCursorPos([int]$p[1], [int]$p[2]) | Out-Null
      Start-Sleep -Milliseconds 60
      [Sim]::mouse_event($RDOWN, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40
      [Sim]::mouse_event($RUP, 0, 0, 0, [UIntPtr]::Zero)
    }
    'click' {
      [Sim]::SetCursorPos([int]$p[1], [int]$p[2]) | Out-Null
      Start-Sleep -Milliseconds 80
      [Sim]::mouse_event($LDOWN, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 50
      [Sim]::mouse_event($LUP, 0, 0, 0, [UIntPtr]::Zero)
    }
    'dblclick' {
      [Sim]::SetCursorPos([int]$p[1], [int]$p[2]) | Out-Null
      Start-Sleep -Milliseconds 80
      1..2 | ForEach-Object {
        [Sim]::mouse_event($LDOWN, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30
        [Sim]::mouse_event($LUP, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
      }
    }
    'wheel' { [Sim]::mouse_event($WHEEL, 0, 0, [int]$p[1], [UIntPtr]::Zero) }
    'key' {
      $vk = Parse-Vk $p[1]
      [Sim]::Key($vk, $true); Start-Sleep -Milliseconds 40; [Sim]::Key($vk, $false)
    }
    'keydown' { [Sim]::Key((Parse-Vk $p[1]), $true) }
    'keyup' { [Sim]::Key((Parse-Vk $p[1]), $false) }
    'sleep' { Start-Sleep -Milliseconds ([int]$p[1]) }
    'sweep' {
      $x1 = [int]$p[1]; $y1 = [int]$p[2]; $x2 = [int]$p[3]; $y2 = [int]$p[4]; $ms = [int]$p[5]
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      while ($sw.ElapsedMilliseconds -lt $ms) {
        $t = $sw.ElapsedMilliseconds / $ms
        $nx = [int]($x1 + ($x2 - $x1) * $t); $ny = [int]($y1 + ($y2 - $y1) * $t)
        [Sim]::SetCursorPos($nx, $ny) | Out-Null
        Start-Sleep -Milliseconds 6
      }
      [Sim]::SetCursorPos($x2, $y2) | Out-Null
    }
    default { Write-Output "unknown command: $cmd" }
  }
  Start-Sleep -Milliseconds 15
}
Write-Output "ok"
