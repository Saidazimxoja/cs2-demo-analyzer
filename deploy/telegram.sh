#!/usr/bin/env bash
# Подключает предупреждения о лимитах в Telegram.
set -euo pipefail

ENV_FILE=/etc/cs2-demo/app.env
API=${TELEGRAM_API_URL:-https://api.telegram.org}
die() { printf '\nОшибка: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die 'запустите скрипт через sudo.'
[ -f "$ENV_FILE" ] || die 'сначала установите сайт.'

echo 'Токен бота выдаёт @BotFather. Подойдёт и ваш нынешний бот: его работе это не мешает.'
read -rsp 'Токен (при вводе не виден): ' token; echo
[[ "$token" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]] || die 'это не похоже на токен.'
echo 'Ваш числовой ID в Telegram можно узнать у бота @userinfobot. Перед этим нажмите Start в своём боте.'
read -rp 'ID: ' chat
[[ "$chat" =~ ^-?[0-9]+$ ]] || die 'ID состоит только из цифр.'

# Адрес с токеном передаётся через stdin, чтобы он не попал в список процессов.
answer=$(printf 'url = "%s/bot%s/sendMessage"\n' "$API" "$token" |
  curl -sS --max-time 20 --config - --data-urlencode "chat_id=$chat" \
    --data-urlencode 'text=✅ CS2 DemoAI подключён. Сюда придёт предупреждение, если лимит сервера дойдёт до 80%.') || die 'Telegram не отвечает.'
case "$answer" in
  *'"ok":true'*) ;;
  *'chat not found'*) die 'бот не может вам написать: нажмите Start в своём боте и проверьте ID.' ;;
  *Unauthorized*) die 'токен неверный.' ;;
  *) die "Telegram ответил: $answer" ;;
esac

umask 077
new=$(grep -v '^TELEGRAM_' "$ENV_FILE" || true)
printf '%s\nTELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\n' "$new" "$token" "$chat" > "$ENV_FILE.tmp"
mv "$ENV_FILE.tmp" "$ENV_FILE"
systemctl restart cs2-demo
echo 'Готово: проверьте сообщение в Telegram.'
