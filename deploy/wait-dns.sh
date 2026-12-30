#!/usr/bin/env bash
# Включает веб-сервер, когда адрес сайта начнёт вести на этот сервер.
# Раньше просить сертификат HTTPS бесполезно: попытки только исчерпают лимит.
set -euo pipefail
domain=$(cat /etc/cs2-demo/domain)
systemctl stop caddy
until ip=$(curl -4 -fsS --max-time 10 https://checkip.amazonaws.com) && getent ahostsv4 "$domain" | awk '{print $1}' | grep -qxF "$ip"; do
  sleep "${WAIT_SECONDS:-30}"
done
systemctl start caddy
