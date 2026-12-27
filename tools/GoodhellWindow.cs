using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class CloseChoice : Form
{
    internal CloseChoice(Icon icon)
    {
        SuspendLayout();
        Text = "关闭 Goodhell";
        Icon = icon;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = ShowInTaskbar = false;
        StartPosition = FormStartPosition.CenterParent;
        BackColor = Color.White;
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Microsoft YaHei UI", 9.75f);
        ClientSize = new Size(464, 215);
        // A fixed multiline Label can be scaled twice by WinForms at high
        // DPI. Fit the actual text so its window never covers the buttons.
        Controls.Add(new Label {
            Text = "关闭窗口后，是否继续运行？", Location = new Point(22, 19), AutoSize = true,
            Font = new Font(Font.FontFamily, 13, FontStyle.Bold), ForeColor = Color.FromArgb(27, 42, 66)
        });
        Controls.Add(new Label {
            Text = "后台运行时，聊天和研究仍可能消耗额度。\r\n点击任务栏右侧的 Goodhell 图标即可返回。\r\n彻底退出会停止服务，保留已保存的记录。",
            Location = new Point(23, 59), AutoSize = true, ForeColor = Color.FromArgb(65, 83, 111)
        });
        var back = Choice("后台运行", 111, DialogResult.Yes);
        var quit = Choice("彻底退出", 222, DialogResult.No);
        var cancel = Choice("取消", 333, DialogResult.Cancel);
        back.ForeColor = quit.ForeColor = Color.FromArgb(32, 89, 190);
        back.BackColor = Color.FromArgb(239, 245, 255);
        back.FlatAppearance.MouseOverBackColor = Color.FromArgb(220, 233, 255);
        CancelButton = cancel;
        ActiveControl = cancel;
        ResumeLayout(true);
    }
    private Button Choice(string label, int x, DialogResult answer)
    {
        var button = new Button {
            Text = label, DialogResult = answer, FlatStyle = FlatStyle.Flat, BackColor = Color.White,
            Bounds = new Rectangle(x, 155, 104, 36), UseVisualStyleBackColor = false
        };
        button.FlatAppearance.BorderColor = Color.FromArgb(202, 215, 237);
        button.FlatAppearance.MouseOverBackColor = Color.FromArgb(239, 245, 255);
        Controls.Add(button);
        return button;
    }
}

internal sealed class GoodhellWindow : Form
{
    [DllImport("user32.dll")] internal static extern bool SetProcessDPIAware();
    private readonly LocalService service;
    private readonly Uri origin;
    private readonly Timer monitor = new Timer { Interval = 1800 };
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    internal readonly NotifyIcon Tray;
    internal readonly WebView2 Browser = new WebView2 { Dock = DockStyle.Fill };
    private string room;
    private bool loaded, leaving, prompting, stopping;
    private Task startup;
    private int result;
    private CoreWebView2 web { get { return Browser.CoreWebView2; } }

