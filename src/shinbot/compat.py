"""The operating-system differences the services need, kept in one place."""

import asyncio
import mimetypes
import os
import signal
import subprocess
import sys
import threading
from contextlib import suppress

WINDOWS = sys.platform == "win32"
PROCESS_LIMIT = 256
MEMORY_LIMIT = 2 * 1024**3
# A hook's own time limit starts once its Python worker runs; Windows takes seconds to start one.
WORKER_START_SECONDS = 5 if WINDOWS else 0

if WINDOWS:
    import ctypes
    import msvcrt
    import time
    from ctypes import wintypes

    LOCK_OFFSET = 0x7FFF0000  # Far past any content: Windows byte-range locks also block readers.
    CREATE_SUSPENDED = 0x4
    SPAWN = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW}
    # contain() resumes the child once its limits apply, so it cannot start a grandchild outside them.
    SPAWN_CONTAINED = {"creationflags": SPAWN["creationflags"] | CREATE_SUSPENDED}

    def lock(file, *, blocking=True):
        fd = file if isinstance(file, int) else file.fileno()
        while True:
            os.lseek(fd, LOCK_OFFSET, os.SEEK_SET)
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                return
            except OSError:
                if not blocking:
                    raise BlockingIOError("The file is locked by another process.") from None
                time.sleep(0.05)

    def unlock(file):
        fd = file if isinstance(file, int) else file.fileno()
        os.lseek(fd, LOCK_OFFSET, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)

    class _Basic(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class _Limits(ctypes.Structure):
        _fields_ = [
            ("Basic", _Basic),
            ("Io", ctypes.c_uint64 * 6),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _ntdll = ctypes.WinDLL("ntdll")
    _kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    _kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    _kernel32.SetInformationJobObject.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.DWORD,
    ]
    _kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    _kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _ntdll.NtResumeProcess.argtypes = [wintypes.HANDLE]
    _ntdll.NtResumeProcess.restype = ctypes.c_long

    def contain(pid, processes=PROCESS_LIMIT, memory=MEMORY_LIMIT):
        """Limit a child started with SPAWN_CONTAINED, then let it run. Ending the job ends its descendants.

        This matches Compose's pids_limit and mem_limit. It is not a sandbox: files stay reachable.
        """
        handle = _kernel32.OpenProcess(0x0901, False, pid)  # SUSPEND_RESUME | SET_QUOTA | TERMINATE
        if not handle:
            raise OSError(ctypes.get_last_error(), "Could not open the child process.")
        job = _kernel32.CreateJobObjectW(None, None)
        try:
            limits = _Limits()
            limits.Basic.LimitFlags = 0x2000 | 0x8 | 0x200  # KILL_ON_JOB_CLOSE, ACTIVE_PROCESS, JOB_MEMORY
            limits.Basic.ActiveProcessLimit = processes
            limits.JobMemoryLimit = memory
            if (
                not job
                or not _kernel32.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits))
                or not _kernel32.AssignProcessToJobObject(job, handle)
                or _ntdll.NtResumeProcess(handle) < 0
            ):
                error = ctypes.get_last_error()
                _kernel32.TerminateProcess(handle, 1)
                raise OSError(error, "Could not contain the child process.")
        except BaseException:
            if job:
                _kernel32.CloseHandle(job)
            raise
        finally:
            _kernel32.CloseHandle(handle)
        return job

    def release(job):
        """End anything a finished child left behind."""
        if job:
            _kernel32.TerminateJobObject(job, 1)
            _kernel32.CloseHandle(job)

    def kill_group(process, job=None):
        if job:
            release(job)
        else:
            subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                capture_output=True,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
else:
    import fcntl

    SPAWN = SPAWN_CONTAINED = {"start_new_session": True}

    def lock(file, *, blocking=True):
        fcntl.flock(file, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))

    def unlock(file):
        fcntl.flock(file, fcntl.LOCK_UN)

    def contain(pid, **_):
        return None

    def release(job):
        pass

    def kill_group(process, job=None):
        os.killpg(process.pid, signal.SIGKILL)


stopping = threading.Event()


def stop_with_parent():
    """End this service when the app that started it closes our input. A crash closes it too."""
    if os.getenv("SHINBOT_STOP_ON_STDIN_CLOSE") != "1":
        return
    # Watch a copy and give everyone else an empty input. On Windows a waiting read locks the pipe,
    # and any library loaded later that looks at its input would hang.
    pipe, empty = os.dup(0), os.open(os.devnull, os.O_RDONLY)
    os.dup2(empty, 0)
    os.close(empty)

    def wait():
        with suppress(OSError):
            while os.read(pipe, 4096):
                pass
        stopping.set()
        signal.raise_signal(signal.SIGINT)  # Uvicorn then shuts down as it does for Ctrl+C.

    threading.Thread(target=wait, name="parent", daemon=True).start()


def sync_directory(path):
    if WINDOWS:
        return  # NTFS journals the rename, and Windows cannot flush a directory handle.
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def is_root():
    return not WINDOWS and os.getuid() == 0


def system_environment():
    """What Windows needs to load Winsock, find a temporary folder and resolve a program's extension."""
    if not WINDOWS:
        return {}
    names = (
        "SYSTEMROOT",
        "SYSTEMDRIVE",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
    )
    return {name: os.environ[name] for name in names if name in os.environ}


async def terminate(process, job=None):
    """End a child and all of its descendants."""
    if WINDOWS:
        kill_group(process, job)
        await process.wait()
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        await asyncio.wait_for(process.wait(), 2)
    except asyncio.TimeoutError:
        os.killpg(process.pid, signal.SIGKILL)
        await process.wait()
    except ProcessLookupError:
        pass


def use_standard_file_types():
    """Label files the same way everywhere. Windows programs can register .js as plain text or .csv as Excel."""
    for extension, kind in mimetypes.MimeTypes().types_map[True].items():
        mimetypes.add_type(kind, extension)
