# Ищет место для сервера сайта в Oracle Cloud каждые 5 минут.
# Настройки в CONFIG добавляет oracle-create.sh --auto. Когда сервер создан, задача удаляет себя.
set -euo pipefail

DIR=/opt/cs2-demo-search
UNIT=cs2-demo-search
API=${TELEGRAM_API_URL:-https://api.telegram.org}
die() { printf '\nОстановлено: %s\n' "$*" >&2; exit 1; }
unset TMOUT 2>/dev/null || true

[ "$(id -u)" = 0 ] || die 'запустите команду через sudo.'
[ -n "${CONFIG:-}" ] || die 'сначала запустите oracle-create.sh --auto в Cloud Shell.'

# Адрес с токеном передаётся через stdin, чтобы он не попал в список процессов.
send_test() {
  local answer
  answer=$(printf 'url = "%s/bot%s/sendMessage"\n' "$API" "$token" | curl -sS --max-time 20 --config - --data-urlencode "chat_id=$chat" \
    --data-urlencode 'text=🔎 CS2 DemoAI: ищу свободный сервер в Oracle. Напишу, когда найду.') || return 1
  [[ "$answer" == *'"ok":true'* ]]
}

# Токен и ID можно передать переменными окружения, тогда вопросов не будет.
token=${TELEGRAM_BOT_TOKEN:-}; chat=${TELEGRAM_CHAT_ID:-}
if [ -n "$token" ]; then
  [ -n "$chat" ] || die 'вместе с TELEGRAM_BOT_TOKEN нужен TELEGRAM_CHAT_ID.'
  send_test || die 'проверочное сообщение в Telegram не отправилось: проверьте токен и ID.'
elif [ -t 0 ]; then
  echo 'Куда сообщить, когда сервер найдётся? Нужен токен вашего бота (@BotFather, API Token) и ваш ID (@userinfobot).'
  while :; do
    read -rsp 'Токен (при вводе не виден, пустой = без сообщений): ' token || die 'ввод прервался.'; echo
    [ -n "$token" ] || break
    [[ "$token" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]] || { echo 'Это не похоже на токен.'; continue; }
    read -rp 'Ваш ID: ' chat || die 'ввод прервался.'
    [[ "$chat" =~ ^-?[0-9]+$ ]] || { echo 'ID состоит только из цифр.'; continue; }
    if send_test; then break; fi
    echo 'Сообщение не отправилось. Проверьте токен и ID и нажмите Start в своём боте.'
  done
fi
[ -n "$token" ] || echo 'Сообщений в Telegram не будет. Результат смотрите в журнале.'

echo '==> Устанавливаю автопоиск'
export DEBIAN_FRONTEND=noninteractive
apt-get -o DPkg::Lock::Timeout=600 update -q >/dev/null
apt-get -o DPkg::Lock::Timeout=600 install -yq python3-venv >/dev/null
install -d -m 700 "$DIR"
[ -x "$DIR/venv/bin/python" ] || python3 -m venv "$DIR/venv"
"$DIR/venv/bin/pip" install -q --disable-pip-version-check oci
umask 077
base64 -d <<<"$CONFIG" > "$DIR/config.json"
printf '%s\n%s\n%s\n' "$API" "$token" "$chat" > "$DIR/telegram"

cat > "$DIR/search.py" <<'PY'
"""Одна попытка создать сервер. Запускается таймером systemd."""
import json
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import oci

DIR = Path(__file__).resolve().parent
UNIT = 'cs2-demo-search'
DAY = 24 * 3600
ERRORS_BEFORE_REPORT = 15  # новые права начинают действовать не сразу, иногда через час
CLEANUP = 'bash <(curl -fsSL https://raw.githubusercontent.com/Saidazimxoja/cs2-demo-analyzer/main/deploy/oracle-create.sh) --cleanup'


def log(text):
    print(text, flush=True)


def notify(text):
    """False только при сбое доставки: тогда попытка повторится."""
    api, token, chat = (DIR / 'telegram').read_text().split('\n')[:3]
    log(text)
    if not token:
        return True
    body = json.dumps({'chat_id': chat, 'text': text}).encode()
    request = urllib.request.Request(f'{api}/bot{token}/sendMessage', body, {'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=20):
            return True
    except Exception as err:  # в тексте ошибки может быть адрес с токеном
        log(f'Telegram недоступен: {type(err).__name__}')
        return False


def make_clients(region):
    signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
    options = {'signer': signer, 'retry_strategy': oci.retry.NoneRetryStrategy(), 'timeout': (10, 60)}
    return oci.core.ComputeClient({'region': region}, **options), oci.core.VirtualNetworkClient({'region': region}, **options)


def no_capacity(err):
    return err.status == 429 or 'capacity' in str(err.message).lower()


def find(compute, cfg):
    found = compute.list_instances(cfg['compartment'], display_name=cfg['name']).data
    return next((i for i in found if i.lifecycle_state not in ('TERMINATED', 'TERMINATING')), None)


def launch(compute, cfg):
    models = oci.core.models
    for zone in cfg['zones']:
        try:
            return compute.launch_instance(models.LaunchInstanceDetails(
                compartment_id=cfg['compartment'], availability_domain=zone, display_name=cfg['name'], shape=cfg['shape'],
                shape_config=models.LaunchInstanceShapeConfigDetails(ocpus=cfg['ocpus'], memory_in_gbs=cfg['memory']),
                source_details=models.InstanceSourceViaImageDetails(image_id=cfg['image'], boot_volume_size_in_gbs=cfg['disk']),
                create_vnic_details=models.CreateVnicDetails(subnet_id=cfg['subnet'], assign_public_ip=True),
                metadata={'ssh_authorized_keys': cfg['ssh_key'], 'user_data': cfg['user_data']},
            )).data
        except oci.exceptions.ServiceError as err:
            if not no_capacity(err):
                raise
    return None


def public_ip(compute, network, cfg, instance, tries=30, pause=10):
    for _ in range(tries):
        for item in compute.list_vnic_attachments(cfg['compartment'], instance_id=instance.id).data:
            if item.lifecycle_state == 'ATTACHED' and item.vnic_id:
                ip = network.get_vnic(item.vnic_id).data.public_ip
                if ip:
                    return ip
        time.sleep(pause)
    return None


def remove_self():
    subprocess.run(['systemctl', 'disable', '--now', f'{UNIT}.timer'], check=False)
    for kind in ('timer', 'service'):
        Path(f'/etc/systemd/system/{UNIT}.{kind}').unlink(missing_ok=True)
    subprocess.run(['systemctl', 'daemon-reload'], check=False)
    shutil.rmtree(DIR, ignore_errors=True)


def step(cfg, state, clients=make_clients, pause=10):
    """True, когда всё готово и задачу можно удалить."""
    try:
        compute, network = clients(cfg['region'])
        instance = find(compute, cfg) or launch(compute, cfg)
        state['errors'] = 0
        if instance is None:
            state['tries'] = state.get('tries', 0) + 1
            log(f"Попытка {state['tries']}: мест нет")
            if time.time() - state.setdefault('reported', time.time()) >= DAY:
                if notify(f"🔎 CS2 DemoAI: место ещё не нашлось, попыток: {state['tries']}. Продолжаю искать."):
                    state['reported'] = time.time()
            return False
        ip = public_ip(compute, network, cfg, instance, pause=pause)
        if not ip:
            log('Сервер создан, адреса ещё нет')
            return False
        return notify('\n'.join([
            f'✅ CS2 DemoAI: сервер создан! Его IP: {ip}', '',
            f"1. Укажите этот IP для адреса {cfg['domain']}. На duckdns.org: поле current ip, затем update ip.",
            f"2. Минут через 10 откройте https://{cfg['domain']} (имя admin).", '',
            '3. Чтобы забрать у этого сервера право создавать серверы, вставьте в Cloud Shell:', CLEANUP,
        ]))
    except Exception as err:
        state['errors'] = state.get('errors', 0) + 1
        reason = f'{err.status} {err.code}: {err.message}' if isinstance(err, oci.exceptions.ServiceError) else f'{type(err).__name__}: {err}'
        log(f"Ошибка {state['errors']}: {reason}")
        if state['errors'] == ERRORS_BEFORE_REPORT:
            notify(f'⚠️ CS2 DemoAI: автопоиск сервера не работает. Пришлите это в чат с Claude:\n{reason[:500]}')
        return False


def main():
    cfg = json.loads((DIR / 'config.json').read_text())
    state_file = DIR / 'state.json'
    state = json.loads(state_file.read_text()) if state_file.exists() else {}
    if step(cfg, state):
        remove_self()
    else:
        state_file.write_text(json.dumps(state))


if __name__ == '__main__':
    sys.exit(main())
PY
rm -f "$DIR/state.json"

umask 022
cat > "/etc/systemd/system/$UNIT.service" <<UNIT_FILE
[Unit]
Description=CS2 DemoAI: search for a free Oracle server
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$DIR/venv/bin/python $DIR/search.py
TimeoutStartSec=20min
Nice=10
UNIT_FILE
cat > "/etc/systemd/system/$UNIT.timer" <<UNIT_FILE
[Unit]
Description=CS2 DemoAI: search for a free Oracle server

[Timer]
OnActiveSec=5s
OnBootSec=2min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
UNIT_FILE
systemctl daemon-reload
systemctl enable "$UNIT.timer"
systemctl restart "$UNIT.timer"
rm -f /tmp/cs2-search.sh

cat <<TEXT

==> Автопоиск работает. Компьютер можно выключать.
Первый час в журнале возможны ошибки доступа: права в Oracle начинают действовать не сразу.
Журнал:     sudo journalctl -u $UNIT -n 20
Остановить: sudo systemctl disable --now $UNIT.timer
TEXT
