#!/usr/bin/env bash
# Установка и обновление CS2 DemoAI на Ubuntu. Повторный запуск безопасен.
#   sudo bash install.sh                 установка; при повторе настройки сохраняются
#   sudo bash install.sh --reconfigure   сменить адрес или пароль
set -euo pipefail

APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CONF_DIR=/etc/cs2-demo
NODE_DIR=/opt/cs2-demo-node
SERVICE_USER=cs2demo

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nОшибка: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die 'запустите скрипт через sudo.'
command -v apt-get >/dev/null || die 'скрипт рассчитан на Ubuntu.'
case "$(uname -m)" in
  aarch64) NODE_ARCH=arm64 ;;
  x86_64) NODE_ARCH=x64 ;;
  *) die "процессор $(uname -m) не поддерживается." ;;
esac

case "$APP_DIR" in /home/*|/root/*) die 'скачайте проект в /opt/cs2-demo: из домашней папки сайт не запустится.' ;; esac

install -d -m 750 "$CONF_DIR"

# --- Адрес и пароль ---
if [ ! -f "$CONF_DIR/domain" ] || [ "${1:-}" = --reconfigure ]; then
  read -rp 'Адрес сайта без https:// (например, cs2demo.duckdns.org): ' domain
  [[ "$domain" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$ ]] || die 'адрес указан неверно.'
  echo 'Пароль для входа на сайт, не короче 10 символов. При вводе он не виден.'
  read -rsp 'Пароль (пустой = сайт открыт всем): ' password; echo
  if [ -n "$password" ]; then
    [ "${#password}" -ge 10 ] || die 'пароль короче 10 символов.'
    read -rsp 'Повторите пароль: ' repeat; echo
    [ "$password" = "$repeat" ] || die 'пароли не совпадают.'
  fi
  ask=1
else
  domain=$(cat "$CONF_DIR/domain")
  ask=0
fi

say 'Устанавливаю системные пакеты'
export DEBIAN_FRONTEND=noninteractive
# Сразу после создания сервера apt бывает занят автообновлением: ждём до 10 минут.
apt() { apt-get -o DPkg::Lock::Timeout=600 "$@"; }
apt update -q
apt install -yq ca-certificates curl gnupg xz-utils

if ! command -v caddy >/dev/null; then
  say 'Устанавливаю Caddy (веб-сервер с HTTPS)'
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  chmod 644 /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt update -q
  apt install -yq caddy
fi

say 'Устанавливаю Node.js 24'
base=https://nodejs.org/dist/latest-v24.x
sums=$(curl -fsSL "$base/SHASUMS256.txt")
line=$(grep -E "node-v24[0-9.]*-linux-$NODE_ARCH\.tar\.xz$" <<<"$sums") || die 'не найдена сборка Node.js.'
file=${line##* }
version=${file#node-}; version=${version%%-*}
if [ "$("$NODE_DIR/bin/node" -v 2>/dev/null || true)" != "$version" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && sha256sum -c --quiet <<<"$line") || die 'контрольная сумма Node.js не совпала.'
  mkdir "$tmp/node"
  tar -xJf "$tmp/$file" -C "$tmp/node" --strip-components=1 --no-same-owner
  chmod 755 "$tmp/node"
  rm -rf "$NODE_DIR"
  mv "$tmp/node" "$NODE_DIR"
fi

say 'Устанавливаю зависимости сайта'
(cd "$APP_DIR" && PATH="$NODE_DIR/bin:$PATH" npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
id "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"

if [ ! -f "$CONF_DIR/app.env" ]; then
  # Под данные сайта отдаётся половина свободного места.
  free_gb=$(df -BG --output=avail / | tail -1 | tr -dc 0-9)
  storage=$((free_gb / 2)); [ "$storage" -ge 1 ] || die 'на диске слишком мало места.'
  cat > "$CONF_DIR/app.env" <<ENV
MAX_STORAGE_GB=$storage
# Ключ для ИИ-ассистента. Пустой = чат выключен.
ANTHROPIC_API_KEY=
ENV
fi
chmod 600 "$CONF_DIR/app.env"

# --- Настройки применяются только после успешной установки ---
if [ "$ask" = 1 ]; then
  if [ -n "$password" ]; then
    hash=$(printf '%s\n' "$password" | caddy hash-password) || die 'не удалось обработать пароль.'
    printf '\tbasic_auth {\n\t\tadmin %s\n\t}\n' "$hash" > "$CONF_DIR/auth"
  else
    : > "$CONF_DIR/auth"
  fi
  printf '%s\n' "$domain" > "$CONF_DIR/domain"
fi

say 'Настраиваю автозапуск и HTTPS'
cat > /etc/systemd/system/cs2-demo.service <<UNIT
[Unit]
Description=CS2 DemoAI
After=network-online.target
Wants=network-online.target

[Service]
User=$SERVICE_USER
WorkingDirectory=$APP_DIR
ExecStart=$NODE_DIR/bin/node server/index.js
EnvironmentFile=$CONF_DIR/app.env
Environment=NODE_ENV=production HOST=127.0.0.1 PORT=3000 TRUST_PROXY=1 DATA_DIR=/var/lib/cs2-demo
StateDirectory=cs2-demo
StateDirectoryMode=0750
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true

[Install]
WantedBy=multi-user.target
UNIT

if [ -f /etc/caddy/Caddyfile ] && ! grep -q 'cs2-demo' /etc/caddy/Caddyfile; then
  cp -n /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-cs2-demo
fi
install -d /etc/caddy
{
  echo '# Создано установщиком cs2-demo. Меняйте через install.sh --reconfigure.'
  printf '%s {\n' "$domain"
  cat "$CONF_DIR/auth"
  printf '\treverse_proxy 127.0.0.1:3000\n}\n'
} > /etc/caddy/Caddyfile
# В файле лежит хеш пароля, поэтому читать его может только Caddy.
if getent group caddy >/dev/null; then chown root:caddy /etc/caddy/Caddyfile; chmod 640 /etc/caddy/Caddyfile; fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || die 'настройки Caddy не прошли проверку.'

# В образах Ubuntu от Oracle внутренний файрвол закрывает всё, кроме SSH.
if command -v netfilter-persistent >/dev/null; then
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
  done
  netfilter-persistent save >/dev/null
fi

systemctl daemon-reload
systemctl enable cs2-demo caddy
systemctl restart cs2-demo
systemctl reload-or-restart caddy

for _ in $(seq 20); do
  if curl -fs http://127.0.0.1:3000/api/health >/dev/null; then
    say "Готово: https://$domain"
    if [ -s "$CONF_DIR/auth" ]; then echo 'Имя для входа: admin. Пароль вы задали при установке.'; else echo 'Сайт открыт для всех.'; fi
    echo 'Сертификат HTTPS может появиться через минуту.'
    exit 0
  fi
  sleep 1
done
die 'сайт не запустился. Журнал: sudo journalctl -u cs2-demo -n 50'
