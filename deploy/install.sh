#!/usr/bin/env bash
# Сайт «Ваш почерк»: встановлення або оновлення на сервері (Ubuntu, під root).
#
#   bash install.sh            (скрипт сам завантажує код з GitHub)
#
# /opt/bots/studingwrite  — код (app/), налаштування (.env)
# /opt/bots/proxy         — спільний HTTPS (Caddy на 80/443) для всіх сайтів на сервері
# Почерки клієнтів — у томі Docker studingwrite_data; щодня о 04:50 копія в /opt/backups/studingwrite/.
# Повторний запуск оновлює код, налаштування й дані зберігаються.
set -euo pipefail

REPO="${REPO:-k1s1l/studywrite_demo}"
BRANCH="${1:-main}"
NAME=studingwrite
DIR="/opt/bots/$NAME"
PROXY=/opt/bots/proxy
TOKEN_FILE="/opt/bots/.github-token-$NAME"
[ "$(id -u)" = 0 ] || { echo "Запустіть під root" >&2; exit 1; }

echo "== 1/6 Docker, curl, rsync, cron =="
if ! command -v docker >/dev/null 2>&1; then curl -fsSL https://get.docker.com | sh; fi
apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl rsync cron >/dev/null
systemctl enable --now cron >/dev/null 2>&1 || true
mkdir -p /opt/bots "$DIR"

echo "== 2/6 Код з GitHub ($REPO, $BRANCH) =="
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
URL="https://api.github.com/repos/$REPO/tarball/$BRANCH"
# публічний репозиторій завантажується без токена; приватний — з токеном тільки на читання
if ! curl -fsSL -H "Accept: application/vnd.github+json" "$URL" -o "$TMP/src.tgz" 2>/dev/null; then
  if [ ! -s "$TOKEN_FILE" ]; then
    echo "Репозиторій приватний. Потрібен токен GitHub тільки на читання цього репозиторію:"
    echo "GitHub -> Settings -> Developer settings -> Fine-grained tokens -> Repository access: $REPO -> Contents: Read-only"
    read -rsp "Токен (вводиться тут, на екрані не видно): " T; echo
    (umask 077; printf '%s' "$T" > "$TOKEN_FILE")
  fi
  curl -fsSL -H "Authorization: Bearer $(cat "$TOKEN_FILE")" -H "Accept: application/vnd.github+json" "$URL" -o "$TMP/src.tgz"
fi
tar -xzf "$TMP/src.tgz" -C "$TMP" && rm -f "$TMP/src.tgz"
SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -n1)"
[ -f "$SRC/docker-compose.yml" ] || { echo "У завантаженому коді немає docker-compose.yml" >&2; exit 1; }
rm -rf "$DIR/app.new"; cp -a "$SRC" "$DIR/app.new"; rm -rf "$DIR/app"; mv "$DIR/app.new" "$DIR/app"

echo "== 3/6 Адреса сайту =="
cd "$DIR"
if [ ! -f .env ]; then
  IP="$(hostname -I | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | head -n1)"
  DEFAULT_DOMAIN="pocherk.$(echo "$IP" | tr . -).sslip.io"
  read -rp "Адреса сайту [$DEFAULT_DOMAIN] (або свій домен): " DOMAIN
  DOMAIN="${DOMAIN:-$DEFAULT_DOMAIN}"
  (umask 077; printf 'DOMAIN=%s\n' "$DOMAIN" > .env)
fi
DOMAIN="$(grep -E '^DOMAIN=' .env | cut -d= -f2-)"

echo "== 4/6 Спільний HTTPS (Caddy) =="
docker network inspect web >/dev/null 2>&1 || docker network create web >/dev/null
mkdir -p "$PROXY/sites"
install -m 0644 "$DIR/app/deploy/proxy/compose.yaml" "$PROXY/compose.yaml"
install -m 0644 "$DIR/app/deploy/proxy/Caddyfile" "$PROXY/Caddyfile"
cat > "$PROXY/sites/$NAME.caddy" <<CADDY
$DOMAIN {
	encode gzip
	request_body {
		max_size 50MB
	}
	reverse_proxy $NAME:3000
}
CADDY
if ! docker compose -p proxy -f "$PROXY/compose.yaml" ps --status running 2>/dev/null | grep -q caddy; then
  if ss -ltnH '( sport = :80 or sport = :443 )' | grep -q .; then
    echo "Порти 80/443 вже зайняті іншою програмою — спільний Caddy не може стартувати." >&2
    ss -ltnp '( sport = :80 or sport = :443 )' >&2
    exit 1
  fi
fi

echo "== 5/6 Збірка і запуск сайту (перший раз кілька хвилин) =="
docker compose -p "$NAME" -f "$DIR/app/docker-compose.yml" up -d --build --remove-orphans
docker compose -p proxy -f "$PROXY/compose.yaml" up -d
docker compose -p proxy -f "$PROXY/compose.yaml" exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true

echo "== 6/6 Щоденна копія почерків (04:50) =="
install -m 0755 "$DIR/app/deploy/backup.sh" "$DIR/backup.sh"
( crontab -l 2>/dev/null | grep -v "$DIR/backup.sh" ; echo "50 4 * * * $DIR/backup.sh >> /var/log/$NAME-backup.log 2>&1" ) | crontab -

sleep 10
docker compose -p "$NAME" -f "$DIR/app/docker-compose.yml" ps
docker compose -p "$NAME" -f "$DIR/app/docker-compose.yml" logs --tail=10 app
echo
echo "Готово. Сайт: https://$DOMAIN  (сертифікат HTTPS з'являється за хвилину після першого запуску)"
echo "Логи:      docker compose -p $NAME -f $DIR/app/docker-compose.yml logs -f app"
echo "Оновити:   REPO=$REPO bash $DIR/app/deploy/install.sh"
