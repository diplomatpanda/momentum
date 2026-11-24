#!/usr/bin/python3
"""Fixed, isolated renameat2(RENAME_NOREPLACE) helper for the M20 CLI."""

import ctypes
import errno
import os
import platform
import stat
import sys

RENAME_NOREPLACE = 1


def private_owned_directory(entry):
    return (
        stat.S_ISDIR(entry.st_mode)
        and entry.st_uid == os.getuid()
        and (entry.st_mode & 0o077) == 0
    )


def main():
    file_mode = len(sys.argv) == 4 and sys.argv[1] == "--file"
    if (not file_mode and len(sys.argv) != 3) or platform.system() != "Linux":
        return 2
    if platform.libc_ver()[0].lower() != "glibc":
        return 3
    source, destination = sys.argv[2 if file_mode else 1:]
    parent = os.path.dirname(source)
    source_name = os.path.basename(source)
    destination_name = os.path.basename(destination)
    if (
        not os.path.isabs(source)
        or not os.path.isabs(destination)
        or parent != os.path.dirname(destination)
        or source_name in ("", ".", "..")
        or destination_name in ("", ".", "..")
    ):
        return 2
    try:
        renameat2 = ctypes.CDLL(None, use_errno=True).renameat2
    except (AttributeError, OSError):
        return 3
    renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    renameat2.restype = ctypes.c_int
    try:
        directory = os.open(parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            if not private_owned_directory(os.fstat(directory)):
                return 4
            entry = os.stat(source_name, dir_fd=directory, follow_symlinks=False)
            if file_mode:
                if (
                    not stat.S_ISREG(entry.st_mode)
                    or entry.st_uid != os.getuid()
                    or (entry.st_mode & 0o077) != 0
                    or entry.st_nlink != 1
                ):
                    return 4
            elif not private_owned_directory(entry):
                return 4
            result = renameat2(
                directory,
                os.fsencode(source_name),
                directory,
                os.fsencode(destination_name),
                RENAME_NOREPLACE,
            )
            if result == 0:
                if file_mode:
                    os.fsync(directory)
                return 0
            return 17 if ctypes.get_errno() == errno.EEXIST else 20
        finally:
            os.close(directory)
    except OSError:
        return 4


if __name__ == "__main__":
    sys.exit(main())
