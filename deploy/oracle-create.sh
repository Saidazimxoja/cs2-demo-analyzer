#!/usr/bin/env bash
# Создаёт в Oracle Cloud отдельный бесплатный сервер и ставит на него CS2 DemoAI.
# Запускается в Cloud Shell. Существующие серверы скрипт не меняет и не удаляет.
#   oracle-create.sh [адрес]          создать сервер, пока открыта вкладка
#   oracle-create.sh --auto [адрес]   подготовить поиск места на другом вашем сервере
#   oracle-create.sh --cleanup        убрать права и файлы, созданные для --auto
set -euo pipefail

NAME=cs2-demo
SHAPE=VM.Standard.A1.Flex
REPO=https://github.com/Saidazimxoja/cs2-demo-analyzer
RAW=https://raw.githubusercontent.com/Saidazimxoja/cs2-demo-analyzer/${CS2_REF:-main}
SEARCH=cs2-demo-search
KEY="$HOME/.ssh/cs2-demo"
# Бесплатный лимит Always Free на весь аккаунт.
FREE_OCPU=2
FREE_MEMORY=12
FREE_DISK=200

mode=create
case "${1:-}" in
  --auto) mode=auto; shift ;;
  --cleanup) mode=cleanup; shift ;;
esac

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nОстановлено: %s\n' "$*" >&2; exit 1; }
# Без этого консоль с ограничением времени молча закрывала бы скрипт на вопросе.
unset TMOUT 2>/dev/null || die 'консоль ограничивает время ввода (TMOUT). Пришлите этот текст в чат.'
ask() { # вопрос, переменная, [-s: не показывать ввод]
  local code=0
  IFS= read -r ${3:-} -p "$1" "$2" || code=$?
  if [ -n "${3:-}" ]; then echo; fi
  [ "$code" = 0 ] || die "ввод прервался (код $code). Ничего не создано, запустите команду ещё раз."
}
# Для пустого списка oci возвращает пустую строку или ответ без data: приводим к одному виду.
query() {
  local out
  out=$(oci "$@") || return 1
  [ -n "$out" ] || out='{}'
  jq -c '.data //= []' <<<"$out"
}

command -v oci >/dev/null && [ -n "${OCI_TENANCY:-}" ] || die 'запустите скрипт в Cloud Shell на cloud.oracle.com.'
command -v jq >/dev/null || die 'не найдена программа jq.'

say 'Проверяю аккаунт'
regions=$(query iam region-subscription list --tenancy-id "$OCI_TENANCY") || die 'не удалось прочитать данные аккаунта.'
home=$(jq -r '.data[] | select(."is-home-region") | ."region-name"' <<<"$regions")
[ -n "$home" ] || die 'не удалось определить домашний регион.'
export OCI_CLI_REGION=$home
echo "Домашний регион: $home"

search_id() { query iam "$1" list --compartment-id "$OCI_TENANCY" --name "$SEARCH" --all | jq -r 'first(.data[] | select(."lifecycle-state" == "ACTIVE") | .id) // empty'; }
bucket_exists() { query os bucket list --compartment-id "$OCI_TENANCY" --all | jq -e --arg name "$SEARCH" 'any(.data[]; .name == $name)' >/dev/null; }

if [ "$mode" = cleanup ]; then
  say 'Убираю права и файлы автопоиска'
  policy=$(search_id policy)
  [ -z "$policy" ] || oci iam policy delete --policy-id "$policy" --force
  group=$(search_id dynamic-group)
  [ -z "$group" ] || oci iam dynamic-group delete --dynamic-group-id "$group" --force
  ! bucket_exists || oci os bucket delete --bucket-name "$SEARCH" --empty --force
  echo 'Готово. Серверы и сеть не тронуты.'
  exit 0
fi

compartments=$(query iam compartment list --compartment-id "$OCI_TENANCY" --compartment-id-in-subtree true --access-level ACCESSIBLE --all) || die 'не удалось прочитать разделы аккаунта.'
mapfile -t ids < <(jq -r '.data[] | select(."lifecycle-state" == "ACTIVE") | .id' <<<"$compartments")
ids+=("$OCI_TENANCY")

