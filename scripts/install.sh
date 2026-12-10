#!/usr/bin/env bash
# Установка сайта BERLIN на чистый сервер Ubuntu 24.04.
# Запуск (под root):  bash install.sh
# Повторный запуск безопасен: обновит код и перезапустит сайт, ключи в .env не тронет.
# berlin-update = этот же скрипт с --update (без установки пакетов и без вопросов).
set -euo pipefail
UPDATE=0; [ "${1:-}" = "--update" ] && UPDATE=1

REPO="https://github.com/berlinrestopetro-lgtm/berlin-site.git"
DIR="/opt/berlin-site"
DOMAIN="berlinrest.kz"
APP_USER="berlin"

[ "$(id -u)" = 0 ] || { echo "Запустите под root: sudo bash install.sh"; exit 1; }
export DEBIAN_FRONTEND=noninteractive

if [ "$UPDATE" = 0 ]; then
echo "== 1/6 Обновляю систему и ставлю нужные пакеты"
apt-get update -y
apt-get install -y curl git ufw ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https

echo "== 2/6 Node.js 22"
if ! command -v node >/dev/null || [ "$(node -v | cut -d. -f1)" != "v22" ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "== 3/6 Caddy (веб-сервер с автоматическим HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

fi

echo "== 4/6 Код сайта"
git config --global --get-all safe.directory 2>/dev/null | grep -qx "$DIR" || git config --global --add safe.directory "$DIR"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin "$APP_USER"
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only; else git clone "$REPO" "$DIR"; fi
mkdir -p "$DIR/data"

if [ ! -f "$DIR/.env" ]; then
  echo
  echo "Вставьте API-ключ iiko (из iikoWeb → интеграция «Сайт Berlin»)."
  echo "Символы при вставке не отображаются — это нормально. Нажмите Enter."
  read -rs IIKO_KEY < /dev/tty; echo
  cat > "$DIR/.env" <<ENV
PORT=3000
HOST=127.0.0.1
IIKO_API_LOGIN=$IIKO_KEY
IIKO_API_URL=https://api-ru.iiko.services
IIKO_ORGANIZATION_ID=
MENU_CACHE_MINUTES=10
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
ENV
  unset IIKO_KEY
fi
if [ "$UPDATE" = 0 ] && ! grep -q '^IIKO_APP_ID=.' "$DIR/.env"; then
  echo
  echo "Данные приложения с портала api.iiko.help (если их пока нет — просто нажмите Enter два раза)."
  read -rp "appId: " APP_ID < /dev/tty
  read -rsp "clientSecret (символы не видны): " APP_SECRET < /dev/tty; echo
  if [ -n "$APP_ID" ] && [ -n "$APP_SECRET" ]; then
    sed -i '/^IIKO_APP_ID=/d;/^IIKO_CLIENT_SECRET=/d' "$DIR/.env"
    printf 'IIKO_APP_ID=%s\nIIKO_CLIENT_SECRET=%s\n' "$APP_ID" "$APP_SECRET" >> "$DIR/.env"
  fi
  unset APP_ID APP_SECRET
fi
# Пароль журнала броней (berlinrest.kz/admin.html)
NEW_ADMIN_PASS=""
if ! grep -q '^ADMIN_PASSWORD=.' "$DIR/.env"; then
  echo
  echo "Придумайте пароль для журнала броней (не короче 8 символов). Символы не видны."
  echo "Если просто нажать Enter, пароль будет создан автоматически."
  read -rsp "Пароль: " NEW_ADMIN_PASS < /dev/tty || true; echo
  if [ ${#NEW_ADMIN_PASS} -lt 8 ]; then NEW_ADMIN_PASS="$(head -c 400 /dev/urandom | LC_ALL=C tr -dc 'A-HJ-NP-Za-km-z2-9' | cut -c1-10)"; SHOW_PASS=1; fi
  sed -i '/^ADMIN_PASSWORD=/d' "$DIR/.env"
  printf 'ADMIN_PASSWORD=%s\n' "$NEW_ADMIN_PASS" >> "$DIR/.env"
fi
if ! grep -q '^ADMIN_SECRET=.' "$DIR/.env"; then
  sed -i '/^ADMIN_SECRET=/d' "$DIR/.env"
  printf 'ADMIN_SECRET=%s\n' "$(head -c 32 /dev/urandom | base64 | tr -d '/+=\n')" >> "$DIR/.env"
fi
chown -R "$APP_USER:$APP_USER" "$DIR"
chmod 600 "$DIR/.env"

echo "== 5/6 Автозапуск сайта"
cat > /etc/systemd/system/berlin-site.service <<UNIT
[Unit]
Description=BERLIN website
After=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$DIR
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=TZ=Asia/Almaty

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable berlin-site >/dev/null
systemctl restart berlin-site

cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}

www.$DOMAIN {
	redir https://$DOMAIN{uri} permanent
}
CADDY
systemctl restart caddy

cat > /usr/local/bin/berlin-update <<'UPD'
#!/usr/bin/env bash
set -e
git config --global --get-all safe.directory 2>/dev/null | grep -qx /opt/berlin-site || git config --global --add safe.directory /opt/berlin-site
git -C /opt/berlin-site pull --ff-only
exec bash /opt/berlin-site/scripts/install.sh --update
UPD
chmod +x /usr/local/bin/berlin-update

cat > /usr/local/bin/berlin-password <<'PWD'
#!/usr/bin/env bash
# Сменить пароль журнала броней. Все, кто вошёл со старым паролем, будут разлогинены.
set -e
read -rsp "Новый пароль журнала броней (не короче 8 символов): " P; echo
[ ${#P} -ge 8 ] || { echo "Слишком короткий"; exit 1; }
sed -i '/^ADMIN_PASSWORD=/d' /opt/berlin-site/.env
printf 'ADMIN_PASSWORD=%s\n' "$P" >> /opt/berlin-site/.env
systemctl restart berlin-site
echo "Пароль изменён"
PWD
chmod +x /usr/local/bin/berlin-password

cat > /usr/local/bin/berlin-user <<'USR'
#!/usr/bin/env bash
# Сотрудники журнала броней: berlin-user list | add <логин> <Имя> | passwd <логин> | del <логин>
exec runuser -u berlin -- /usr/bin/node /opt/berlin-site/scripts/users.js "$@"
USR
chmod +x /usr/local/bin/berlin-user

cat > /usr/local/bin/berlin-iiko-reports <<'REP'
#!/usr/bin/env bash
# Доступ сайта к отчётам iiko (кабинет владельца): логин и пароль сотрудника «Сайт Отчёты».
# Пароль не сохраняется — в .env записывается только его SHA-1 (так требует iiko).
set -e
ENVF=/opt/berlin-site/.env
read -rp "Логин сотрудника iiko для отчётов (например site_reports): " L
read -rsp "Пароль этого сотрудника (символы не видны): " P; echo
[ -n "$L" ] && [ -n "$P" ] || { echo "Логин и пароль обязательны"; exit 1; }
H=$(printf '%s' "$P" | sha1sum | cut -d' ' -f1); unset P
sed -i '/^IIKO_SERVER_URL=/d;/^IIKO_SERVER_LOGIN=/d;/^IIKO_SERVER_PASS_SHA1=/d' "$ENVF"
printf 'IIKO_SERVER_URL=https://berlin.iiko.it\nIIKO_SERVER_LOGIN=%s\nIIKO_SERVER_PASS_SHA1=%s\n' "$L" "$H" >> "$ENVF"
systemctl restart berlin-site
echo "Сохранено. Проверяю доступ к отчётам…"
runuser -u berlin -- /usr/bin/node /opt/berlin-site/scripts/iiko-reports-check.js
REP
chmod +x /usr/local/bin/berlin-iiko-reports

cat > /usr/local/bin/berlin-sagi <<'SAGI'
#!/usr/bin/env bash
# Подключение бонусной программы Sagi (личный кабинет гостя на сайте).
set -e
ENVF=/opt/berlin-site/.env
echo "Какой сервер Sagi подключить?  1 — тестовый (test.sagibonus.com)   2 — рабочий (gateway.sagibonus.com)"
read -rp "Введите 1 или 2: " E
case "$E" in 2) U=https://gateway.sagibonus.com ;; *) U=https://test.sagibonus.com ;; esac
read -rp "Логин бизнес-кабинета Sagi (телефон, например +77071234567): " L
read -rsp "Пароль бизнес-кабинета (символы не видны): " P; echo
[ -n "$L" ] && [ -n "$P" ] || { echo "Логин и пароль обязательны"; exit 1; }
case "$P" in *[$'\n\r']*) echo "Пароль с переносом строки не подходит"; exit 1 ;; esac
sed -i '/^SAGI_URL=/d;/^SAGI_LOGIN=/d;/^SAGI_PASSWORD=/d' "$ENVF"
printf 'SAGI_URL=%s\nSAGI_LOGIN=%s\nSAGI_PASSWORD=%s\n' "$U" "$L" "$P" >> "$ENVF"; unset P
chmod 600 "$ENVF"; chown berlin:berlin "$ENVF" 2>/dev/null || true
rm -f /opt/berlin-site/data/sagi-token.json
systemctl restart berlin-site
echo "Сохранено. Проверяю вход…"
runuser -u berlin -- /usr/bin/node /opt/berlin-site/scripts/sagi-check.js "$@"
SAGI
chmod +x /usr/local/bin/berlin-sagi
cat > /usr/local/bin/berlin-iiko-tables <<'IKT'
#!/usr/bin/env bash
runuser -u berlin -- /usr/bin/node /opt/berlin-site/scripts/iiko-tables-check.js "$@"
IKT
chmod +x /usr/local/bin/berlin-iiko-tables
cat > /usr/local/bin/berlin-ai <<'AIK'
#!/usr/bin/env bash
# AI-помощник в кабинете владельца: ключ Anthropic API (console.anthropic.com → API Keys).
set -e
ENVF=/opt/berlin-site/.env
read -rsp "Ключ Anthropic API (начинается с sk-ant-, символы не видны): " K; echo
case "$K" in sk-ant-*) ;; *) echo "Это не похоже на ключ Anthropic (должен начинаться с sk-ant-)"; exit 1 ;; esac
sed -i '/^ANTHROPIC_API_KEY=/d' "$ENVF"
printf 'ANTHROPIC_API_KEY=%s\n' "$K" >> "$ENVF"; unset K
chmod 600 "$ENVF"; chown berlin:berlin "$ENVF" 2>/dev/null || true
systemctl restart berlin-site
echo "Сохранено. Проверяю ключ…"
runuser -u berlin -- /usr/bin/node /opt/berlin-site/scripts/ai-check.js
AIK
chmod +x /usr/local/bin/berlin-ai
cat > /usr/local/bin/berlin-sagi-check <<'SAGC'
#!/usr/bin/env bash
runuser -u berlin -- /usr/bin/node /opt/berlin-site/scripts/sagi-check.js "$@"
SAGC
chmod +x /usr/local/bin/berlin-sagi-check

