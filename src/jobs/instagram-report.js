// Отчёт по Instagram автору в личку, по понедельникам.
// Вызывается воркером по имени JOBS.instagramReport.
import { instagramAccess } from '../services/platforms/instagram-auth.js';
import { fetchFollowers, fetchReels, reelVariants, reportText } from '../services/instagram-stats.js';
import { tellAdmin } from '../services/agent-bot.js';

export function makeInstagramReport(config, pool, { fetchImpl = fetch, access = instagramAccess } = {}) {
  return async () => {
    try {
      const account = await access(pool, config, fetchImpl);
      if (!account) return { skipped: 'Instagram не подключён' };
      const followers = await fetchFollowers(account.token, fetchImpl);
      const reels = await fetchReels(account.token, fetchImpl);
      const { rows } = await pool.query(
        `SELECT followers FROM instagram_followers
          WHERE day < (now() AT TIME ZONE 'Europe/Moscow')::date ORDER BY day DESC LIMIT 1`
      );
      const variants = await reelVariants(pool);
      await tellAdmin(
        config,
        reportText({ reels, variants, followers, before: rows[0]?.followers ?? null }).slice(0, 4000),
        fetchImpl
      );
      await pool.query(
        `INSERT INTO instagram_followers (day, followers) VALUES ((now() AT TIME ZONE 'Europe/Moscow')::date, $1)
         ON CONFLICT (day) DO UPDATE SET followers = EXCLUDED.followers`,
        [followers]
      );
      return { reels: reels.length };
    } catch (error) {
      await tellAdmin(config, `📊 Отчёт по Instagram не собрался: ${error.message}`, fetchImpl).catch(() => {});
      throw error;
    }
  };
}
