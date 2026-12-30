# Запуск на сервере Oracle Cloud

Подойдёт и любой другой сервер с Ubuntu 24.04: для него пропустите шаги 1–3. Названия кнопок в Oracle могут немного отличаться.

## Быстрый способ: сервер создаёт скрипт

Нужны аккаунт Oracle и адрес на https://www.duckdns.org (IP в нём пока не важен).

1. Войдите на https://cloud.oracle.com и откройте **Cloud Shell**: значок `>_` справа вверху.
2. Вставьте команду и нажмите Enter:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Saidazimxoja/cs2-demo-analyzer/main/deploy/oracle-create.sh)
```

Адрес можно указать сразу: допишите его через пробел в конце команды.

Скрипт считает, сколько осталось от бесплатного лимита (2 OCPU, 12 GB памяти и 200 GB дисков на весь аккаунт), и останавливается, если места нет. Существующие серверы он не меняет. Перед созданием спрашивает подтверждение, затем сам ставит сайт.

Если у Oracle нет свободных серверов, скрипт пробует снова каждые 5 минут, пока открыта вкладка.

### Поиск места без компьютера

Если в аккаунте уже есть работающий сервер с Ubuntu, искать место может он:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Saidazimxoja/cs2-demo-analyzer/main/deploy/oracle-create.sh) --auto
```

Скрипт даёт этому серверу право создавать серверы в отдельном разделе `cs2-demo` и показывает команду, которую нужно выполнить на нём. Когда место найдётся, задача создаст сервер, пришлёт IP в Telegram и удалит себя. После этого уберите выданные права в Cloud Shell:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Saidazimxoja/cs2-demo-analyzer/main/deploy/oracle-create.sh) --cleanup
```

Повторный запуск второй сервер не создаёт. Шаги ниже нужны, только если вы создаёте сервер вручную.

## 1. Аккаунт

1. Зарегистрируйтесь на https://www.oracle.com/cloud/free/. Oracle может попросить банковскую карту для проверки.
2. Регион (Home Region) выбирайте внимательно: бесплатные серверы доступны только в нём, сменить его потом нельзя.
3. Не переходите на платный тариф (Pay As You Go), если не хотите рисковать списаниями.

## 2. Сервер

**Compute → Instances → Create instance**:

- **Image:** Ubuntu 24.04, не Minimal.
- **Shape:** Ampere → `VM.Standard.A1.Flex`, 2 OCPU и 12 GB. Рядом должна быть отметка Always Free-eligible.
- **Networking:** новая сеть (VCN), публичная подсеть, публичный IPv4 включён.
- **SSH keys:** Generate a key pair → **Save private key**. Без этого файла на сервер не попасть, второй раз его не скачать.
- **Boot volume:** 100 GB. Бесплатно не больше 200 GB на все диски.

После создания скопируйте **Public IP address**.

Ошибка **Out of capacity** значит, что свободных серверов сейчас нет. Выберите другой Availability Domain или попробуйте позже.

## 3. Порты

На странице сервера откройте его подсеть (Subnet) → Security List → **Add Ingress Rules**:

- Source CIDR: `0.0.0.0/0`
- IP Protocol: `TCP`
- Destination Port Range: `80,443`

## 4. Адрес

На https://www.duckdns.org войдите, создайте имя и впишите IP сервера в поле **current ip**. Получится адрес вида `имя.duckdns.org`.

## 5. Подключение

Откройте PowerShell на своём компьютере. Подставьте имя файла ключа и IP:

```powershell
ssh -i "$HOME\Downloads\ssh-key.key" ubuntu@IP_СЕРВЕРА
```

На вопрос о подключении ответьте `yes`.

Если появится `UNPROTECTED PRIVATE KEY FILE`, выполните это и подключитесь снова:

```powershell
icacls "$HOME\Downloads\ssh-key.key" /inheritance:r /grant:r "${env:USERNAME}:R"
```

## 6. Установка

На сервере:

```bash
sudo git clone https://github.com/Saidazimxoja/cs2-demo-analyzer /opt/cs2-demo
```

```bash
sudo bash /opt/cs2-demo/deploy/install.sh
```

Скрипт спросит адрес сайта и пароль. Имя для входа: `admin`.

## Управление

Обновить сайт до последней версии:

```bash
sudo bash /opt/cs2-demo/deploy/update.sh
```

Сменить адрес или пароль. Пустой пароль открывает сайт для всех:

```bash
sudo bash /opt/cs2-demo/deploy/install.sh --reconfigure
```

Подключить предупреждения в Telegram. Скрипт спросит токен бота и ваш ID и пришлёт проверочное сообщение:

```bash
sudo bash /opt/cs2-demo/deploy/telegram.sh
```

Включить ИИ-ассистента: впишите ключ, сохраните (Ctrl+O, Enter, Ctrl+X) и перезапустите.

```bash
sudo nano /etc/cs2-demo/app.env
```

```bash
sudo systemctl restart cs2-demo
```

Посмотреть журнал:

```bash
sudo journalctl -u cs2-demo -n 50
```

Данные хранятся в `/var/lib/cs2-demo`. Резервных копий нет.

## Если сайт не открывается

- **Не отвечает совсем:** проверьте порты из шага 3 и IP в DuckDNS.
- **Ошибка сертификата:** подождите пару минут, затем посмотрите `sudo journalctl -u caddy -n 50`.
- **Ошибка 502:** посмотрите журнал сайта.
