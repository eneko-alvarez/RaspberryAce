#!/usr/bin/env python3
"""Keeps the LG television's developer mode alive: when it expires, the TV deletes the app.

Runs once a day from cron. Renews the session every week, tells the phone when a
renewal fails and reminds three days and one day before the session runs out.

LG counts the time on its server and the television keeps its own counter. The weekly
renewal only moves the first one. The second one moves when LG's app on the TV asks for
the extension: tv-apps/lg-session.sh does that when the TV is on, and also saves the
token used here. Reminders use whichever runs out first.

  renew-lg-devmode.py                 daily run
  renew-lg-devmode.py --status        what it knows, without renewing
  renew-lg-devmode.py --force         renew now
  renew-lg-devmode.py --extended      somebody has just pressed Extend on the TV

For tv-apps/lg-session.sh:
  --when       may Extend be pressed now? never, boot (just turned on) or any
  --pressing   it is about to be pressed
  --pressed    it has been pressed: check with LG that it worked
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

FOLDER = Path(os.environ.get('LG_DEVMODE_DIR', Path(__file__).resolve().parent.parent / '.local/tv-signing'))
SERVICE = os.environ.get('LG_DEVMODE_URL', 'https://developer.lge.com/secure')
NOTIFY = os.environ.get('NOTIFY_COMMAND', str(Path.home() / 'apps/notifyhub/bin/notify'))
TOPIC = 'personal-alerts'
ATTEMPTS = 3
PAUSE = float(os.environ.get('LG_DEVMODE_PAUSE', 60))

HOUR = 3600
DAY = 24 * HOUR
FULL_SESSION = 1000 * HOUR
RENEW_EVERY = 7 * DAY - HOUR
REMINDERS = (3, 1)  # days left
PRESS_AT_BOOT = 20 * DAY  # left on the TV's counter
PRESS_ANYTIME = 5 * DAY
PRESS_AGAIN = 20 * HOUR  # never bother twice the same day


class RenewError(Exception):
    pass


def ask_lg(page, token):
    url = f'{SERVICE}/{page}?{urllib.parse.urlencode({"sessionToken": token})}'
    try:
        with urllib.request.urlopen(url, timeout=20) as response:
            answer = json.loads(response.read(10000))
    except (OSError, ValueError) as error:
        raise RenewError(f'LG no responde bien ({type(error).__name__})') from None
    if not isinstance(answer, dict) or answer.get('result') != 'success':
        detail = str(answer.get('errorMsg') if isinstance(answer, dict) else answer)
        raise RenewError(f'LG rechaza la sesión: {detail.replace(token, "…")[:120]}')
    return str(answer.get('errorMsg'))


def seconds_left(token):
    text = ask_lg('CheckDevModeSession.dev', token)
    match = re.fullmatch(r'(\d+):(\d+):(\d+)', text)
    if not match:
        raise RenewError(f'LG contesta algo que no entiendo: {text.replace(token, "…")[:120]}')
    hours, minutes, seconds = map(int, match.groups())
    return hours * HOUR + minutes * 60 + seconds


def renew(token):
    for attempt in range(ATTEMPTS):
        try:
            ask_lg('ResetDevModeSession.dev', token)
            left = seconds_left(token)
            if left < FULL_SESSION - DAY:
                raise RenewError(f'LG dice que sí, pero solo quedan {left // HOUR} horas')
            return left
        except RenewError:
            if attempt == ATTEMPTS - 1:
                raise
            time.sleep(PAUSE)


def notify(title, message, priority='default'):
    print(f'{title}: {message}')
    subprocess.run([NOTIFY, TOPIC, title, message, priority, 'tv'], check=True, timeout=60, stdout=subprocess.DEVNULL)


def day(timestamp):
    return time.strftime('%d/%m a las %H:%M', time.localtime(timestamp))


def save(state):
    temporary = FOLDER / 'devmode.json.tmp'
    temporary.write_text(json.dumps(state, indent=2))
    temporary.chmod(0o600)
    temporary.replace(FOLDER / 'devmode.json')


def load(token):
    try:
        state = json.loads((FOLDER / 'devmode.json').read_text())
    except FileNotFoundError:
        state = {}
    if not token:
        # The TV has not been seen on yet: only the reminders work.
        if not state:
            until = time.time() + FULL_SESSION - HOUR
            state = {'token': '', 'renewedAt': 0, 'serverUntil': until, 'tvUntil': until,
                     'failing': False, 'reminded': [], 'waitingSince': time.time()}
            save(state)
    elif state.get('token') != token:
        # New session: at this point the server and the TV still show the same time.
        deadline = time.time() + seconds_left(token)
        state = {'token': token, 'renewedAt': 0, 'serverUntil': deadline, 'tvUntil': deadline,
                 'failing': False, 'reminded': []}
        save(state)
    return state


def remind(state):
    until = min(state['serverUntil'], state['tvUntil'])
    left = until - time.time()
    due = [days for days in REMINDERS if left <= days * DAY]
    if left <= 0 or not due or min(due) in state['reminded']:
        return
    notify('La app de la LG puede caducar',
           f'El modo desarrollador se acaba el {day(until)}. Abre Developer Mode en la tele y, si el contador está bajo, '
           'pulsa Extend. Si llega a cero, la tele borra la app y hay que repetir la instalación.', 'high')
    state['reminded'] = due
    save(state)


def when_to_press(state):
    left = state['tvUntil'] - time.time()
    if not state['token'] or time.time() - state.get('pressedAt', 0) < PRESS_AGAIN:
        return 'never'
    return 'any' if left < PRESS_ANYTIME else 'boot' if left < PRESS_AT_BOOT else 'never'


def check_press(state):
    """LG's server restarts its count when the TV asks, so the last restart must be this one."""
    try:
        left = seconds_left(state['token'])
        restarted = time.time() + left - FULL_SESSION
        if restarted < state['pressedAt'] - 30:
            raise RenewError('la tele no ha pedido la extensión')
    except RenewError as error:
        print(f'Extend: {error}')
        if not state.get('pressFailing'):
            notify('LG: no he podido pulsar Extend', f'{error}. Lo intentaré otro día. El contador de la tele '
                   f'llega hasta el {day(state["tvUntil"])}.', 'high')
            state['pressFailing'] = True
            save(state)
        return 1
    state.update(serverUntil=time.time() + left, tvUntil=time.time() + left, reminded=[], pressFailing=False)
    save(state)
    print(f'Extend pulsado en la tele: quedan {left // HOUR} horas')
    return 0


