// Real WebView, real server, isolated Win32 desktop, synthetic data and a
// randomly allocated port. No window, tray item or activation on the user's desktop.
using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class DesktopChecks
{
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, int access, IntPtr sa);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode, Size=104)]
    private struct Startup { internal int size; internal IntPtr reserved; internal string desktop; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Child { internal IntPtr process, thread; internal int pid, tid; }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern bool CreateProcess(string path, StringBuilder args, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, IntPtr environment, string cwd, ref Startup startup, out Child child);
    [DllImport("kernel32.dll")] private static extern int WaitForSingleObject(IntPtr handle, int ms);
    [DllImport("kernel32.dll")] private static extern bool GetExitCodeProcess(IntPtr handle, out int code);
    [DllImport("kernel32.dll")] private static extern bool TerminateProcess(IntPtr handle, int code);
    private static readonly string Name = "Goodhell.Test." + Guid.NewGuid().ToString("N");
    private static int port;
    private static int result;
    private static string root = Directory.GetCurrentDirectory();
    private static LocalService Service()
    {
        return new LocalService(root, port, "tests/desktop-service.mjs", Path.Combine(root,"test-artifacts",Name));
    }
    private static void Deliver(LocalService svc)
    {
        var field = typeof(LocalService).GetField("child", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
        var child = (System.Diagnostics.Process)field.GetValue(svc);
        child.StandardInput.WriteLine("deliver");
        child.StandardInput.Flush();
    }
    private static void Require(bool value, string message)
    {
        if (!value) throw new Exception(message);
        Console.WriteLine("OK " + message);
    }
    private static void Failed(Exception error)
    {
        result = 1;
        Console.Error.WriteLine(error.ToString());
        Application.ExitThread();
    }
    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        try {
            if (args.Length == 0) {
                var desktop = CreateDesktop(Name, IntPtr.Zero, IntPtr.Zero, 0, 0x1ff, IntPtr.Zero);
                Require(desktop != IntPtr.Zero, "isolated desktop");
                var info = new Startup { size = 104, desktop = Name };
                Child child;
                var file = System.Reflection.Assembly.GetExecutingAssembly().Location;
                if (!CreateProcess(file, new StringBuilder("\"" + file + "\" child"), IntPtr.Zero, IntPtr.Zero, true,
                    0x08000000, IntPtr.Zero, root, ref info, out child))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                if (WaitForSingleObject(child.process, 75000) != 0) {
                    TerminateProcess(child.process, 2);
                    throw new TimeoutException("desktop test timed out");
                }
                int code;
                var trace = Path.Combine(root, "test-artifacts", "DesktopChecks.trace");
                if (File.Exists(trace)) Console.Write(File.ReadAllText(trace));
                return GetExitCodeProcess(child.process, out code) ? code : 1;
            }
            var output = new StreamWriter(Path.Combine(root, "test-artifacts", "DesktopChecks.trace"), false, Encoding.UTF8);
            output.AutoFlush = true;
            Console.SetOut(output);
            Console.SetError(output);
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            port = ((IPEndPoint)listener.LocalEndpoint).Port;
            listener.Stop();
            Require(port != 3721, "isolated port");
            Environment.SetEnvironmentVariable("GH_TEST_DESKTOP_PORT", port.ToString());
            Goodhell.LoadBrowser(root);
            return Run();
        } catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }
    private static int Run()
    {
        Application.ThreadException += (s, e) => Failed(e.Exception);
        using (var host = Service())
        using (var remote = Service()) {
            var smoke = Task.Run(async () => {
                await Until(() => remote.Listening() && remote.Ready(), "boot via production tray event loop");
                DesktopChannel.Send(Name + ".cold","");
                await Task.Delay(1200);
                Require(remote.Stop(), "underlying service can quit separately");
            });
            Require(GoodhellWindow.Run(host, Name + ".cold", "", true) == 0, "owned browser exits with its server");
            smoke.GetAwaiter().GetResult();
        }
        using (var svc = Service())
        using (var win = new GoodhellWindow(svc, ""))
        using (var channel = DesktopChannel.Listen(Name, win.Restore)) {
            win.Tray.Visible = true;
            win.Show();
            win.BeginInvoke(new Action(() => Test(win, svc)));
            Application.Run();
        }
        return result;
    }
    private static async Task Until(Func<bool> condition, string desc)
    {
        for (int i = 0; i < 120 && !condition(); i++) await Task.Delay(100);
        Require(condition(), desc);
    }
    private static Button CheckChoices(CloseChoice prompt, DialogResult answer)
    {
        // DrawToBitmap can paint a button over an overlapping label. Ask
        // the live window which control would receive a click instead.
        var children = prompt.Controls.Cast<Control>().ToArray();
        foreach (var control in children) {
            if (!control.Visible || !prompt.ClientRectangle.Contains(control.Bounds) ||
                children.Any(other => other != control && other.Bounds.IntersectsWith(control.Bounds)))
                throw new Exception("Clipped or overlapping dialog control: " + control.Bounds);
        }
        var buttons = children.OfType<Button>().ToArray();
        foreach (var button in buttons) {
            var text = TextRenderer.MeasureText(button.Text, button.Font);
            if (!button.Enabled || text.Width > button.ClientSize.Width || text.Height > button.ClientSize.Height)
                throw new Exception("Unreadable button: " + button.Text);
            foreach (int x in new[] { button.Left + 2, button.Width / 2 + button.Left, button.Right - 3 })
            foreach (int y in new[] { button.Top + 2, button.Height / 2 + button.Top, button.Bottom - 3 }) {
                if (prompt.GetChildAtPoint(new Point(x,y)) != button)
                    throw new Exception("Obscured button: " + button.Text + " at " + x + "," + y);
            }
        }
        Require(buttons.Length == 3, "three visible buttons, 27 native hit tests");
        return buttons.Single(b => b.DialogResult == answer);
    }
    private static void Choose(GoodhellWindow win, DialogResult answer, bool x = false)
    {
        bool clicked = false;
        using (var timer = new Timer { Interval = 90 }) {
            timer.Tick += (s,e) => {
                var prompt = Application.OpenForms.OfType<CloseChoice>().SingleOrDefault();
                if (prompt == null) return;
                timer.Stop();
                var choice = CheckChoices(prompt, answer);
                if (x) {
                    using (var bitmap = new Bitmap(prompt.Width, prompt.Height)) {
                        prompt.DrawToBitmap(bitmap, new Rectangle(Point.Empty, prompt.Size));
                        Console.WriteLine("Dialog size " + prompt.Size + " scale " + prompt.AutoScaleDimensions);
                        bitmap.Save(Path.Combine(root, "test-artifacts", "close-choice.png"), System.Drawing.Imaging.ImageFormat.Png);
                    }
                }
                clicked = true;
                if (x) prompt.Close();
                else choice.PerformClick();
            };
            timer.Start();
            win.Close();
        }
        Require(clicked, "native close dialog " + (x ? "X" : answer.ToString()));
    }
    private static async void Test(GoodhellWindow win, LocalService svc)
    {
        try {
            await win.Initialize();
            Require(win.Visible && win.Tray.Visible && svc.Owned && svc.Ready(), "WebView, tray and live child");
            var web = win.Browser.CoreWebView2;
            string body = "";
            for (int i = 0; i < 120; i++) {
                await Task.Delay(100);
                body = await web.ExecuteScriptAsync("document.body.innerText");
                if (body.Contains("桌面验证")) break;
            }
            Require(body.Contains("桌面验证"), "React UI with synthetic conversation");
            Console.WriteLine("CSS viewport " + await web.ExecuteScriptAsync("[innerWidth,innerHeight,devicePixelRatio]"));
            using (var picture = File.Create(Path.Combine(root, "test-artifacts", "shell-viewport.png")))
                await web.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, picture);
            string saved = null;
            web.DownloadStarting += (sender, e) => {
                saved = Path.GetFileName(e.ResultFilePath);
                e.Cancel = true;
                e.Handled = true;
            };
            await web.ExecuteScriptAsync("(()=>{let a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['sample']));a.download='Goodhell-QA.txt';a.click()})()");
            await Until(() => saved == "Goodhell-QA.txt", "report download reaches WebView, cancelled by test");
            Require(win.Inside(svc.Address + "?room=lab_1") && !win.Inside("file:///C:/") &&
                !win.Inside("javascript:alert(1)") && !win.Inside("https://example.com") &&
                !win.Inside(svc.Address + "files/user.html") && !win.Inside("http://127.0.0.1:3721/"), "stay on authorized app");
            Require(!DesktopChannel.IsRoom("a&b") && !DesktopChannel.IsRoom("x\n") && !DesktopChannel.IsRoom(new String('x', 61)), "room input restrictions");
            await web.ExecuteScriptAsync("window.goodhellProbe='same-page';document.title='Goodhell (2)'");
            await Until(() => win.Tray.Text == "Goodhell (2)" && win.Text == win.Tray.Text, "unread title in tray");
            Choose(win, DialogResult.Cancel, true);
            Choose(win, DialogResult.Cancel);
            Require(win.Visible && svc.Ready(), "cancel and X leave everything running");
            Choose(win, DialogResult.Yes);
            Require(!win.Visible && win.Tray.Visible && svc.Ready(), "tray-only mode without shutdown");
            await Task.Delay(150);
            Console.WriteLine("Hidden page " + await web.ExecuteScriptAsync("[document.hidden,document.hasFocus()]"));
            Require((await web.ExecuteScriptAsync("document.hidden || !document.hasFocus()")) == "true", "hidden chat is not marked as focused");
            Deliver(svc);
            await Until(() => win.Tray.Text == "Goodhell (1)", "real message updates unread count");
            await Task.Delay(800);
            Require(win.Tray.Text == "Goodhell (1)", "unread while in tray");
            win.Tray.ContextMenuStrip.Items[0].PerformClick();
            Require(win.Visible, "tray menu returns to app");
            await Until(() => win.Tray.Text == "Goodhell", "message read when window returns");
            win.WindowState = FormWindowState.Minimized;
            await Task.Delay(200);
            Require(!win.Browser.Visible && (await web.ExecuteScriptAsync("document.hidden || !document.hasFocus()")) == "true", "minimized window preserves unread");
            win.Restore("");
            Require(win.Browser.Visible && win.WindowState == FormWindowState.Normal, "restore minimized browser");
            Choose(win, DialogResult.Yes);
            await Task.Run(() => DesktopChannel.Send(Name, ""));
            await Until(() => win.Visible, "second launch restores hidden window");
            Require((await web.ExecuteScriptAsync("window.goodhellProbe")) == "\"same-page\"", "page retained");
            bool routed = false;
            web.NavigationStarting += (sender, e) => { if (e.Uri == svc.Address + "?room=lab_1") routed = true; };
            await Task.Run(() => DesktopChannel.Send(Name, "lab_1"));
            await Until(() => routed, "open the requested room only");
            Choose(win, DialogResult.No);
            await Until(() => win.IsDisposed && !svc.Listening() && svc.Ended, "full exit and service stop");
            using (var other = Service())
            using (var bg = new GoodhellWindow(other, "")) {
                bg.Tray.Visible = true;
                await bg.Initialize();
                Require(!bg.Visible && bg.Tray.Visible && other.Ready(), "tray-only cold start");
                bg.Restore("");
                Require(bg.Visible, "show from tray");
                await bg.Browser.CoreWebView2.ExecuteScriptAsync("document.readyState");
                await Until(() => bg.Browser.Source != null && bg.Inside(bg.Browser.Source.ToString()), "app navigation");
                await Task.Delay(450);
                await bg.Browser.CoreWebView2.ExecuteScriptAsync("fetch('/api/quit',{method:'POST',headers:{'Content-Type':'application/json','x-weizuo':'1'},body:'{}'}).then(()=>window.close())");
                await Until(() => bg.IsDisposed && !other.Listening() && other.Ended, "settings quit removes shell");
            }
            using (var owner = Service()) {
                await Task.Run(() => owner.Start());
                using (var attached = Service()) {
                    attached.Start();
                    Require(!attached.Owned && attached.Ready(), "attach without duplicate backend");
                }
                Require(owner.Ready(), "detached observer did not own service");
            }
            using (var probe = Service()) await Until(() => !probe.Listening(), "lost tray pipe stops owned backend");
            Application.ExitThread();
        } catch (Exception ex) { Failed(ex); }
    }
}