instances='[]'; disks='[]'
for id in "${ids[@]}"; do
  part=$(query compute instance list --compartment-id "$id" --all) || die 'не удалось прочитать список серверов.'
  instances=$(jq -c --argjson all "$instances" '$all + [.data[] | select(."lifecycle-state" | IN("TERMINATED", "TERMINATING") | not)]' <<<"$part")
  for kind in boot-volume volume; do
    part=$(query bv "$kind" list --compartment-id "$id" --all) || die 'не удалось прочитать список дисков.'
    disks=$(jq -c --argjson all "$disks" '$all + [.data[] | select(."lifecycle-state" | IN("TERMINATED", "TERMINATING") | not)]' <<<"$part")
  done
done

echo 'Сейчас в аккаунте:'
jq -r 'if length == 0 then "  серверов нет" else .[] | "  \(."display-name"): \(.shape), \(."shape-config".ocpus) OCPU, \(."shape-config"."memory-in-gbs") GB, \(."lifecycle-state")" end' <<<"$instances"

show_address() {
  local instance=$1 ip=''
  for _ in $(seq 40); do
    ip=$(query compute instance list-vnics --instance-id "$instance" 2>/dev/null | jq -r '.data[0]."public-ip" // empty') || true
    [ -n "$ip" ] && break
    sleep 6
  done
  [ -n "$ip" ] || die 'сервер создан, но адреса ещё нет. Запустите скрипт снова через пару минут.'
  cat <<TEXT

==> Сервер $NAME работает. Его IP: $ip

Что осталось:
1. Там, где вы создали адрес сайта, укажите IP $ip. На duckdns.org: поле current ip, затем update ip.
2. Подождите 5-10 минут, пока сайт установится, и откройте его. Имя для входа: admin.

Если сайт не откроется, посмотрите журнал установки:
ssh -i $KEY ubuntu@$ip sudo tail -n 40 /var/log/cloud-init-output.log
TEXT
}

existing=$(jq -r --arg name "$NAME" 'first(.[] | select(."display-name" == $name) | .id) // empty' <<<"$instances")
if [ -n "$existing" ]; then
  say "Сервер $NAME уже есть, новый не создаю"
  show_address "$existing"
  exit 0
fi

# --- Сколько осталось от бесплатного лимита ---
a1='[.[] | select(.shape | startswith("VM.Standard.A1"))]'
used_ocpu=$(jq "$a1 | map(.\"shape-config\".ocpus) | add // 0 | ceil" <<<"$instances")
used_memory=$(jq "$a1 | map(.\"shape-config\".\"memory-in-gbs\") | add // 0 | ceil" <<<"$instances")
used_disk=$(jq 'map(."size-in-gbs") | add // 0 | ceil' <<<"$disks")
free_ocpu=$((FREE_OCPU - used_ocpu)); free_memory=$((FREE_MEMORY - used_memory)); free_disk=$((FREE_DISK - used_disk))
echo "Свободно бесплатно: $free_ocpu OCPU, $free_memory GB памяти, $free_disk GB диска."

if [ "$free_ocpu" -ge 2 ] && [ "$free_memory" -ge 12 ]; then ocpu=2; memory=12
elif [ "$free_ocpu" -ge 1 ] && [ "$free_memory" -ge 6 ]; then ocpu=1; memory=6
else die 'бесплатный лимит серверов ARM уже занят. Ничего не создано. Пришлите этот текст в чат.'
fi
[ "$free_disk" -ge 50 ] || die 'бесплатный лимит дисков уже занят. Ничего не создано. Пришлите этот текст в чат.'
disk=$((free_disk < 100 ? free_disk : 100))

