"""python3 scripts/renew_lg_devmode_test.py: the script against a fake LG and a fake phone."""
import http.server
import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name('renew-lg-devmode.py')
HOUR, DAY = 3600, 86400


class Test(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.folder = Path(self.temporary.name)
        (self.folder / 'devmode-token').write_text('t0ken\n')
        phone = self.folder / 'notify'
        phone.write_text('#!/bin/sh\necho "$2|$3" >> "$(dirname "$0")/sent"\n')
        phone.chmod(0o755)
        test = self
        self.left, self.broken, self.resets = 990 * HOUR, False, 0

        class Lg(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if test.broken:
                    body = {'result': 'fail', 'errorMsg': 'bad t0ken'}
                else:
                    if 'Reset' in self.path:
                        test.left = 1000 * HOUR - 60
                        test.resets += 1
                    body = {'result': 'success', 'errorCode': '200', 'errorMsg': 'GNL' if 'Reset' in self.path
                            else f'{test.left // HOUR}:{test.left % HOUR // 60:02}:00'}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(body).encode())

            def log_message(self, *_):
                pass

        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Lg)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def run_script(self, *options):
        return subprocess.run([SCRIPT, *options], capture_output=True, text=True, env={
            **os.environ, 'LG_DEVMODE_DIR': str(self.folder), 'NOTIFY_COMMAND': str(self.folder / 'notify'),
            'LG_DEVMODE_URL': f'http://127.0.0.1:{self.server.server_port}', 'LG_DEVMODE_PAUSE': '0'})

    def sent(self):
        path = self.folder / 'sent'
        return path.read_text().splitlines() if path.exists() else []

    def change(self, **values):
        path = self.folder / 'devmode.json'
        path.write_text(json.dumps({**json.loads(path.read_text()), **values}))

    def test_renews_weekly_and_stays_quiet(self):
        self.assertEqual(self.run_script().returncode, 0)
        self.run_script()
        self.assertEqual(self.resets, 1)
        self.change(renewedAt=time.time() - 7 * DAY)
        self.run_script()
        self.assertEqual((self.resets, self.sent()), (2, []))

    def test_failure_is_told_once_without_the_token_and_so_is_the_recovery(self):
        self.run_script()
        self.change(renewedAt=0)
        self.broken = True
        self.assertEqual(self.run_script().returncode, 1)
        self.run_script()
        self.assertEqual(len(self.sent()), 1)
        self.assertNotIn('t0ken', self.sent()[0])
        self.broken = False
        self.run_script()
        self.assertIn('arreglada', self.sent()[1])

    def test_reminds_three_days_and_one_day_before(self):
        self.run_script()
        for days, messages in ((3.5, 0), (2.9, 1), (2, 1), (0.9, 2), (0.5, 2), (-1, 2)):
            self.change(tvUntil=time.time() + days * DAY)
            self.run_script()
            self.assertEqual(len(self.sent()), messages, days)

    def test_extend_is_pressed_at_boot_then_anytime_and_once_a_day(self):
        self.run_script()
        for days, answer in ((21, 'never'), (19, 'boot'), (4, 'any'), (-1, 'any')):
            self.change(tvUntil=time.time() + days * DAY)
            self.assertEqual(self.run_script('--when').stdout.strip(), answer)
        self.run_script('--pressing')
        self.assertEqual(self.run_script('--when').stdout.strip(), 'never')

    def test_extend_only_counts_if_lg_saw_it(self):
        self.run_script()
        self.change(tvUntil=time.time() + 2 * DAY)
        self.run_script('--pressing')
        self.left = 980 * HOUR
        self.assertEqual(self.run_script('--pressed').returncode, 1)
        self.run_script('--pressed')
        self.assertEqual(len(self.sent()), 1)
        self.left = 1000 * HOUR
        self.assertEqual(self.run_script('--pressed').returncode, 0)
        self.run_script()
        self.assertEqual(len(self.sent()), 1)

    def test_waits_for_the_tv_but_not_in_silence_and_still_reminds(self):
        token = self.folder / 'devmode-token'
        token.rename(self.folder / 'later')
        self.assertEqual(self.run_script().returncode, 0)
        self.assertEqual(self.sent(), [])
        self.change(waitingSince=time.time() - 4 * DAY)
        self.run_script()
        self.run_script()
        self.assertEqual(len(self.sent()), 1)
        self.change(tvUntil=time.time() + 2 * DAY)
        self.run_script()
        self.assertEqual(len(self.sent()), 2)
        (self.folder / 'later').rename(token)
        self.run_script()
        self.assertEqual((self.resets, len(self.sent())), (1, 2))

    def test_a_broken_file_reaches_the_phone(self):
        (self.folder / 'devmode.json').write_text('{')
        self.assertNotEqual(self.run_script().returncode, 0)
        self.assertEqual(len(self.sent()), 1)


if __name__ == '__main__':
    unittest.main()
