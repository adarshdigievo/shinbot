# Runs a command on a Windows desktop that is never shown, and returns its exit code. The windows it
# opens are real, but nobody sees them and they cannot take the keyboard. Everything ends with this script.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class HiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Startup {
    public int Size; public string Reserved, Desktop, Title;
    public int X, Y, Width, Height, Columns, Rows, Fill, Flags; public short Show, Reserved2;
    public IntPtr Reserved3, Input, Output, Error;
  }
  [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr Process, Thread; public int ProcessId, ThreadId; }
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public long ProcessTime, JobTime; public uint Flags; public UIntPtr MinimumSet, MaximumSet; public uint Active;
    public UIntPtr Affinity; public uint Priority, Scheduling;
    public ulong Reads, Writes, Others, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
  }

  [DllImport("user32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string program, string command, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr environment, string folder, ref Startup startup, out Started started);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32")] static extern bool SetHandleInformation(IntPtr handle, int mask, int flags);
  [DllImport("kernel32")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr process, out int code);

  static void Check(bool worked) { if (!worked) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static IntPtr Standard(int which) { IntPtr handle = GetStdHandle(which); SetHandleInformation(handle, 1, 1); return handle; }

  public static int Run(string command) {
    string name = "ShinBotTest" + System.Diagnostics.Process.GetCurrentProcess().Id;
    Check(CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero) != IntPtr.Zero);
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    Limits limits = new Limits { Flags = 0x2000 }; // End every process in the job when this one ends.
    Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)));
    Startup startup = new Startup { Desktop = name, Flags = 0x100, Input = Standard(-10), Output = Standard(-11), Error = Standard(-12) };
    startup.Size = Marshal.SizeOf(startup);
    Started started;
    Check(CreateProcessW(null, command, IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, null, ref startup, out started)); // Suspended, without a console window.
    // Never let it run on when it could outlive this script unseen.
    if (!AssignProcessToJobObject(job, started.Process)) { int error = Marshal.GetLastWin32Error(); TerminateProcess(started.Process, 1); throw new Win32Exception(error); }
    ResumeThread(started.Thread);
    WaitForSingleObject(started.Process, 0xFFFFFFFF);
    int code;
    GetExitCodeProcess(started.Process, out code);
    return code;
  }
}
'@
exit [HiddenDesktop]::Run($env:SHINBOT_HIDDEN_COMMAND)
