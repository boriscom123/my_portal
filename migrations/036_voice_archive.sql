-- Архив голоса автора: записи целиком и фразы из них.
--
-- Автор диктует ролики и хочет брать удачные фразы повторно. Файлы лежат в
-- каталоге voice/ буфера, но в учёт assets не попадают: уборка удаляет по нему,
-- а у архива срока нет.
-- Читается из src/services/voice-archive.js.
CREATE TABLE voice_recordings (
  id         bigserial PRIMARY KEY,
  -- Номер файла в Telegram: пересборка ролика не заводит вторую копию записи.
  file_id    text NOT NULL UNIQUE,
  short_id   bigint REFERENCES shorts(id) ON DELETE SET NULL,
  path       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE voice_phrases (
  id           bigserial PRIMARY KEY,
  recording_id bigint NOT NULL REFERENCES voice_recordings(id) ON DELETE CASCADE,
  position     integer NOT NULL,
  text         text NOT NULL,
  duration_ms  integer NOT NULL,
  path         text NOT NULL,
  -- Концовка, которую бот подставляет сам: призыв подписаться или забрать чек-лист.
  ending       text CHECK (ending IN ('subscribe', 'checklist')),
  UNIQUE (recording_id, position)
);
-- Концовка каждого вида одна: новая отметка сменяет прежнюю.
CREATE UNIQUE INDEX voice_phrases_ending_idx ON voice_phrases (ending) WHERE ending IS NOT NULL;