    internal static int Run(LocalService service, string name, string room, bool tray)
    {
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Configure(service.Root);
        using (var window = new GoodhellWindow(service, room))
        using (DesktopChannel.Listen(name, window.Restore)) {
            window.FormClosed += delegate { Application.ExitThread(); };
            window.Tray.Visible = true;
            if (!tray) window.Show();
            window.BeginInvoke(new Action(window.Startup));
            Application.Run();
            return window.result;
        }
    }
    internal static void Configure(string root)
    {
        CoreWebView2Environment.SetLoaderDllFolderPath(Path.Combine(root, "vendor", "WebView2"));
        if (String.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString()))
            throw new ApplicationException("请先安装 Microsoft Edge WebView2 运行时。");
    }
    internal GoodhellWindow(LocalService service, string room)
    {
        this.service = service;
        this.room = room;
        origin = new Uri(service.Address);
        Text = "Goodhell";
        Icon = new Icon(Path.Combine(service.Root, "public", "goodhell.ico"));
        BackColor = Color.FromArgb(245, 248, 252);
        StartPosition = FormStartPosition.CenterScreen;
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        float scale;
        using (var screen = Graphics.FromHwnd(IntPtr.Zero)) scale = screen.DpiX / 96f;
        Size = new Size(Math.Min((int)(1420 * scale), area.Width), Math.Min((int)(950 * scale), area.Height));
        MinimumSize = new Size(Math.Min((int)(480 * scale), area.Width), Math.Min((int)(400 * scale), area.Height));
        menu.Items.Add("打开 Goodhell", null, (s, e) => Restore(""));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("彻底退出", null, (s, e) => ConfirmExit());
        Tray = new NotifyIcon { Icon = Icon, Text = Text, ContextMenuStrip = menu };
        Tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) Restore(""); };
        Controls.Add(Browser);
        Resize += (s, e) => Browser.Visible = Visible && WindowState != FormWindowState.Minimized;
        VisibleChanged += (s, e) => Browser.Visible = Visible && WindowState != FormWindowState.Minimized;
        // Create the dispatcher even when launched directly into the tray.
        var handle = Handle;
        monitor.Tick += (s, e) => CheckService();
    }
    private async void Startup()
    {
        string error;
        try {
            await Initialize();
            return;
        } catch (Exception ex) {
            error = ex.Message;
        }
        if (stopping || leaving) return;
        stopping = true;
        result = 1;
        if (service.Owned) await Task.Run(() => service.Stop());
        MessageBox.Show(this, "启动失败，请检查本机服务和 WebView2 运行时。\n" + error, "Goodhell",
            MessageBoxButtons.OK, MessageBoxIcon.Error);
        Finish();
    }
    internal async Task Initialize()
    {
        var env = await CoreWebView2Environment.CreateAsync(null, service.BrowserProfile);
        if (leaving || stopping) return;
        await Browser.EnsureCoreWebView2Async(env);
        if (leaving || stopping) return;
        Browser.Visible = Visible && WindowState != FormWindowState.Minimized;
        var settings = web.Settings;
        settings.IsStatusBarEnabled = settings.AreHostObjectsAllowed = settings.IsWebMessageEnabled = false;
        settings.IsGeneralAutofillEnabled = settings.IsPasswordAutosaveEnabled = false;
        web.NavigationStarting += (s, e) => {
            if (Inside(e.Uri)) return;
            e.Cancel = true;
            if (e.IsUserInitiated && !e.IsRedirected) OpenLink(e.Uri);
        };
        web.NewWindowRequested += (s, e) => {
            e.Handled = true;
            if (e.IsUserInitiated) OpenLink(e.Uri);
        };
        web.DocumentTitleChanged += (s, e) => {
            var title = web.DocumentTitle;
            if (Regex.IsMatch(title, @"\AGoodhell(?: \((?:[1-9][0-9]?|99\+)\))?\z"))
                Tray.Text = Text = title;
        };
        web.ProcessFailed += (s, e) => {
            if (!leaving && !stopping && e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                web.Reload();
        };
        // The existing settings action posts /api/quit. Only close the shell
        // once the real process/listener has gone, never on JS alone.
        web.WindowCloseRequested += (s, e) => CheckService();
        startup = Task.Run(() => service.Start());
        await startup;
        if (leaving || stopping) return;
        loaded = true;
        Navigate();
        monitor.Start();
    }
    internal bool Inside(string url)
    {
        Uri target;
        return Uri.TryCreate(url, UriKind.Absolute, out target) && target.Scheme == origin.Scheme &&
            target.Host == origin.Host && target.Port == origin.Port && target.UserInfo == "" &&
            target.AbsolutePath == "/";
    }
    private void OpenLink(string url)
    {
        Uri target;
        if (!Uri.TryCreate(url, UriKind.Absolute, out target) || target.UserInfo != "" || target.IsLoopback ||
            (target.Scheme != "https" && target.Scheme != "http")) return;
        try { Process.Start(new ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception) {
            MessageBox.Show(this, "无法使用默认浏览器打开此链接。", "Goodhell");
        }
    }
    private void Navigate()
    {
        web.Navigate(service.Address + (room == "" ? "" : "?room=" + room));
        room = "";
    }
    internal void Restore(string next)
    {
        if (leaving || stopping || prompting || IsDisposed) return;
        if (next != "" && DesktopChannel.IsRoom(next)) {
            room = next;
            if (loaded) Navigate();
        }
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        Browser.Focus();
    }
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (leaving || e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing) return;
        e.Cancel = true;
        if (stopping || prompting) return;
        prompting = true;
        DialogResult answer;
        try {
            using (var choice = new CloseChoice(Icon)) answer = choice.ShowDialog(this);
        } finally { prompting = false; }
        if (answer == DialogResult.Yes) {
            Browser.Hide();
            Hide();
        }
        else if (answer == DialogResult.No) BeginInvoke(new Action(Quit));
    }
    private void ConfirmExit()
    {
        if (prompting || stopping || leaving) return;
        prompting = true;
        try {
            if (MessageBox.Show("彻底退出将停止本机服务、聊天回复和正在进行的研究。已保存的记录会保留。", "彻底退出 Goodhell？",
                MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.OK) Quit();
        } finally { prompting = false; }
    }
    private void CheckService()
    {
        if (leaving || prompting || stopping || !loaded) return;
        if (service.Ended) Finish();
    }
    private async void Quit()
    {
        if (leaving || stopping) return;
        stopping = true;
        bool done = false;
        try {
            if (startup != null) await startup;
            done = await Task.Run(() => service.Stop());
        } catch (Exception) { done = !service.Listening() && service.Ended; }
        if (done) Finish();
        else {
            stopping = false;
            MessageBox.Show("还没有确认本机服务停止。已保留托盘入口，请重试「彻底退出」。", "Goodhell",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
    private void Finish()
    {
        if (leaving) return;
        leaving = true;
        monitor.Stop();
        Tray.Visible = false;
        Close();
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed) {
            monitor.Dispose();
            Tray.Dispose();
            menu.Dispose();
        }
        base.Dispose(disposing);
    }
}
