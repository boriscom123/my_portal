// Свои темы агента роликов: про автора и про товары.
//
// Задача — хранить одобренные автором темы с фактами и решать, какая следующая.
// Вызывается из src/jobs/agent.js, src/routes/admin.js и страницы настроек.

// Из трёх своих роликов два про автора и один про товар.
const ABOUT_IN_ROW = 2;

const toTopic = (row) => ({
  id: Number(row.id),
  kind: row.kind,
  title: row.title,
  facts: row.facts,
  productSlug: row.product_slug,
  state: row.state
});

/** Все темы: сначала ждущие одобрения, потом очередь, потом использованные. */
export async function listOwnTopics(pool) {
  const { rows } = await pool.query(
    `SELECT * FROM agent_own_topics
      ORDER BY array_position(ARRAY['proposed', 'approved', 'used'], state), id`
  );
  return rows.map(toTopic);
}

/** Добавляет тему. Написанная автором одобрения не ждёт. */
export async function addOwnTopic(pool, { kind, title, facts, productSlug = null }, state = 'approved') {
  const name = String(title ?? '').trim();
  const text = String(facts ?? '').trim();
  if (!['about', 'product'].includes(kind)) throw new Error('Выберите, о чём тема');
  if (!name || name.length > 150) throw new Error('Название темы — от 1 до 150 знаков');
  if (text.length < 40 || text.length > 2000) {
    throw new Error('Факты — от 40 до 2000 знаков: ролик строится только на них');
  }
  if (kind === 'product' && !/^[a-z0-9-]+$/.test(productSlug ?? '')) {
    throw new Error('Для темы о товаре выберите товар витрины');
  }
  const { rows } = await pool.query(
    `INSERT INTO agent_own_topics (kind, title, facts, product_slug, state)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (title) DO NOTHING RETURNING *`,
    [kind, name, text, kind === 'product' ? productSlug : null, state]
  );
  if (!rows.length) throw new Error('Такая тема уже есть');
  return toTopic(rows[0]);
}

/** Ставит тему в очередь: одобряет предложенную или повторяет использованную. */
export async function approveOwnTopic(pool, id) {
  const { rowCount } = await pool.query(
    `UPDATE agent_own_topics SET state = 'approved', updated_at = now() WHERE id = $1`,
    [id]
  );
  return rowCount > 0;
}

export async function removeOwnTopic(pool, id) {
  const { rowCount } = await pool.query('DELETE FROM agent_own_topics WHERE id = $1', [id]);
  return rowCount > 0;
}

export async function markTopicUsed(pool, id) {
  await pool.query(
    `UPDATE agent_own_topics SET state = 'used', updated_at = now() WHERE id = $1`,
    [id]
  );
}

/**
 * Следующая своя тема. Темы о товаре ждут, пока товар виден посетителям:
 * иначе ролик звал бы на страницу «Не найдено».
 */
export async function nextOwnTopic(pool, exceptIds = []) {
  const { rows: ready } = await pool.query(
    `SELECT t.* FROM agent_own_topics t
       LEFT JOIN product_states p ON p.slug = t.product_slug
      WHERE t.state = 'approved' AND NOT (t.id = ANY($1::bigint[]))
        AND (t.kind = 'about' OR p.status IN ('soon', 'on_sale'))
      ORDER BY t.updated_at, t.id`,
    [exceptIds]
  );
  const { rows: last } = await pool.query(
    `SELECT kind FROM agent_topics WHERE kind <> 'news' ORDER BY id DESC LIMIT ${ABOUT_IN_ROW}`
  );
  const productTurn = last.length === ABOUT_IN_ROW && last.every((row) => row.kind === 'about');
  const wanted = productTurn ? 'product' : 'about';
  const row = ready.find((item) => item.kind === wanted) ?? ready[0];
  return row ? toTopic(row) : null;
}

/** Сколько тем про автора ещё в очереди: о последних стоит предупредить. */
export async function aboutTopicsLeft(pool) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM agent_own_topics WHERE state = 'approved' AND kind = 'about'`
  );
  return rows[0].n;
}

/** Тема в том виде, в каком её ждут сценарий и черновик. */
export function asDraftTopic(config, topic) {
  return {
    // Адрес служебный и каждый раз новый: повтор темы разрешён автору.
    url: `own:${topic.id}:${Date.now()}`,
    link: topic.kind === 'product' ? `${config.publicBaseUrl}/shop/${topic.productSlug}` : config.publicBaseUrl,
    kind: topic.kind,
    title: topic.title,
    source: '',
    summary: topic.facts
  };
}
