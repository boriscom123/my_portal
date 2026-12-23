-- Ролики, которые записывает сам автор: сначала приходит сценарий, видео — потом.
-- Читается из src/services/shorts-agent.js.
ALTER TABLE agent_drafts ADD COLUMN by_author boolean NOT NULL DEFAULT false;

-- script — сценарий у автора, ждёт записи.
ALTER TABLE agent_drafts DROP CONSTRAINT agent_drafts_state_check;
ALTER TABLE agent_drafts ADD CONSTRAINT agent_drafts_state_check CHECK (state IN
  ('rendering', 'script', 'awaiting', 'voice_wait', 'film_wait', 'backdrop_wait', 'redo_wait',
   'published', 'rejected', 'failed'));

-- Подписчики Instagram по дням отчёта: прошлые значения площадка не отдаёт.
-- Пишется из src/jobs/instagram-report.js.
CREATE TABLE instagram_followers (
  day       date PRIMARY KEY,
  followers int NOT NULL
);