# Резервная копия броней каждый день, хранится 90 дней
mkdir -p /var/backups/berlin && chmod 700 /var/backups/berlin
cat > /etc/cron.daily/berlin-backup <<'BAK'
#!/bin/sh
SRC=/opt/berlin-site/data/bookings.jsonl
[ -f "$SRC" ] && cp "$SRC" "/var/backups/berlin/bookings-$(date +%F).jsonl"
find /var/backups/berlin -name 'bookings-*.jsonl' -mtime +90 -delete
# заявки старше 12 месяцев удаляются (см. /privacy.html)
[ -f "$SRC" ] && /usr/bin/node -e '
const fs=require("fs"),f=process.argv[1],lim=Date.now()-365*864e5;
const keep=fs.readFileSync(f,"utf8").split("\n").filter(l=>{if(!l.trim())return false;try{return Date.parse(JSON.parse(l).createdAt)>=lim}catch{return true}});
fs.writeFileSync(f,keep.length?keep.join("\n")+"\n":"");' "$SRC"
BAK
chmod 755 /etc/cron.daily/berlin-backup

if [ "$UPDATE" = 0 ]; then
echo "== 6/6 Защита: открыты только SSH, HTTP и HTTPS"
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
fi

sleep 3
echo
echo "================ ГОТОВО ================"
curl -s http://127.0.0.1:3000/api/health || echo "Сайт не ответил — пришлите вывод: journalctl -u berlin-site -n 50"
echo
echo "Обновить сайт после изменений в GitHub: berlin-update"
echo "Журнал броней: https://$DOMAIN/admin.html   Сотрудники: berlin-user list | add | passwd | del"
if [ "${SHOW_PASS:-0}" = 1 ]; then echo; echo "Пароль журнала броней: $NEW_ADMIN_PASS  (запишите его, в чат не отправляйте)"; fi
