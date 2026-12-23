-- Свои темы агента роликов: про автора и про товары витрины.
--
-- В новости факты даёт источник, а о самом авторе модели взять их неоткуда:
-- без записанных фактов она их выдумает. Поэтому тема — это заголовок и факты,
-- и в ролик она идёт только после одобрения автором.
-- Читается из src/services/agent-topics.js.
CREATE TABLE agent_own_topics (
  id         bigserial PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('about', 'product')),
  title      text NOT NULL UNIQUE,
  facts      text NOT NULL,
  -- Куда зовёт ролик про товар: адрес товара витрины.
  product_slug text,
  -- proposed — ждёт одобрения; approved — в очереди; used — ролик уже собран.
  state      text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed', 'approved', 'used')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'about' OR product_slug IS NOT NULL)
);

-- О чём взятая тема. От этого зависят сценарий, ссылка и площадки.
ALTER TABLE agent_topics ADD COLUMN kind text NOT NULL DEFAULT 'news'
  CHECK (kind IN ('news', 'about', 'product'));
-- Ссылка для зрителя. У новости это её адрес, у своей темы адрес служебный.
ALTER TABLE agent_topics ADD COLUMN link text;
