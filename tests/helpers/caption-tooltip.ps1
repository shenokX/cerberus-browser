param([long]$Handle, [int]$TargetX, [int]$TargetY, [string]$Screenshot)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class CaptionTooltip {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  private delegate bool EnumProc(IntPtr hwnd, IntPtr data);

  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int limit);

  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);

  public static string[] VisibleNear(IntPtr window, int x, int y, int dpi) {
    var results = new List<string>();
    uint windowPid;
    GetWindowThreadProcessId(window, out windowPid);
    EnumWindows((hwnd, _) => {
      Rect bounds;
      if (hwnd == window || !IsWindowVisible(hwnd) || !GetWindowRect(hwnd, out bounds)) return true;
      var height = bounds.Bottom - bounds.Top;
      if (height < 8 || height > 60 * dpi / 96 || bounds.Top < y || bounds.Top > y + 100 * dpi / 96 ||
          bounds.Left > x + 35 * dpi / 96 || bounds.Right < x - 50 * dpi / 96) return true;

      var className = new StringBuilder(64);
      GetClassName(hwnd, className, className.Capacity);
      var kind = className.ToString();
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      if (kind == "MicrosoftWindowsTooltip" || kind == "tooltips_class32" ||
          (kind == "Chrome_WidgetWin_1" && pid == windowPid)) results.Add(kind);
      return true;
    }, IntPtr.Zero);
    return results.ToArray();
  }
}
'@

$window = [IntPtr]::new($Handle)
[void][CaptionTooltip]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
[void][CaptionTooltip]::SetForegroundWindow($window)
if ([CaptionTooltip]::GetForegroundWindow() -ne $window) { throw 'Could not focus the test window' }

$client = [CaptionTooltip+Rect]::new()
$origin = [CaptionTooltip+Point]::new()
$cursor = [CaptionTooltip+Point]::new()
[void][CaptionTooltip]::GetClientRect($window, [ref]$client)
[void][CaptionTooltip]::ClientToScreen($window, [ref]$origin)
[void][CaptionTooltip]::GetCursorPos([ref]$cursor)
$scale = [CaptionTooltip]::GetDpiForWindow($window) / 96
$right = $origin.X + $client.Right
$x = $origin.X + [int]($TargetX * $scale)
$y = $origin.Y + [int]($TargetY * $scale)
$peak = @()

try {
  [void][CaptionTooltip]::SetCursorPos(($x - 170), ($y + 110))
  Start-Sleep -Milliseconds 150
  [void][CaptionTooltip]::SetCursorPos($x, $y)
  for ($sample = 0; $sample -lt 20; $sample++) {
    Start-Sleep -Milliseconds 175
    if ([CaptionTooltip]::GetForegroundWindow() -ne $window) { throw 'The test window lost focus' }
    $visible = @([CaptionTooltip]::VisibleNear($window, $x, $y, [int](96 * $scale)))
    if ($visible.Count -le $peak.Count) { continue }
    $peak = $visible
    if ($Screenshot) {
      $bitmap = [Drawing.Bitmap]::new([int](140 * $scale), [int](95 * $scale))
      $graphics = [Drawing.Graphics]::FromImage($bitmap)
      try {
        $graphics.CopyFromScreen(($right - $bitmap.Width), $origin.Y, 0, 0, $bitmap.Size)
        $bitmap.Save($Screenshot)
      } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
      }
    }
  }
  @{ count = $peak.Count; tooltips = $peak } | ConvertTo-Json -Compress
} finally {
  [void][CaptionTooltip]::SetCursorPos($cursor.X, $cursor.Y)
}
