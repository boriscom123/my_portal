-- О каком состоянии покупки автору уже написали в Telegram.
-- Пусто или не совпало со status — сообщение ещё не ушло.
ALTER TABLE purchases ADD COLUMN notified_status text;

-- О старых покупках автор уже знает.
UPDATE purchases SET notified_status = status WHERE status IN ('paid', 'refunded');
