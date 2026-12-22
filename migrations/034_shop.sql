-- Витрина: состояние товаров и покупки.
--
-- Сами товары (тексты, файлы, цена) лежат каталогом вне репозитория: он
-- открытый, и платный материал в нём был бы бесплатным. В базе — только то, что
-- меняется на ходу: открыт ли товар и кто его купил.
-- Читается из src/services/shop.js.
CREATE TABLE product_states (
  slug       text PRIMARY KEY,
  status     text NOT NULL CHECK (status IN ('hidden', 'soon', 'on_sale')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE purchases (
  -- Он же ключ повтора у ЮKassa: повторный запрос не создаст второй платёж.
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Аккаунт можно удалить, а запись о деньгах остаётся.
  user_id      bigint REFERENCES users(id) ON DELETE SET NULL,
  product_slug text NOT NULL,
  -- Цена на момент покупки: потом она может измениться.
  amount       numeric(12, 2) NOT NULL CHECK (amount > 0),
  currency     text NOT NULL DEFAULT 'RUB',
  email        text NOT NULL,
  provider     text NOT NULL DEFAULT 'yookassa',
  payment_id   text UNIQUE,
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'paid', 'canceled', 'refunded')),
  -- Оплачено в тестовом режиме, настоящих денег не было.
  is_test      boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  paid_at      timestamptz
);
CREATE INDEX purchases_user_idx ON purchases (user_id, product_slug);
