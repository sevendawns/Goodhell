// Minimal Win32 launcher for a redirected native executable (no terminal or
// interpreter here). Each worktree has a temporary AppContainer profile.
// No new Windows account, firewall exception, network capability or elevation.
using System;
using System.Text;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ComponentModel;
using System.Collections.Generic;

static class ResearchBox {
    const string K = "kernel32";
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr capabilities,uint count,out IntPtr sid);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)]
    static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport(K, SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr attr, int count, int flags, ref IntPtr size);
    [DllImport(K, SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr attr, uint flags, IntPtr key, IntPtr value, IntPtr bytes, IntPtr prev, IntPtr length);
    [DllImport(K)] static extern void DeleteProcThreadAttributeList(IntPtr attr);
    [DllImport(K, SetLastError=true)] static extern IntPtr GetStdHandle(int n);
    [DllImport(K, SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport(K, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attr, IntPtr name);
    [DllImport(K, SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr data, int length);
    [DllImport(K, SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport(K, SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport(K, CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, string env, string dir, ref Start si, out Proc pi);
    [DllImport(K, SetLastError=true)] static extern uint ResumeThread(IntPtr t);
    [DllImport(K, SetLastError=true)] static extern bool TerminateProcess(IntPtr p, uint code);
    [DllImport(K, SetLastError=true)] static extern uint WaitForSingleObject(IntPtr p, uint ms);
    [DllImport(K, SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr p, out uint code);
    [DllImport(K)] static extern bool CloseHandle(IntPtr h);

    [StructLayout(LayoutKind.Sequential)]
    struct Start {
        public int size;
        public IntPtr reserved, desktop, title;
        public int x,y,w,h,cx,cy,fill,flags;
        public short show,reservedSize;
        public IntPtr reserved2, input, output, error, attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Proc { public IntPtr process, thread; public int pid, tid; }
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long time, jobTime;
        public uint flags;
        public UIntPtr min,max;
        public uint processes;
        public UIntPtr affinity;
        public uint priority, scheduling;
        public ulong opsR,opsW,opsO,read,written,other;
        public UIntPtr mem, total, peak, peakTotal;
    }
    static void Check(bool ok,string operation) {
        if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), operation);
    }
    static string Quote(string s) {
        var arg = new StringBuilder("\""); int n=0;
        foreach(char c in s) {
            if(c=='\\') { n++; continue; }
            arg.Append('\\', c=='"' ? n*2+1 : n).Append(c); n=0;
        }
        return arg.Append('\\', n*2).Append('"').ToString();
    }
    static void Grant(string path, SecurityIdentifier sid, bool writable) {
        if((File.GetAttributes(path) & FileAttributes.ReparsePoint)!=0) throw new IOException("reparse");
        var rights = writable ? FileSystemRights.Modify : FileSystemRights.ReadAndExecute;
        var acl = Directory.GetAccessControl(path, AccessControlSections.Access);
        foreach(FileSystemAccessRule ace in acl.GetAccessRules(true,false,typeof(SecurityIdentifier)))
            if(ace.IdentityReference.Equals(sid) && (ace.FileSystemRights & rights)==rights &&
                ace.AccessControlType==AccessControlType.Allow) return;
        acl.AddAccessRule(new FileSystemAccessRule(sid,rights,InheritanceFlags.ContainerInherit |
            InheritanceFlags.ObjectInherit, PropagationFlags.None,AccessControlType.Allow));
        Directory.SetAccessControl(path,acl);
    }
    static IntPtr Job() {
        IntPtr h = CreateJobObject(IntPtr.Zero,IntPtr.Zero);
        Check(h!=IntPtr.Zero,"job");
        var limits = new Limits {
            flags=0x2000 | 0x200 | 0x8, // kill on close, aggregate committed memory, active processes
            total=new UIntPtr(3072UL*1024*1024), processes=24
        };
        int size=Marshal.SizeOf(limits); IntPtr mem=Marshal.AllocHGlobal(size);
        try {
            Marshal.StructureToPtr(limits,mem,false);
            Check(SetInformationJobObject(h,9,mem,size),"limits");
            Marshal.WriteInt32(mem,0,5); Marshal.WriteInt32(mem,4,3200); // hard cap 32% of CPU
            Check(SetInformationJobObject(h,15,mem,8),"cpu");
        } finally { Marshal.FreeHGlobal(mem); }
        return h;
    }
    static string owned;
    static string EventName(string value) {
        if(value==null || value.Length!=32 || !System.Text.RegularExpressions.Regex.IsMatch(value,@"\A[0-9a-f]{32}\z"))
            throw new ArgumentException();
        return @"Local\Goodhell.Lab.Cancel."+value;
    }
    static EventWaitHandle cancel;
    static int Launch(string[] args) {
        // Only the parent service sets these values. Its own environment never crosses the boundary.
        using (var parent=Process.GetProcessById(int.Parse(args[0]))) {
            new Thread(delegate() { try { parent.WaitForExit(); } catch {} try {cancel.Set();} catch {} }) {IsBackground=true}.Start();
            string name="Goodhell.Lab."+args[1];
            IntPtr sid; int hr=CreateAppContainerProfile(name,"Goodhell research","Scoped research process",IntPtr.Zero,0,out sid);
            if(hr==unchecked((int)0x800700B7)) hr=DeriveAppContainerSidFromAppContainerName(name,out sid);
            if(hr!=0) Marshal.ThrowExceptionForHR(hr);
            owned=name;
            var owner=new SecurityIdentifier(sid);
            string cwd=Path.GetFullPath(args[2]), kit=Path.GetFullPath(args[3]);
            string shared=Environment.GetEnvironmentVariable("GH_READ_SHARED");
            // Mutating a DACL is read/modify/write. Serialize this short
            // administrative operation only, never research execution.
            using(var gate=new Mutex(false,@"Local\Goodhell.Lab.Grant")) {
                try {if(!gate.WaitOne(30000)) throw new TimeoutException();}
                catch(AbandonedMutexException) {}
                try {
                    if(cancel.WaitOne(0))return 125;
                    Grant(cwd,owner,true);
                    Grant(kit,owner,false);
                    if(!String.IsNullOrEmpty(shared)) Grant(Path.GetFullPath(shared),owner,false);
                } finally {gate.ReleaseMutex();}
            }
            string sys=Environment.SystemDirectory, win=Directory.GetParent(sys).FullName;
            string home=Path.Combine(cwd,".home"), temp=Path.Combine(home,"Temp");
            var env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase) {
                {"WINDIR",win},{"SYSTEMROOT",win},{"SYSTEMDRIVE",Path.GetPathRoot(win).TrimEnd('\\')},
                {"COMSPEC",Path.Combine(sys,"cmd.exe")},{"PATHEXT",".COM;.EXE;.BAT;.CMD"},
                {"HOME",home},{"USERPROFILE",home},{"APPDATA",home},{"LOCALAPPDATA",home},
                {"TMP",temp},{"TEMP",temp},{"CODEX_HOME",Path.Combine(home,"codex")},
                {"PATH",String.Join(";",new[]{kit,kit+@"\python",kit+@"\python\Scripts",kit+@"\node",sys,win,
                    sys+@"\WindowsPowerShell\v1.0",Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)+@"\Git\cmd"})},
                {"OPENBLAS_NUM_THREADS","2"},{"OMP_NUM_THREADS","2"},{"MKL_NUM_THREADS","2"},
                {"CUDA_VISIBLE_DEVICES","-1"},{"MPLBACKEND","Agg"},{"MPLCONFIGDIR",home+@"\mpl"},
                {"PIP_NO_INDEX","1"},{"PIP_FIND_LINKS",kit+@"\wheels"},{"PIP_DISABLE_PIP_VERSION_CHECK","1"},
                {"UV_NO_INDEX","1"},{"UV_FIND_LINKS",kit+@"\wheels"},{"UV_PYTHON_DOWNLOADS","never"},
                {"npm_config_offline","true"},{"GIT_CONFIG_NOSYSTEM","1"},{"GIT_TERMINAL_PROMPT","0"},
                {"NODE_OPTIONS","--preserve-symlinks --preserve-symlinks-main"},
                {"PYTHONUTF8","1"},{"PYTHONNOUSERSITE","1"},{"PYTHONDONTWRITEBYTECODE","1"},
                {"LANG","en_US.UTF-8"},{"NUMBER_OF_PROCESSORS","2"},{"PROCESSOR_ARCHITECTURE","AMD64"}
            };
            if(!String.IsNullOrEmpty(shared)) env.Add("GOODHELL_SHARED",shared);
            env.Add("GOODHELL_WORK",cwd);
            env.Add("GOODHELL_KIT",kit);
            var block=new StringBuilder();
            foreach(var pair in env) block.Append(pair.Key+"="+pair.Value).Append('\0');
            block.Append('\0');
            IntPtr job=Job(), bytes=IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref bytes);
            IntPtr list=Marshal.AllocHGlobal(bytes);
            Check(InitializeProcThreadAttributeList(list,2,0,ref bytes),"attributes");
            IntPtr caps=Marshal.AllocHGlobal(24), handles=Marshal.AllocHGlobal(24);
            Marshal.WriteIntPtr(caps,0,sid); Marshal.WriteIntPtr(caps,8,IntPtr.Zero); Marshal.WriteInt64(caps,16,0);
            Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20009),caps,new IntPtr(24),IntPtr.Zero,IntPtr.Zero),"container");
            var si=new Start {size=Marshal.SizeOf(typeof(Start)), flags=0x101,attributes=list,
                input=GetStdHandle(-10),output=GetStdHandle(-11),error=GetStdHandle(-12)};
            int offset=0;
            foreach(IntPtr h in new[]{si.input,si.output,si.error}) {
                Check(SetHandleInformation(h,1,1),"stdio");
                Marshal.WriteIntPtr(handles,offset,h); offset+=8;
            }
            Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20002),handles,new IntPtr(24),IntPtr.Zero,IntPtr.Zero),"handles");
            Proc p; var cli=new StringBuilder();
            for(int i=4;i<args.Length;i++) {
                if(i>4) cli.Append(' ');
                cli.Append(i>4 && (args[i]=="/d" || args[i]=="/c" || args[i]=="/s") ? args[i] : Quote(args[i]));
            }
            Check(CreateProcess(args[4],cli,IntPtr.Zero,IntPtr.Zero,true,0x08080404,block.ToString(),cwd,ref si,out p),"container process");
            DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); Marshal.FreeHGlobal(caps);
            Marshal.FreeHGlobal(handles); FreeSid(sid);
            try {
                Check(AssignProcessToJobObject(job,p.process),"assign");
                if(!cancel.WaitOne(0))Check(ResumeThread(p.thread)!=UInt32.MaxValue,"resume");
                while(true) {
                    if(cancel.WaitOne(0)) {
                        Check(TerminateJobObject(job,125),"stop");
                        Check(WaitForSingleObject(p.process,5000)==0,"stop wait");
                        return 125;
                    }
                    uint status=WaitForSingleObject(p.process,75);
                    if(status==0) break;
                    Check(status==258,"wait");
                }
                uint code; Check(GetExitCodeProcess(p.process,out code),"exit"); return (int)code;
            } catch { TerminateProcess(p.process,125); throw; }
            finally { CloseHandle(job); CloseHandle(p.thread); CloseHandle(p.process); }
        }
    }
    static void Cleanup() {
        string name=Interlocked.Exchange(ref owned,null);
        if(name!=null) DeleteAppContainerProfile(name);
    }
    public static int Main(string[] args) {
        try {
            if(args.Length==2 && args[0]=="--cancel") {
                using(var ev=EventWaitHandle.OpenExisting(EventName(args[1])))ev.Set();
                return 0;
            }
            using(cancel=new EventWaitHandle(false,EventResetMode.ManualReset,EventName(Environment.GetEnvironmentVariable("GH_CANCEL")))) {
                try {return Launch(args);} finally { Cleanup(); }
            }
        }
        catch(Win32Exception e){ Console.Error.WriteLine("ResearchBox "+e.Message+" "+e.NativeErrorCode); return 125; }
        catch(Exception e){ Console.Error.WriteLine("ResearchBox "+e.GetType().Name); return 125; }
    }
}
