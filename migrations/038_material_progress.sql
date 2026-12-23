-- Отметки «Сделано» у шагов материала: человек возвращается туда, где остановился.
-- Читается из src/services/materials.js.
CREATE TABLE material_progress (
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_slug text NOT NULL,
  step         int NOT NULL CHECK (step > 0),
  done_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_slug, step)
);
