using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
using TinadecCore.Abstractions.Ports;

namespace TinadecCore.Models.Harness;

/// <summary>
/// Cross-platform <see cref="IHarnessTerminalHost"/> selecting Windows ConPTY or POSIX PTY natively.
/// Refuses unsupported platforms explicitly rather than faking a terminal with pipes.
/// </summary>
internal sealed class PlatformHarnessTerminalHost : IHarnessTerminalHost
{
    private readonly ConPtyTerminalHost _windows = new();
    private readonly PosixPtyTerminalHost _posix = new();

    public bool IsSupported => _windows.IsSupported || _posix.IsSupported;

    public IHarnessTerminalSession Start(HarnessTerminalRequest request)
    {
        if (_windows.IsSupported)
            return _windows.Start(request);

        if (_posix.IsSupported)
            return _posix.Start(request);

        throw new PlatformNotSupportedException(
            "No terminal host for this platform yet. Refusing to fall back to pipes, because a pipe is not a terminal.");
    }
}

/// <summary>
/// Native POSIX (Linux / macOS) PTY terminal host backed by <c>posix_openpt</c> + <c>grantpt</c> +
/// <c>unlockpt</c> + <c>ptsname</c> + <c>ioctl(TIOCSWINSZ)</c> + <c>posix_spawn</c> with slave PTY
/// stdio redirection. Zero third-party dependencies and NativeAOT-compatible.
/// </summary>
internal sealed class PosixPtyTerminalHost : IHarnessTerminalHost
{
    public bool IsSupported => OperatingSystem.IsLinux() || OperatingSystem.IsMacOS();

    public IHarnessTerminalSession Start(HarnessTerminalRequest request)
    {
        if (!IsSupported)
        {
            throw new PlatformNotSupportedException(
                "PosixPtyTerminalHost only supports Linux and macOS. Refusing to fall back to pipes, because a pipe is not a terminal.");
        }

        return PosixPtyTerminalSession.Start(request);
    }
}

internal sealed class PosixPtyTerminalSession : IHarnessTerminalSession
{
    private const int O_RDWR = 2;
    private const int WNOHANG = 1;
    private const int SIGKILL = 9;
    private const int SIGTERM = 15;

    private static int O_NOCTTY => OperatingSystem.IsMacOS() ? 0x20000 : 0x100;
    private static ulong TIOCSWINSZ => OperatingSystem.IsMacOS() ? 0x80087467UL : 0x5414UL;

    private readonly SafeFileHandle _masterHandle;
    private readonly FileStream _output;
    private readonly FileStream _input;
    private readonly int _processId;
    private readonly object _waitLock = new();
    private bool _exited;
    private int _exitCode;
    private int _disposed;

    private PosixPtyTerminalSession(SafeFileHandle masterHandle, FileStream output, FileStream input, int processId)
    {
        _masterHandle = masterHandle;
        _output = output;
        _input = input;
        _processId = processId;
    }

    public Stream Output => _output;
    public Stream Input => _input;
    public int ProcessId => _processId;

    public bool HasExited
    {
        get
        {
            lock (_waitLock)
            {
                if (_exited) return true;
                return PollExitLocked();
            }
        }
    }

    public int ExitCode
    {
        get
        {
            lock (_waitLock)
            {
                if (!_exited && !PollExitLocked())
                    throw new InvalidOperationException("Terminal child process has not exited yet.");
                return _exitCode;
            }
        }
    }

    public void Resize(int columns, int rows)
    {
        if (columns is < 1 or > short.MaxValue || rows is < 1 or > short.MaxValue)
            throw new ArgumentOutOfRangeException(nameof(columns), $"a {columns}x{rows} terminal does not fit the coordinate type");

        var ws = new WinSize
        {
            ws_row = (ushort)rows,
            ws_col = (ushort)columns,
            ws_xpixel = 0,
            ws_ypixel = 0
        };

        var fd = (int)_masterHandle.DangerousGetHandle();
        var rc = OperatingSystem.IsMacOS()
            ? ioctl_macos(fd, TIOCSWINSZ, ref ws)
            : ioctl_linux(fd, TIOCSWINSZ, ref ws);

        if (rc != 0)
            throw new Win32Exception(Marshal.GetLastPInvokeError(), $"ioctl(TIOCSWINSZ, {columns}x{rows}) failed");
    }

