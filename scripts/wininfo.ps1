param([string]$Proc = "snaplite")
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WI {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static List<string> List(uint want) {
    var res = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == want) {
        var t = new StringBuilder(256); GetWindowText(h, t, 256);
        var c = new StringBuilder(256); GetClassName(h, c, 256);
        RECT r; GetWindowRect(h, out r);
        long ex = GetWindowLongPtr(h, -20).ToInt64();
        uint aff = 0; GetWindowDisplayAffinity(h, out aff);
        res.Add(String.Format("hwnd={0} vis={1} topmost={2} toolwin={3} affinity=0x{4:X} rect=({5},{6})-({7},{8}) class={9} title={10}", h, IsWindowVisible(h), (ex & 0x8) != 0, (ex & 0x80) != 0, aff, r.L, r.T, r.R, r.B, c, t));
      }
      return true;
    }, IntPtr.Zero);
    return res;
  }
}
"@
[WI]::SetProcessDPIAware() | Out-Null
$p = Get-Process -Name $Proc -ErrorAction SilentlyContinue
if (-not $p) { "no process $Proc"; exit }
foreach ($x in $p) { foreach ($s in [WI]::List([uint32]$x.Id)) { $s } }
$fg = [WI]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 256
[WI]::GetWindowText($fg, $sb, 256) | Out-Null
"foreground=$fg title=$sb"
