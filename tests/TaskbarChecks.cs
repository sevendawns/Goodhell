// Compile with the real launcher, using /main:TaskbarChecks. Never flash a user's window.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal static class TaskbarChecks
{
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    private static void Require(bool value, string name)
    {
        if (!value) throw new InvalidOperationException(name);
    }

    [STAThread]
    private static void Main()
    {
        const string kind = "Chrome_WidgetWin_1";
        foreach (var title in new[] { "Goodhell", "Goodhell (1)", "Goodhell (47)", "Goodhell (99+)" })
            Require(GoodhellTaskbar.Matches(title, kind, "msedge"), "app title");
        foreach (var title in new[] { "Goodhell - Microsoft Edge", "Goodhell (100)", "Goodhell (00)", "Not Goodhell", "Goodhell (3) - Notes" })
            Require(!GoodhellTaskbar.Matches(title, kind, "msedge"), "foreign title");
        Require(!GoodhellTaskbar.Matches("Goodhell", "Other", "msedge"), "foreign class");
        Require(!GoodhellTaskbar.Matches("Goodhell", kind, "notepad"), "foreign process");
        Require(GoodhellTaskbar.Matches("Goodhell (3)", "WindowsForms10.Window.8.app.0.2", "Goodhell"), "desktop app");
        Require(!GoodhellTaskbar.Matches("Goodhell", "WindowsForms10.Window.8.app.0.2", "notepad"), "other Windows app");
        Require(!GoodhellTaskbar.Matches("关闭 Goodhell", "WindowsForms10.Window.8.app.0.2", "Goodhell"), "close prompt");
        var hwnd = new IntPtr(123);
        var start = GoodhellTaskbar.Request(hwnd, true);
        var stop = GoodhellTaskbar.Request(hwnd, false);
        Require(start.hwnd == hwnd && start.cbSize == 32 && start.dwFlags == 2 && start.uCount == 3 && start.dwTimeout == 450, "x64 tray-only request");
        Require(stop.hwnd == hwnd && stop.dwFlags == 0 && stop.uCount == 0, "stop");
        var log = new List<bool>();
        int waits = 0;
        Action<IntPtr,bool> flash = (h,value) => {Require(h == hwnd, "target");log.Add(value);};
        Action delay = () => {waits++;};
        Require(!GoodhellTaskbar.Pulse(IntPtr.Zero, h => true, flash, delay), "no window");
        Require(!GoodhellTaskbar.Pulse(hwnd, h => false, flash, delay), "focused");
        Require(log.Count == 0 && waits == 0, "never flash in foreground");
        Require(GoodhellTaskbar.Pulse(hwnd, h => waits < 2, flash, delay), "background");
        Require(log.Count == 2 && log[0] && !log[1] && waits == 2, "stop on return");
        log.Clear(); waits = 0;
        Require(GoodhellTaskbar.Pulse(hwnd, h => true, flash, delay), "minimized");
        Require(log.Count == 2 && log[0] && !log[1] && waits == 28, "finite cycle");
        using (var f = new Form()) {
            f.ShowInTaskbar = false;
            var own = f.Handle;
            var before = GetForegroundWindow();
            GoodhellTaskbar.SetFlash(own, true);
            GoodhellTaskbar.SetFlash(own, false);
            Require(GetForegroundWindow() != own && !f.Visible, "no activation");
            Require(before != own, "no takeover");
        }
        Console.WriteLine("PASS: exact Edge app identity, tray-only x64 flags, focus cancellation, finite burst, real FlashWindowEx start/stop on hidden fixture");
    }
}
