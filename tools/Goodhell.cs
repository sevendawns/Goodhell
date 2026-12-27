using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.NetworkInformation;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
[assembly: AssemblyTitle("Goodhell")]
[assembly: AssemblyProduct("Goodhell")]
[assembly: AssemblyDescription("Goodhell · AI 群聊")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

internal sealed class LocalService : IDisposable
{
    internal readonly string Address, Root, BrowserProfile;
    private readonly int port;
    private readonly string script;
    private Process child;
    internal bool Owned { get { return child != null; } }
    internal bool Ended { get { return Owned ? child.HasExited : !Listening(); } }
    internal LocalService(string root, int port = 3721, string script = "server/main.mjs", string profile = null)
    {
        this.port = port;
        Root = root;
        this.script = script;
        BrowserProfile = profile ?? Path.Combine(root, ".run", "WebView2");
        Address = "http://127.0.0.1:" + port + "/";
    }
    internal bool Listening()
    {
        foreach (IPEndPoint ep in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners())
            if (ep.Port == port && (ep.Address.Equals(IPAddress.Loopback) || ep.Address.Equals(IPAddress.Any)))
                return true;
        return false;
    }
    private HttpWebRequest Request(string path)
    {
        var request = (HttpWebRequest)WebRequest.Create(Address + path);
        request.Proxy = null;
        request.Timeout = request.ReadWriteTimeout = 1800;
        request.AllowAutoRedirect = request.KeepAlive = false;
        return request;
    }
    internal bool Ready()
    {
        try {
            var request = Request("health");
            using (var response = request.GetResponse())
            using (var stream = new StreamReader(response.GetResponseStream())) {
                var json = new JavaScriptSerializer { MaxJsonLength = 8192 };
                var status = json.Deserialize<Dictionary<string, string>>(stream.ReadToEnd());
                return status["app"] == "weizuo" && status["name"] == "Goodhell";
            }
        } catch { return false; }
    }
    internal string NodePath()
    {
        string bundled = Path.Combine(Root, "runtime", "node", "node.exe");
        if (File.Exists(bundled)) return bundled;
        var folders = new List<string> { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs") };
        var installed = Path.Combine(Root, ".run", "node-path.txt");
        if (File.Exists(installed)) {
            var location = File.ReadAllText(installed).Trim();
            if (Path.IsPathRooted(location) && Path.GetFileName(location).Equals("node.exe", StringComparison.OrdinalIgnoreCase) && File.Exists(location))
                return location;
        }
        folders.AddRange((Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'));
        foreach (string item in folders) {
            string folder = item.Trim().Trim('"');
            if (String.IsNullOrEmpty(folder) || !Path.IsPathRooted(folder)) continue;
            string path = Path.Combine(folder, "node.exe");
            if (File.Exists(path)) return path;
        }
        throw new ApplicationException("找不到 Node.js，请检查安装路径并重新创建快捷方式。");
    }
    internal void Start()
    {
        if (Listening()) {
            if (Ready()) return;
            throw new ApplicationException("本机端口 " + port + " 已在使用，请检查占用端口的服务。");
        }
        if (!File.Exists(Path.Combine(Root, script))) throw new ApplicationException("没有找到 Goodhell 的服务文件。请从程序目录启动。");
        var info = new ProcessStartInfo(NodePath(), script + " --desktop") {
            WorkingDirectory = Root, CreateNoWindow = true, UseShellExecute = false,
            // The other end belongs to this desktop process alone. Losing
            // the tray process stops its server even on abnormal termination.
            RedirectStandardInput = true
        };
        child = Process.Start(info);
        for (int i = 0; i < 100 && !child.HasExited; i++) {
            if (Listening() && Ready() && !child.HasExited) return;
            Thread.Sleep(180);
        }
        throw new ApplicationException("启动本机服务失败。请检查 Node.js 24、程序目录和端口 " + port + "。");
    }
    public void Dispose()
    {
        if (child == null) return;
        try { child.StandardInput.Close(); } catch (IOException) {}
        child.Dispose();
        child = null;
    }
    internal bool Stop()
    {
        if (Ended) return !Listening();
        if (Ready()) {
            try {
                var req = Request("api/quit");
                req.Method = "POST";
                req.Headers["x-weizuo"] = "1";
                req.ContentType = "application/json";
                req.ContentLength = 2;
                using (var stream = req.GetRequestStream()) stream.Write(new byte[] { 123, 125 }, 0, 2);
                using (req.GetResponse()) {}
            } catch (WebException) { /* The service may already be draining. */ }
        }
        if (Owned) {
            try { child.StandardInput.Close(); } catch (IOException) {}
        }
        for (int i = 0; i < 80; i++) {
            if (Ended && !Listening()) return true;
            Thread.Sleep(100);
        }
        return false;
    }
}

// Reopening the shortcut restores the existing window, even when hidden.
// A local launch can pass only a room ID, never a URL, command or script.
internal static class DesktopChannel
{
    internal static bool IsRoom(string id) { return Regex.IsMatch(id, @"\A[a-z0-9_-]{1,60}\z"); }
    internal static void Send(string name, string room)
    {
        using (var client = new NamedPipeClientStream(".", name, PipeDirection.Out, PipeOptions.None, TokenImpersonationLevel.Identification)) {
            client.Connect(5000);
            byte[] bytes = Encoding.ASCII.GetBytes("+" + room);
            client.Write(bytes, 0, bytes.Length);
        }
    }
    internal static NamedPipeServerStream Listen(string name, Action<string> restore)
    {
        var access = new PipeSecurity();
        access.SetAccessRuleProtection(true, false);
        access.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
        var pipe = new NamedPipeServerStream(name, PipeDirection.In, 1, PipeTransmissionMode.Message,
            PipeOptions.Asynchronous, 128, 128, access);
        Receive(pipe, restore);
        return pipe;
    }
    private static async void Receive(NamedPipeServerStream pipe, Action<string> restore)
    {
        var buf = new byte[64];
        while (true) {
            try {
                await Task.Factory.FromAsync(pipe.BeginWaitForConnection, pipe.EndWaitForConnection, null);
                var read = pipe.ReadAsync(buf, 0, buf.Length);
                if (await Task.WhenAny(read, Task.Delay(1200)) == read) {
                    int length = await read;
                    if (length > 0 && buf[0] == 43 && pipe.IsMessageComplete) {
                        var room = Encoding.ASCII.GetString(buf, 1, length - 1);
                        if (room == "" || IsRoom(room)) restore(room);
                    }
                }
            } catch (IOException) {}
              catch (ObjectDisposedException) { return; }
              catch (InvalidOperationException) { return; }
            try { if (pipe.IsConnected) pipe.Disconnect(); }
            catch (IOException) {}
            catch (InvalidOperationException) { return; }
        }
    }
}

internal static class Goodhell
{
    internal static void LoadBrowser(string root)
    {
        AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs args) {
            string name = new AssemblyName(args.Name).Name;
            if (name != "Microsoft.Web.WebView2.Core" && name != "Microsoft.Web.WebView2.WinForms") return null;
            return Assembly.LoadFrom(Path.Combine(root, "vendor", "WebView2", name + ".dll"));
        };
    }
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--taskbar-alert") {
            try { return GoodhellTaskbar.Alert() ? 0 : 2; } catch { return 1; }
        }
        if (args.Length == 1 && args[0] == "--check-taskbar") {
            try { return GoodhellTaskbar.Find() == IntPtr.Zero ? 2 : 0; } catch { return 1; }
        }
        bool check = args.Length == 1 && args[0] == "--check";
        bool wait = args.Length == 1 && args[0] == "--no-window";
        bool tray = args.Length == 1 && args[0] == "--background";
        string room = args.Length == 2 && args[0] == "--room" && DesktopChannel.IsRoom(args[1]) ? args[1] : "";
        if (args.Length != 0 && !check && !wait && !tray && room == "") return 2;
        try {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            using (var service = new LocalService(root)) {
                if (check) return service.Listening() && service.Ready() && File.Exists(service.NodePath()) ? 0 : 2;
                if (wait) {
                    using (var launcher = Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--background") {
                        WorkingDirectory = root, UseShellExecute = false, WindowStyle = ProcessWindowStyle.Hidden
                    })) {
                        for (int i = 0; i < 125; i++) {
                            if (service.Listening() && service.Ready()) return 0;
                            if (launcher.HasExited && launcher.ExitCode != 0) break;
                            Thread.Sleep(200);
                        }
                    }
                    return 1;
                }
                string name = "Goodhell.Desktop." + Process.GetCurrentProcess().SessionId;
                using (var guard = new Mutex(false, @"Local\" + name)) {
                    bool own;
                    try { own = guard.WaitOne(0); } catch (AbandonedMutexException) { own = true; }
                    if (!own) {
                        if (!tray) DesktopChannel.Send(name, room);
                        return 0;
                    }
                    try {
                        LoadBrowser(root);
                        return GoodhellWindow.Run(service, name, room, tray);
                    } finally { guard.ReleaseMutex(); }
                }
            }
        } catch (Exception ex) {
            if (!check && !wait && !tray) MessageBox.Show("无法打开 Goodhell。\n" + ex.Message, "Goodhell", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

// A short-lived, windowless entry point. Never activate, restore, move or
// send keystrokes to the window. The chat server passes no message data.
internal static class GoodhellTaskbar
{
    [StructLayout(LayoutKind.Sequential)]
    internal struct FLASHWINFO {
        public uint cbSize;
        public IntPtr hwnd;
        public uint dwFlags;
        public uint uCount;
        public uint dwTimeout;
    }
    private delegate bool Visitor(IntPtr hwnd, IntPtr param);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor visit, IntPtr param);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int capacity);
    [DllImport("user32.dll")] private static extern bool FlashWindowEx(ref FLASHWINFO info);
    private const uint FLASHW_TRAY = 2, FLASHW_STOP = 0;

    internal static bool Matches(string caption, string windowClass, string processName)
    {
        // Match the native shell and older Edge app windows, never a tab.
        return ((windowClass == "Chrome_WidgetWin_1" &&
            String.Equals(processName, "msedge", StringComparison.OrdinalIgnoreCase)) ||
            (windowClass.StartsWith("WindowsForms10.Window.", StringComparison.Ordinal) &&
            String.Equals(processName, "Goodhell", StringComparison.OrdinalIgnoreCase))) &&
            Regex.IsMatch(caption, @"\AGoodhell(?: \((?:[1-9][0-9]?|99\+)\))?\z");
    }
    private static bool IsApp(IntPtr window)
    {
        if (window == IntPtr.Zero || !IsWindowVisible(window)) return false;
        var buffer = new StringBuilder(96);
        if (GetClassName(window, buffer, buffer.Capacity) == 0) return false;
        var windowClass = buffer.ToString();
        if (windowClass != "Chrome_WidgetWin_1" && !windowClass.StartsWith("WindowsForms10.Window.", StringComparison.Ordinal)) return false;
        buffer.Clear();
        if (GetWindowText(window, buffer, buffer.Capacity) == 0) return false;
        string caption = buffer.ToString();
        if (!caption.StartsWith("Goodhell", StringComparison.Ordinal)) return false;
        uint pid;
        if (GetWindowThreadProcessId(window, out pid) == 0) return false;
        try {
            using (var process = Process.GetProcessById((int)pid))
                return Matches(caption, windowClass, process.ProcessName);
        } catch (ArgumentException) { return false; }
          catch (InvalidOperationException) { return false; }
          catch (System.ComponentModel.Win32Exception) { return false; }
    }
    internal static IntPtr Find()
    {
        IntPtr match = IntPtr.Zero;
        EnumWindows(delegate(IntPtr hwnd, IntPtr param) {
            if (!IsApp(hwnd)) return true;
            match = hwnd;
            return false;
        }, IntPtr.Zero);
        return match;
    }
    internal static FLASHWINFO Request(IntPtr hwnd, bool start)
    {
        return new FLASHWINFO {
            cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO)), hwnd = hwnd,
            dwFlags = start ? FLASHW_TRAY : FLASHW_STOP,
            uCount = start ? 3u : 0u, dwTimeout = start ? 450u : 0u
        };
    }
    internal static void SetFlash(IntPtr hwnd, bool start)
    {
        var request = Request(hwnd, start);
        // The return value reports the previous caption state, not success.
        FlashWindowEx(ref request);
    }
    internal static bool Pulse(IntPtr hwnd, Func<IntPtr, bool> background,
        Action<IntPtr, bool> flash, Action delay)
    {
        if (hwnd == IntPtr.Zero || !background(hwnd)) return false;
        flash(hwnd, true);
        try {
            // Stop immediately when the user returns, and also clear the
            // final taskbar highlight after three on/off pairs.
            for (int i = 0; i < 28; i++) {
                delay();
                if (!background(hwnd)) break;
            }
        } finally {
            flash(hwnd, false);
        }
        return true;
    }
    internal static bool Alert()
    {
        IntPtr window = Find();
        return Pulse(window,
            h => GetForegroundWindow() != h && IsApp(h) && !IsApp(GetForegroundWindow()),
            (h, start) => { if (IsApp(h)) SetFlash(h, start); },
            () => Thread.Sleep(100));
    }
}