    public bool WaitForExit(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + (timeout < TimeSpan.Zero ? TimeSpan.Zero : timeout);
        while (true)
        {
            lock (_waitLock)
            {
                if (_exited || PollExitLocked())
                    return true;
            }

            var remaining = deadline - DateTime.UtcNow;
            if (remaining <= TimeSpan.Zero)
                return false;

            Thread.Sleep(remaining < TimeSpan.FromMilliseconds(20) ? remaining : TimeSpan.FromMilliseconds(20));
        }
    }

    public void Kill()
    {
        lock (_waitLock)
        {
            if (_exited) return;
            _ = kill_posix(_processId, SIGTERM);
            _ = kill_posix(_processId, SIGKILL);
        }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
            return;

        try
        {
            if (!HasExited)
                Kill();
        }
        catch
        {
            // Best effort termination during dispose.
        }

        try { _input.Dispose(); } catch { }
        try { _output.Dispose(); } catch { }
        try { _masterHandle.Dispose(); } catch { }
    }

    private bool PollExitLocked()
    {
        var rc = waitpid_posix(_processId, out var status, WNOHANG);
        if (rc == _processId)
        {
            _exited = true;
            // POSIX wait status decoding: WIFEXITED(s) => (s & 0x7f) == 0, WEXITSTATUS => (s >> 8) & 0xff
            // WIFSIGNALED(s) => ((s & 0x7f) + 1) >> 1 > 0, signal => s & 0x7f
            var sig = status & 0x7f;
            _exitCode = sig == 0 ? (status >> 8) & 0xff : 128 + sig;
            return true;
        }
        if (rc < 0)
        {
            _exited = true;
            _exitCode = -1;
            return true;
        }
        return false;
    }

    public static PosixPtyTerminalSession Start(HarnessTerminalRequest request)
    {
        if (request.Columns < 2 || request.Rows < 2)
            throw new ArgumentOutOfRangeException(nameof(request), "a terminal smaller than 2x2 cannot hold a prompt");

        var masterFd = posix_openpt(O_RDWR | O_NOCTTY);
        if (masterFd < 0)
            throw new Win32Exception(Marshal.GetLastPInvokeError(), "posix_openpt failed");

        var slaveFd = -1;
        try
        {
            if (grantpt(masterFd) != 0)
                throw new Win32Exception(Marshal.GetLastPInvokeError(), "grantpt failed");
            if (unlockpt(masterFd) != 0)
                throw new Win32Exception(Marshal.GetLastPInvokeError(), "unlockpt failed");

            var slavePtr = ptsname(masterFd);
            if (slavePtr == IntPtr.Zero)
                throw new Win32Exception(Marshal.GetLastPInvokeError(), "ptsname failed");

            var slavePath = Marshal.PtrToStringUTF8(slavePtr)
                ?? throw new InvalidOperationException("ptsname returned empty path");

            slaveFd = open_posix(slavePath, O_RDWR | O_NOCTTY, 0);
            if (slaveFd < 0)
                throw new Win32Exception(Marshal.GetLastPInvokeError(), $"open('{slavePath}') failed");

            var ws = new WinSize
            {
                ws_row = (ushort)Math.Clamp(request.Rows, 2, short.MaxValue),
                ws_col = (ushort)Math.Clamp(request.Columns, 2, short.MaxValue),
                ws_xpixel = 0,
                ws_ypixel = 0
            };
            _ = OperatingSystem.IsMacOS()
                ? ioctl_macos(masterFd, TIOCSWINSZ, ref ws)
                : ioctl_linux(masterFd, TIOCSWINSZ, ref ws);

            var pid = SpawnWithSlavePty(masterFd, slaveFd, request);

            // Close slave fd in parent so EOF propagates cleanly when child exits.
            _ = close_posix(slaveFd);
            slaveFd = -1;

            var masterHandle = new SafeFileHandle((IntPtr)masterFd, ownsHandle: true);
            masterFd = -1;

            // Dup master fd so Output and Input streams can be disposed independently without double-closing.
            var writeFd = dup_posix((int)masterHandle.DangerousGetHandle());
            if (writeFd < 0)
            {
                masterHandle.Dispose();
                throw new Win32Exception(Marshal.GetLastPInvokeError(), "dup(masterFd) failed");
            }

            var writeHandle = new SafeFileHandle((IntPtr)writeFd, ownsHandle: true);
            var outputStream = new FileStream(masterHandle, FileAccess.Read, bufferSize: 4096, isAsync: false);
            var inputStream = new FileStream(writeHandle, FileAccess.Write, bufferSize: 4096, isAsync: false);

            return new PosixPtyTerminalSession(masterHandle, outputStream, inputStream, pid);
        }
        catch
        {
            if (slaveFd >= 0) _ = close_posix(slaveFd);
            if (masterFd >= 0) _ = close_posix(masterFd);
            throw;
        }
    }

