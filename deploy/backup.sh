#!/usr/bin/env bash
# Щоденна копія почерків: дзеркало тому studingwrite_data у /opt/backups/studingwrite/data
# (видалені файли теж лишаються в копії) + архів раз на тиждень, архіви старші 60 днів видаляються.
set -uo pipefail
NAME=studingwrite
OUT="/opt/backups/$NAME"
mkdir -p "$OUT/data"
chmod 700 /opt/backups "$OUT"
VOL="$(docker volume inspect -f '{{.Mountpoint}}' "${NAME}_data" 2>/dev/null)"
if [ -z "$VOL" ] || [ ! -d "$VOL" ]; then
  echo "$(date '+%F %T') $NAME: том даних не знайдено" >&2
  exit 1
fi
rsync -a "$VOL"/ "$OUT/data"/ && echo "$(date '+%F %T') $NAME: копія оновлена ($(du -sh "$OUT/data" | cut -f1))"
if [ "$(date +%u)" = 7 ]; then
  tar -czf "$OUT/$NAME-$(date +%F).tar.gz" -C "$OUT" data && chmod 600 "$OUT/$NAME-$(date +%F).tar.gz"
fi
find "$OUT" -maxdepth 1 -name "$NAME-*.tar.gz" -mtime +60 -delete
