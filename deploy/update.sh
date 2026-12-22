#!/usr/bin/env bash
# Обновление сайта до последней версии из GitHub. Данные и настройки сохраняются.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo 'Запустите скрипт через sudo.' >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."
git pull --ff-only
exec bash deploy/install.sh