    private static int SpawnWithSlavePty(int masterFd, int slaveFd, HarnessTerminalRequest request)
    {
        // Use a tiny /bin/sh positional-arg trampoline so working directory change is atomic & portable
        // across Linux (glibc/musl) and macOS with zero shell-injection surface.
        var argv = new List<string>
        {
            "/bin/sh",
            "-c",
            "cd -- \"$1\" && shift && exec \"$@\"",
            "--",
            string.IsNullOrWhiteSpace(request.WorkingDirectory) ? Environment.CurrentDirectory : request.WorkingDirectory,
            request.Executable
        };
        foreach (var arg in request.ArgumentList)
            argv.Add(arg);

        var envEntries = BuildEnvironmentArray(request.Environment);

        // Allocate opaque posix_spawn_file_actions_t (128 bytes comfortably covers both glibc & Darwin structs).
        var fileActions = Marshal.AllocHGlobal(128);
        var argvPtrs = AllocUtf8StringArray(argv, out var argvAllocs);
        var envPtrs = AllocUtf8StringArray(envEntries, out var envAllocs);
        try
        {
            if (posix_spawn_file_actions_init(fileActions) != 0)
                throw new Win32Exception(Marshal.GetLastPInvokeError(), "posix_spawn_file_actions_init failed");

            try
            {
                _ = posix_spawn_file_actions_adddup2(fileActions, slaveFd, 0);
                _ = posix_spawn_file_actions_adddup2(fileActions, slaveFd, 1);
                _ = posix_spawn_file_actions_adddup2(fileActions, slaveFd, 2);
                _ = posix_spawn_file_actions_addclose(fileActions, masterFd);
                _ = posix_spawn_file_actions_addclose(fileActions, slaveFd);

                var rc = posix_spawn(out var pid, "/bin/sh", fileActions, IntPtr.Zero, argvPtrs, envPtrs);
                if (rc != 0)
                    throw new Win32Exception(rc, $"posix_spawn('{request.Executable}') failed");

                return pid;
            }
            finally
            {
                _ = posix_spawn_file_actions_destroy(fileActions);
            }
        }
        finally
        {
            FreeUtf8StringArray(argvPtrs, argvAllocs);
            FreeUtf8StringArray(envPtrs, envAllocs);
            Marshal.FreeHGlobal(fileActions);
        }
    }