# --- Адрес и пароль ---
say 'Настройки сайта'
is_domain() { [[ "$1" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$ ]]; }
# Лишние пробелы, https:// и косая черта часто попадают при копировании.
clean() { local v=${1//[[:space:]]/}; v=${v#http://}; v=${v#https://}; printf '%s' "${v%%/*}"; }

domain=$(clean "${1:-}")
if [ -n "$domain" ]; then
  is_domain "$domain" || die "адрес $domain указан неверно."
  echo "Адрес: $domain"
else
  while :; do
    ask 'Адрес сайта целиком (например, cs2demo.duckdns.org): ' domain
    domain=$(clean "$domain")
    is_domain "$domain" && break
    echo 'Это не похоже на адрес. Попробуйте ещё раз.'
  done
fi
while :; do
  ask 'Придумайте пароль для входа на сайт, не короче 10 символов (при вводе не виден): ' password -s
  if [ "${#password}" -lt 10 ]; then echo 'Пароль короче 10 символов. Попробуйте ещё раз.'; continue; fi
  ask 'Повторите пароль: ' repeat -s
  [ "$password" = "$repeat" ] && break
  echo 'Пароли не совпали. Попробуйте ещё раз.'
done
# На сервер уходит только хеш bcrypt, сам пароль нигде не сохраняется.
hash=$(printf '%s' "$password" | perl -e '
  my $pw = do { local $/; <STDIN> };
  my @c = (".", "/", "A".."Z", "a".."z", 0..9);
  open(my $r, "<:raw", "/dev/urandom") or die; read($r, my $b, 22) == 22 or die;
  my @b = unpack("C*", $b);
  my $salt = join("", map { $c[$_ % 64] } @b[0..20]) . (".", "O", "e", "u")[$b[21] % 4];
  print crypt($pw, "\$2b\$12\$$salt") // "";')
[[ "$hash" =~ ^\$2b\$12\$.{53}$ ]] || die 'не удалось зашифровать пароль. Пришлите этот текст в чат.'

cat <<TEXT

Будет создан отдельный сервер:
  имя $NAME, $SHAPE, $ocpu OCPU, $memory GB памяти, диск $disk GB, Ubuntu 24.04
  отдельная сеть, открыты порты 22, 80 и 443
Вместе с тем, что уже есть, это укладывается в бесплатный лимит.
Существующие серверы не затрагиваются.
TEXT
if [ "$mode" = auto ]; then
  helpers=$(jq -c --arg home "$home" '[.[] | select(."lifecycle-state" == "RUNNING")]' <<<"$instances")
  count=$(jq length <<<"$helpers")
  [ "$count" -gt 0 ] || die 'в аккаунте нет работающего сервера, который мог бы искать место.'
  number=1
  if [ "$count" -gt 1 ]; then
    jq -r 'to_entries[] | "  \(.key + 1). \(.value."display-name")"' <<<"$helpers"
    ask 'Какой сервер будет искать место? Номер: ' number
    [[ "$number" =~ ^[0-9]+$ ]] && [ "$number" -ge 1 ] && [ "$number" -le "$count" ] || die 'такого номера нет.'
  fi
  helper=$(jq -r ".[$((number - 1))].id" <<<"$helpers")
  helper_name=$(jq -r ".[$((number - 1))].\"display-name\"" <<<"$helpers")
  cat <<TEXT

Место будет искать сервер $helper_name, каждые 5 минут. Для этого он получит права:
  создавать и менять серверы и диски в новом разделе $NAME, но не в остальном аккаунте
  подключать серверы к сетям аккаунта
Убрать права потом можно этим же скриптом с параметром --cleanup.
TEXT
fi
ask 'Продолжить? Введите да: ' answer
case "$answer" in да|Да|ДА|yes|y) ;; *) die 'отменено, ничего не создано.' ;; esac

# --- Сеть: при повторном запуске используется уже созданная ---
say 'Готовлю сеть'
find_id() { query network "$1" list --compartment-id "$OCI_TENANCY" "${@:2}" --display-name "$NAME" --all | jq -r 'first(.data[] | select(."lifecycle-state" == "AVAILABLE") | .id) // empty'; }

vcn=$(find_id vcn)
if [ -z "$vcn" ]; then
  vcn=$(oci network vcn create --compartment-id "$OCI_TENANCY" --display-name "$NAME" --cidr-blocks '["10.77.0.0/16"]' --wait-for-state AVAILABLE | jq -r .data.id) || die 'не удалось создать сеть. Пришлите текст ошибки в чат.'
fi
gateway=$(find_id internet-gateway --vcn-id "$vcn")
if [ -z "$gateway" ]; then
  gateway=$(oci network internet-gateway create --compartment-id "$OCI_TENANCY" --vcn-id "$vcn" --display-name "$NAME" --is-enabled true --wait-for-state AVAILABLE | jq -r .data.id)
fi
routes=$(find_id route-table --vcn-id "$vcn")
if [ -z "$routes" ]; then
  routes=$(oci network route-table create --compartment-id "$OCI_TENANCY" --vcn-id "$vcn" --display-name "$NAME" --wait-for-state AVAILABLE \
    --route-rules "[{\"destination\":\"0.0.0.0/0\",\"destinationType\":\"CIDR_BLOCK\",\"networkEntityId\":\"$gateway\"}]" | jq -r .data.id)
fi
security=$(find_id security-list --vcn-id "$vcn")
if [ -z "$security" ]; then
  ingress=$(jq -nc '[22, 80, 443 | {source: "0.0.0.0/0", protocol: "6", tcpOptions: {destinationPortRange: {min: ., max: .}}}]')
  security=$(oci network security-list create --compartment-id "$OCI_TENANCY" --vcn-id "$vcn" --display-name "$NAME" --wait-for-state AVAILABLE \
    --ingress-security-rules "$ingress" --egress-security-rules '[{"destination":"0.0.0.0/0","protocol":"all"}]' | jq -r .data.id)
fi
subnet=$(find_id subnet --vcn-id "$vcn")
if [ -z "$subnet" ]; then
  subnet=$(oci network subnet create --compartment-id "$OCI_TENANCY" --vcn-id "$vcn" --display-name "$NAME" --cidr-block 10.77.0.0/24 \
    --route-table-id "$routes" --security-list-ids "[\"$security\"]" --wait-for-state AVAILABLE | jq -r .data.id)
fi

# --- Сервер ---
say 'Готовлю сервер'
image=$(query compute image list --compartment-id "$OCI_TENANCY" --operating-system 'Canonical Ubuntu' --operating-system-version '24.04' \
  --shape "$SHAPE" --sort-by TIMECREATED --sort-order DESC --all | jq -r '.data[0].id // empty')
[ -n "$image" ] || die 'не найден образ Ubuntu 24.04.'

mkdir -p "$HOME/.ssh"
# RSA: в Cloud Shell включён режим FIPS, и ключи ed25519 там запрещены.
[ -f "$KEY.pub" ] || ssh-keygen -q -t rsa -b 4096 -N '' -C "$NAME" -f "$KEY"

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
auth=$(printf '\tbasic_auth {\n\t\tadmin %s\n\t}\n' "$hash" | base64 -w0)
cat > "$work/init.sh" <<INIT
#!/bin/bash
set -eu
export HOME=/root DEBIAN_FRONTEND=noninteractive
install -d -m 750 /etc/cs2-demo
echo '$domain' > /etc/cs2-demo/domain
echo '$auth' | base64 -d > /etc/cs2-demo/auth
apt-get -o DPkg::Lock::Timeout=600 update -q
apt-get -o DPkg::Lock::Timeout=600 install -yq git
git clone $REPO /opt/cs2-demo
bash /opt/cs2-demo/deploy/install.sh
systemd-run --unit cs2-demo-dns --collect bash /opt/cs2-demo/deploy/wait-dns.sh
INIT

zones=$(query iam availability-domain list --compartment-id "$OCI_TENANCY" | jq -r '.data[].name')

if [ "$mode" = auto ]; then
  say 'Настраиваю права'
  compartment=$(jq -r --arg name "$NAME" 'first(.data[] | select(.name == $name and ."lifecycle-state" == "ACTIVE") | .id) // empty' <<<"$compartments")
  if [ -z "$compartment" ]; then
    compartment=$(oci iam compartment create --compartment-id "$OCI_TENANCY" --name "$NAME" --description 'CS2 DemoAI' --wait-for-state ACTIVE | jq -r .data.id)
  fi
  rule="instance.id = '$helper'"
  group=$(search_id dynamic-group)
  if [ -z "$group" ]; then
    oci iam dynamic-group create --name "$SEARCH" --description 'CS2 DemoAI: search for a free server' --matching-rule "$rule" >/dev/null
  else
    oci iam dynamic-group update --dynamic-group-id "$group" --matching-rule "$rule" --force >/dev/null
  fi
  statements=$(jq -nc --arg who "Allow dynamic-group $SEARCH to" --arg where "in compartment id $compartment" '[
    "\($who) manage instance-family \($where)",
    "\($who) use volume-family \($where)",
    "\($who) use virtual-network-family in tenancy",
    "\($who) read app-catalog-listing in tenancy"]')
  policy=$(search_id policy)
  if [ -n "$policy" ]; then oci iam policy delete --policy-id "$policy" --force; fi
  # Новый раздел становится виден правилам не сразу.
  for try in $(seq 12); do
    if oci iam policy create --compartment-id "$OCI_TENANCY" --name "$SEARCH" --description 'CS2 DemoAI: search for a free server' \
      --statements "$statements" >/dev/null 2>"$work/error"; then break; fi
    [ "$try" -lt 12 ] || { cat "$work/error" >&2; die 'Oracle отклонил правила доступа. Пришлите текст ошибки в чат.'; }
    sleep 10
  done

  say 'Готовлю команду для сервера'
  config=$(jq -nc --arg region "$home" --arg compartment "$compartment" --arg name "$NAME" --arg domain "$domain" --arg shape "$SHAPE" \
    --argjson ocpus "$ocpu" --argjson memory "$memory" --argjson disk "$disk" --arg image "$image" --arg subnet "$subnet" \
    --arg zones "$zones" --rawfile key "$KEY.pub" --arg init "$(base64 -w0 "$work/init.sh")" \
    '{region: $region, compartment: $compartment, name: $name, domain: $domain, shape: $shape, ocpus: $ocpus, memory: $memory, disk: $disk,
      image: $image, subnet: $subnet, zones: ($zones | split("\n")), ssh_key: $key, user_data: $init}' | base64 -w0)
  curl -fsSL "$RAW/deploy/autosearch.sh" -o "$work/autosearch.sh" || die 'не удалось скачать установщик автопоиска.'
  { echo '#!/usr/bin/env bash'; echo "CONFIG=$config"; cat "$work/autosearch.sh"; } > "$work/package.sh"
  bucket_exists || oci os bucket create --compartment-id "$OCI_TENANCY" --name "$SEARCH" --public-access-type NoPublicAccess >/dev/null
  oci os object put --bucket-name "$SEARCH" --name setup.sh --file "$work/package.sh" --force >/dev/null 2>&1 || die 'не удалось сохранить файл в хранилище Oracle.'
  link=$(oci os preauth-request create --bucket-name "$SEARCH" --name setup --object-name setup.sh --access-type ObjectRead \
    --time-expires "$(date -u -d '+3 days' +%Y-%m-%dT%H:%M:%SZ)" | jq -r '.data."access-uri"')
  cat <<TEXT

==> Готово. Теперь войдите на сервер $helper_name и выполните там одну команду:

curl -fsSL 'https://objectstorage.$home.oraclecloud.com$link' -o /tmp/cs2-search.sh && sudo bash /tmp/cs2-search.sh

Ссылка действует 3 дня. Никому её не отправляйте.
TEXT
  exit 0
fi

instance=''
attempt=1
while [ -z "$instance" ]; do
  for zone in $zones; do
    if instance=$(oci --no-retry compute instance launch --compartment-id "$OCI_TENANCY" --availability-domain "$zone" --display-name "$NAME" \
        --shape "$SHAPE" --shape-config "{\"ocpus\":$ocpu,\"memoryInGBs\":$memory}" --image-id "$image" --subnet-id "$subnet" \
        --assign-public-ip true --boot-volume-size-in-gbs "$disk" --ssh-authorized-keys-file "$KEY.pub" \
        --user-data-file "$work/init.sh" 2>"$work/error" | jq -r .data.id) && [ -n "$instance" ]; then
      break
    fi
    instance=''
    # Ждём, только если нет мест или Oracle просит реже обращаться. Остальные ошибки повтор не исправит.
    grep -qiE 'capacity|TooManyRequests' "$work/error" || { cat "$work/error" >&2; die 'Oracle отклонил создание сервера. Пришлите текст ошибки в чат.'; }
  done
  [ -z "$instance" ] || break
  if [ "$attempt" = 1 ]; then
    echo 'У Oracle сейчас нет свободных бесплатных серверов. Буду пробовать сам каждые 5 минут.'
    echo 'Не закрывайте эту вкладку. Остановить: Ctrl+C. Потом команду можно запустить снова.'
  fi
  echo "$(date +%H:%M) попытка $attempt: мест нет"
  attempt=$((attempt + 1))
  sleep "${RETRY_SECONDS:-300}"
done

show_address "$instance"
