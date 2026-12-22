#!/usr/bin/env python3
"""Remove only old, closed live-video cache files; never follow symlinks."""
import json
import argparse
import os
from pathlib import Path
import re
import stat
import time

CACHE = Path('/srv/ace/.ACEStream/.acestream_cache')
VIDEO = re.compile(r'live\.[0-9a-f]{40}\.[0-9]+\Z')
MIN_AGE = 48 * 3600


def cache_is_open(root):
    prefixes = (str(root) + '/', str(CACHE) + '/')
    for process in Path('/proc').iterdir():
        if not process.name.isdigit():
            continue
        try:
            for fd in (process / 'fd').iterdir():
                try:
                    if os.readlink(fd).startswith(prefixes):
                        return True
                except FileNotFoundError:
                    pass  # A descriptor or process closed during the scan.
        except (FileNotFoundError, ProcessLookupError):
            pass
        # Permission and other inspection errors propagate: fail closed.
    return False


def clean(root, apply=False):
    if root.is_symlink():
        raise RuntimeError('Refusing symlink cache directory')
    if not root.exists():
        return dict(status='missing', files=0, bytes=0)
    descriptor = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    count = size = 0
    cutoff = time.time() - MIN_AGE
    try:
        if cache_is_open(root):
            return dict(status='busy', files=0, bytes=0)
        for name in sorted(os.listdir(descriptor)):
            if not VIDEO.fullmatch(name):
                continue
            try:
                before = os.stat(name, dir_fd=descriptor, follow_symlinks=False)
                if not stat.S_ISREG(before.st_mode) or max(before.st_mtime, before.st_ctime) >= cutoff:
                    continue
                if cache_is_open(root):
                    return dict(status='busy', files=count, bytes=size)
                after = os.stat(name, dir_fd=descriptor, follow_symlinks=False)
                if (before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
                    after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns
                ):
                    continue
                if apply:
                    os.unlink(name, dir_fd=descriptor)
                count += 1
                size += before.st_blocks * 512
            except FileNotFoundError:
                continue
        return dict(status='ok', files=count, bytes=size, applied=apply)
    finally:
        os.close(descriptor)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--container-pid', required=True, type=int)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if args.container_pid <= 1:
        raise SystemExit('Invalid container PID')
    root = Path('/proc') / str(args.container_pid) / 'root' / str(CACHE).lstrip('/')
    print(json.dumps(clean(root, apply=args.apply)))