    private static List<string> BuildEnvironmentArray(IReadOnlyDictionary<string, string?>? overrides)
    {
        var merged = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string k && entry.Value is string v)
                merged[k] = v;
        }

        merged["TERM"] = merged.TryGetValue("TERM", out var existingTerm) && !string.IsNullOrWhiteSpace(existingTerm)
            ? existingTerm
            : "xterm-256color";

        if (overrides is not null)
        {
            foreach (var (k, v) in overrides)
            {
                if (v is null)
                    merged.Remove(k);
                else
                    merged[k] = v;
            }
        }

        var list = new List<string>(merged.Count);
        foreach (var (k, v) in merged)
            list.Add($"{k}={v}");
        return list;
    }

    private static IntPtr AllocUtf8StringArray(IReadOnlyList<string> items, out List<IntPtr> allocatedStrings)
    {
        allocatedStrings = new List<IntPtr>(items.Count);
        var arrayPtr = Marshal.AllocHGlobal((items.Count + 1) * IntPtr.Size);
        for (var i = 0; i < items.Count; i++)
        {
            var bytes = Encoding.UTF8.GetBytes(items[i]);
            var strPtr = Marshal.AllocHGlobal(bytes.Length + 1);
            Marshal.Copy(bytes, 0, strPtr, bytes.Length);
            Marshal.WriteByte(strPtr, bytes.Length, 0);
            allocatedStrings.Add(strPtr);
            Marshal.WriteIntPtr(arrayPtr, i * IntPtr.Size, strPtr);
        }
        Marshal.WriteIntPtr(arrayPtr, items.Count * IntPtr.Size, IntPtr.Zero);
        return arrayPtr;
    }

    private static void FreeUtf8StringArray(IntPtr arrayPtr, List<IntPtr> allocatedStrings)
    {
        foreach (var p in allocatedStrings)
            Marshal.FreeHGlobal(p);
        Marshal.FreeHGlobal(arrayPtr);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WinSize
    {
        public ushort ws_row;
        public ushort ws_col;
        public ushort ws_xpixel;
        public ushort ws_ypixel;
    }

    [DllImport("libc", SetLastError = true)]
    private static extern int posix_openpt(int flags);

    [DllImport("libc", SetLastError = true)]
    private static extern int grantpt(int fd);

    [DllImport("libc", SetLastError = true)]
    private static extern int unlockpt(int fd);

    [DllImport("libc", SetLastError = true)]
    private static extern IntPtr ptsname(int fd);

    [DllImport("libc", EntryPoint = "open", SetLastError = true)]
    private static extern int open_posix([MarshalAs(UnmanagedType.LPUTF8Str)] string pathname, int flags, int mode);

    [DllImport("libc", EntryPoint = "close", SetLastError = true)]
    private static extern int close_posix(int fd);

    [DllImport("libc", EntryPoint = "dup", SetLastError = true)]
    private static extern int dup_posix(int fd);

    [DllImport("libc", EntryPoint = "ioctl", SetLastError = true)]
    private static extern int ioctl_linux(int fd, ulong request, ref WinSize ws);

    [DllImport("libc", EntryPoint = "ioctl", SetLastError = true)]
    private static extern int ioctl_macos(int fd, ulong request, ref WinSize ws);

    [DllImport("libc", EntryPoint = "waitpid", SetLastError = true)]
    private static extern int waitpid_posix(int pid, out int status, int options);

    [DllImport("libc", EntryPoint = "kill", SetLastError = true)]
    private static extern int kill_posix(int pid, int sig);

    [DllImport("libc", SetLastError = true)]
    private static extern int posix_spawn_file_actions_init(IntPtr fileActions);

    [DllImport("libc", SetLastError = true)]
    private static extern int posix_spawn_file_actions_destroy(IntPtr fileActions);

    [DllImport("libc", SetLastError = true)]
    private static extern int posix_spawn_file_actions_adddup2(IntPtr fileActions, int fd, int newFd);

    [DllImport("libc", SetLastError = true)]
    private static extern int posix_spawn_file_actions_addclose(IntPtr fileActions, int fd);

    [DllImport("libc", SetLastError = true)]
    private static extern int posix_spawn(
        out int pid,
        [MarshalAs(UnmanagedType.LPUTF8Str)] string path,
        IntPtr fileActions,
        IntPtr attrp,
        IntPtr argv,
        IntPtr envp);
}
