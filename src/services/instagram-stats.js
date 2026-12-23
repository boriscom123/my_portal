// Статистика Instagram: цифры площадки по каждому ролику и сравнение подач.
//
// Задача — ответить, что лучше держит зрителя: автор в кадре, его голос за
// кадром или синтезатор. Площадка хранит цифры сама, поэтому у нас их копии нет.
// Вызывается из src/jobs/instagram-report.js.
const GRAPH_URL = 'https://graph.instagram.com/v23.0';
const METRICS = 'views,reach,saved,shares,ig_reels_avg_watch_time,reels_skip_rate';

const VARIANTS = {
  film: '🎥 Вы в кадре',
  backdrop: '🖼 Ваш голос и ваши кадры',
  author: '🎙 Ваш голос, обычный фон',
  synth: '🤖 Агент сам',
  manual: '📱 Выложенные вручную'
};
// С меньшим числом роликов разница между подачами может быть случайной.
const ENOUGH = 5;
const WEEK_MS = 7 * 24 * 3600 * 1000;

async function ask(path, token, fetchImpl) {
  const url = new URL(`${GRAPH_URL}/${path}`);
  url.searchParams.set('access_token', token);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error) {
    throw new Error(`Instagram не отдал статистику: ${body.error?.message ?? response.status}`);
  }
  return body;
}

/** Последние ролики с цифрами. Ролик без статистики пропускаем: остальные важнее. */
export async function fetchReels(token, fetchImpl = fetch) {
  const { data = [] } = await ask(
    'me/media?limit=60&fields=id,permalink,timestamp,caption,media_product_type',
    token,
    fetchImpl
  );
  const reels = [];
  for (const item of data.filter((media) => media.media_product_type === 'REELS')) {
    try {
      const { data: insights } = await ask(`${item.id}/insights?metric=${METRICS}`, token, fetchImpl);
      const value = (name) =>
        Number(insights.find((row) => row.name === name)?.values?.[0]?.value ?? 0);
      reels.push({
        id: item.id,
        url: item.permalink,
        title: String(item.caption ?? '').split('\n')[0].slice(0, 80) || 'Без подписи',
        at: new Date(item.timestamp),
        views: value('views'),
        saved: value('saved'),
        shares: value('shares'),
        watchSeconds: value('ig_reels_avg_watch_time') / 1000,
        skipRate: value('reels_skip_rate')
      });
    } catch (error) {
      console.error(`Статистика ролика ${item.id}:`, error.message);
    }
  }
  return reels;
}

export async function fetchFollowers(token, fetchImpl = fetch) {
  return Number((await ask('me?fields=followers_count', token, fetchImpl)).followers_count ?? 0);
}

/** Как сделан каждый ролик портала: номер на площадке → подача. */
export async function reelVariants(pool) {
  const { rows } = await pool.query(
    `SELECT p.external_id, d.voice,
            EXISTS (SELECT 1 FROM agent_backdrops b WHERE b.short_id = d.short_id AND b.state = 'used') AS own
       FROM publications p JOIN agent_drafts d ON d.short_id = p.short_id
      WHERE p.platform = 'instagram' AND p.external_id IS NOT NULL`
  );
  return new Map(
    rows.map((row) => [row.external_id, row.voice === 'author' && row.own ? 'backdrop' : row.voice])
  );
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const reelLine = (reel) =>
  `«${reel.title}»: сразу пролистали ${Math.round(reel.skipRate)}%, смотрят ${Math.round(reel.watchSeconds)} с, просмотров ${reel.views}\n${reel.url}`;

/** Текст отчёта. before — подписчики в прошлом отчёте, если он был. */
export function reportText({ reels, variants, followers, before = null, now = Date.now() }) {
  const change = before === null ? '' : ` (${followers >= before ? '+' : ''}${followers - before} с прошлого отчёта)`;
  const week = reels.filter((reel) => now - reel.at.getTime() <= WEEK_MS);
  const parts = [
    `📊 Instagram за неделю\nПодписчиков: ${followers}${change}. Новых роликов: ${week.length}.`
  ];

  const lines = Object.entries(VARIANTS).flatMap(([name, title]) => {
    const group = reels.filter((reel) => reel.views > 0 && (variants.get(reel.id) ?? 'manual') === name);
    if (!group.length) return [];
    const of = (key) => Math.round(median(group.map((reel) => reel[key])));
    return [
      `${title}, роликов: ${group.length}\nсразу пролистывают ${of('skipRate')}%, смотрят ${of('watchSeconds')} с, просмотров ${of('views')}` +
        (group.length < ENOUGH ? '\nроликов мало, вывод делать рано' : '')
    ];
  });
  if (lines.length) parts.push(`Что лучше держит зрителя (за всё время, середина по роликам):\n\n${lines.join('\n\n')}`);

  // Совсем новый ролик площадка ещё не показала: сравнивать его не с чем.
  const seen = week.filter((reel) => reel.views >= 30).sort((a, b) => a.skipRate - b.skipRate);
  if (seen.length) parts.push(`Лучший за неделю:\n${reelLine(seen[0])}`);
  if (seen.length > 1) parts.push(`Слабый за неделю:\n${reelLine(seen.at(-1))}`);
  return parts.join('\n\n');
}
