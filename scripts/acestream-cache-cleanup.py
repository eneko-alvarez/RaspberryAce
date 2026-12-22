#!/usr/bin/env python3
"""Daily cron entry: clean at most once per 14 days; retry busy days."""
import fcntl
import json
from pathlib import Path
import subprocess
import sys
import time

STATE = Path('/var/lib/acestream-cache-cleanup')
WORKER = Path('/usr/local/libexec/acestream-cache-worker.py')
INTERVAL = 14 * 86400


def main():
    if sys.argv[1:] not in ([], ['--dry-run']):
        raise SystemExit('Usage: acestream-cache-cleanup.py [--dry-run]')
    dry = sys.argv[1:] == ['--dry-run']
    with (STATE / 'lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        stamp = STATE / 'last-success'
        if not dry and stamp.exists() and time.time() - float(stamp.read_text()) < INTERVAL:
            return
        inspection = subprocess.run(
            ['docker', 'inspect', '--format', '{{.State.Running}} {{.State.Pid}} {{.Config.Image}}', 'aceserve-engine'],
            capture_output=True, text=True, timeout=30, check=True,
        ).stdout.strip().split()
        if len(inspection) != 3 or inspection[0] != 'true' or inspection[2] != 'wafy80/acestream:latest':
            raise RuntimeError('Expected running AceStream container not found; skipping')
        command = ['/usr/bin/python3', str(WORKER), '--container-pid', str(int(inspection[1]))]
        if not dry:
            command.append('--apply')
        result = subprocess.run(command, capture_output=True, text=True, timeout=180)
        if result.returncode:
            raise RuntimeError('Cache inspection/cleanup failed: ' + result.stderr[-2000:])
        report = json.loads(result.stdout)
        print(json.dumps(report), flush=True)
        if not dry and report['status'] == 'ok':
            temporary = STATE / 'last-success.tmp'
            temporary.write_text(str(time.time()) + '\n')
            temporary.replace(stamp)


if __name__ == '__main__':
    main()
