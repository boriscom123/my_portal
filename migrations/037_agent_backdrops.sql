-- Свой фон ролика агента: фото и видео автора вместо градиента.
--
-- Файлы лежат в каталоге backdrop/ буфера мимо учёта assets: как и фразы, они
-- архив и по сроку не удаляются.
-- Читается из src/services/agent-backdrops.js.
CREATE TABLE agent_backdrops (
  id         bigserial PRIMARY KEY,
  short_id   bigint REFERENCES shorts(id) ON DELETE SET NULL,
  -- Порядок кадров — порядок сообщений: альбом приходит вразнобой.
  message_id bigint NOT NULL,
  album      text,
  kind       text NOT NULL CHECK (kind IN ('photo', 'video')),
  file_id    text NOT NULL,
  -- Готовый вертикальный кадр; пусто, пока ролик с ним не собирали.
  path       text,
  -- new — прислан, ждёт «Собрать»; used — в ролике; old — заменён, лежит в архиве.
  state      text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'used', 'old')),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Telegram повторяет обновления: один кадр дважды не нужен.
  UNIQUE (short_id, message_id)
);

ALTER TABLE agent_drafts DROP CONSTRAINT agent_drafts_state_check;
ALTER TABLE agent_drafts ADD CONSTRAINT agent_drafts_state_check CHECK (state IN
  ('rendering', 'awaiting', 'voice_wait', 'film_wait', 'backdrop_wait', 'redo_wait',
   'published', 'rejected', 'failed'));
