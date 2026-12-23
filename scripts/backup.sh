#!/usr/bin/env bash
# Резервная копия портала: база, настройки, материалы витрины, голос и кадры автора.
#
#   scripts/backup.sh         сделать копию и отправить на Яндекс Диск
#   scripts/backup.sh check   забрать последнюю копию с Диска и проверить,
#                             что она раскрывается и база из неё поднимается
#
# Запускается из cron каждую ночь. Молчит, когда всё хорошо; о сбое пишет в Telegram.
# Как восстановить портал из копии — docs/backup.md.
set -Eeuo pipefail
umask 077

ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
PASSWORD_FILE="${BACKUP_PASSWORD_FILE:-$HOME/.config/portal-backup/password}"
PG_CONTAINER="${BACKUP_PG_CONTAINER:-shared-postgres-1}"
PRODUCTS="${BACKUP_PRODUCTS:-$HOME/products}"
CHECK_DB=portal_backup_check
cd "$ROOT"
DB_NAME="$(grep -E '^DB_NAME=' .env | cut -d= -f2- | tr -d "\"'\r")"

WORK="$(mktemp -d)"
STEP="подготовка"
CHECKING=""
finish() {
  local code=$?
  [ -z "$CHECKING" ] || pg "dropdb -U \"\$POSTGRES_USER\" --if-exists $CHECK_DB" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  if [ "$code" -ne 0 ]; then
    echo "Сбой на шаге: $STEP" >&2
    "$ROOT/scripts/tg-send.sh" "⚠️ Резервная копия портала не удалась. Шаг: $STEP. Журнал: ~/.local/state/portal-backup.log" || true
  fi
}
trap finish EXIT

pg() { docker exec -i "$PG_CONTAINER" sh -c "$1"; }
api() { docker compose exec -T api "$@"; }
secret() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$PASSWORD_FILE" "$@"; }

[ -s "$PASSWORD_FILE" ] || { STEP="нет файла с паролем $PASSWORD_FILE"; exit 1; }

if [ "${1:-}" = check ]; then
  STEP="скачивание копии с Диска"
  api node src/backup-disk.js get > "$WORK/copy.gpg"
  STEP="расшифровка"
  secret --decrypt "$WORK/copy.gpg" | tar -x -C "$WORK"
  STEP="состав копии"
  for part in portal.dump env products.tar media.tar; do
    [ -s "$WORK/$part" ] || { STEP="в копии нет $part"; exit 1; }
  done
  tar -tf "$WORK/products.tar" > /dev/null
  tar -tf "$WORK/media.tar" > /dev/null
  STEP="восстановление базы"
  CHECKING=1
  pg "dropdb -U \"\$POSTGRES_USER\" --if-exists $CHECK_DB && createdb -U \"\$POSTGRES_USER\" $CHECK_DB"
  pg "pg_restore -U \"\$POSTGRES_USER\" -d $CHECK_DB --no-owner --exit-on-error" < "$WORK/portal.dump"
  COUNTS="SELECT string_agg(name || '=' || n, ' ' ORDER BY name) FROM (
    SELECT 'users' name, count(*) n FROM users UNION ALL SELECT 'lessons', count(*) FROM lessons
    UNION ALL SELECT 'shorts', count(*) FROM shorts UNION ALL SELECT 'news', count(*) FROM news
    UNION ALL SELECT 'purchases', count(*) FROM purchases
    UNION ALL SELECT 'voice_phrases', count(*) FROM voice_phrases) t"
  echo "в копии:  $(pg "psql -U \"\$POSTGRES_USER\" -d $CHECK_DB -At" <<< "$COUNTS")"
  echo "в работе: $(pg "psql -U \"\$POSTGRES_USER\" -d $DB_NAME -At" <<< "$COUNTS")"
  echo "файлов: материалов $(tar -tf "$WORK/products.tar" | grep -vc '/$'), голоса и кадров $(tar -tf "$WORK/media.tar" | grep -vc '/$')"
  echo "Копия рабочая"
  exit 0
fi

NAME="portal-$(date +%Y-%m-%d-%H%M).tar.gpg"
STEP="выгрузка базы"
pg "pg_dump -U \"\$POSTGRES_USER\" -Fc $DB_NAME" > "$WORK/portal.dump"
STEP="настройки"
cp .env "$WORK/env"
STEP="материалы витрины"
tar -C "$PRODUCTS" -cf "$WORK/products.tar" .
STEP="голос и кадры автора"
# Каталога кадров может ещё не быть: он появляется с первым «Своим фоном».
api sh -c 'cd /app/media && mkdir -p voice backdrop && tar -cf - voice backdrop' > "$WORK/media.tar"
STEP="шифрование"
tar -C "$WORK" -cf - portal.dump env products.tar media.tar |
  secret --symmetric --cipher-algo AES256 --output "$WORK/$NAME"
STEP="отправка на Яндекс Диск"
api node src/backup-disk.js put "$NAME" < "$WORK/$NAME"
echo "$(date '+%F %T') $NAME $(du -h "$WORK/$NAME" | cut -f1)"