def main(option):
    token_file = FOLDER / 'devmode-token'
    state = load(token_file.read_text().strip() if token_file.exists() else '')

    if option == '--extended':
        state.update(tvUntil=time.time() + FULL_SESSION - HOUR, reminded=[])
        save(state)
    elif option == '--when':
        print(when_to_press(state))
        return 0
    elif option == '--pressing':
        state['pressedAt'] = time.time()
        save(state)
        return 0
    elif option == '--pressed':
        return check_press(state)
    if option in ('--status', '--extended'):
        renewed = day(state['renewedAt']) if state['renewedAt'] else 'nunca'
        print(f'Código de la tele: {"guardado" if state["token"] else "pendiente de que se encienda"}\n'
              f'Última renovación: {renewed}\nLG caduca: {day(state["serverUntil"])}\n'
              f'Tele caduca: {day(state["tvUntil"])}')
        return 0

    failed = False
    if not state['token']:
        print('Falta el código de sesión: se recoge al encender la tele')
        if time.time() - state['waitingSince'] > 3 * DAY and not state['failing']:
            notify('LG: la renovación no está activa', 'En tres días no he podido leer el código de la tele. '
                   'Enciéndela unos minutos con el modo desarrollador activo.', 'high')
            state['failing'] = True
            save(state)
    elif option == '--force' or time.time() - state['renewedAt'] > RENEW_EVERY:
        try:
            left = renew(state['token'])
            state.update(renewedAt=time.time(), serverUntil=time.time() + left)
            save(state)
            print(f'Renovado: quedan {left // HOUR} horas')
            if state['failing']:
                notify('LG: renovación arreglada', f'El modo desarrollador vuelve a renovarse. Caduca el {day(state["serverUntil"])}.')
                state['failing'] = False
                save(state)
        except RenewError as error:
            failed = True
            print(f'Fallo: {error}')
            # One message per breakdown; it keeps trying every day.
            if not state['failing']:
                notify('LG: ha fallado la renovación',
                       f'{error}. Lo intentaré cada día. Hay margen hasta el {day(state["serverUntil"])}.', 'high')
                state['failing'] = True
                save(state)
    remind(state)
    return 1 if failed else 0


if __name__ == '__main__':
    choice = sys.argv[1] if len(sys.argv) > 1 else ''
    if choice not in ('', '--status', '--force', '--extended', '--when', '--pressing', '--pressed'):
        sys.exit(__doc__)
    try:
        sys.exit(main(choice))
    except Exception as problem:  # whatever breaks, the phone must know
        text = str(problem) if isinstance(problem, RenewError) else type(problem).__name__
        if choice == '' and not isinstance(problem, subprocess.SubprocessError):
            notify('LG: ha fallado la renovación', f'El script no ha podido terminar: {text}.', 'high')
        sys.exit(f'Error: {text}')
