// Чтение материала на портале: шаги с отметками, свежесть и комплект файлов.
// Вызывается из src/routes/shop.js.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { signShortLived, verifyShortLived } from '../lib/jwt.js';
import { PublicError } from '../middleware/errors.js';
import { getProduct, hasAccess, listProducts, productFile, readContent } from './shop.js';

const KIT_TTL_SECONDS = 3600;
const STEP = /^<h2[^>]*>Шаг (\d+)\.?\s*([^<]*)/;

/** Режет разметку автора по заголовкам: у раздела-шага есть номер. */
export function splitSteps(content) {
  return content.split(/(?=<h2[\s>])/).map((html) => {
    const match = STEP.exec(html);
    return match ? { html, step: Number(match[1]), title: match[2].trim() } : { html };
  });
}

export async function readMaterial(config, product) {
  const file = path.join(config.shop.dir, product.slug, 'content.html');
  const [content, { mtime }] = await Promise.all([readContent(config, product), stat(file)]);
  return { sections: splitSteps(content), updatedAt: mtime };
}

export async function doneSteps(pool, slug, user) {
  if (!user) return new Set();
  const { rows } = await pool.query(
    'SELECT step FROM material_progress WHERE user_id = $1 AND product_slug = $2',
    [user.id, slug]
  );
  return new Set(rows.map((row) => row.step));
}

export async function markStep(pool, config, { product, user, step, done }) {
  const { sections } = await readMaterial(config, product);
  if (!sections.some((section) => section.step === step)) throw new PublicError('Нет такого шага', 404);
  await pool.query(
    done === true
      ? `INSERT INTO material_progress (user_id, product_slug, step) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`
      : 'DELETE FROM material_progress WHERE user_id = $1 AND product_slug = $2 AND step = $3',
    [user.id, product.slug, step]
  );
}

/** Всё, что человеку открыто, с отметками о пройденном. */
export async function listMaterials(pool, config, user) {
  const materials = [];
  for (const product of await listProducts(pool, config, { includeHidden: true })) {
    // Скрытое бесплатное посетителю не показываем, а купленное остаётся всегда.
    const visible = product.price > 0 || product.status !== 'hidden' || user.role === 'admin';
    if (!visible || !(await hasAccess(pool, product, user))) continue;
    const { sections, updatedAt } = await readMaterial(config, product);
    const steps = sections.filter((section) => section.step);
    const done = await doneSteps(pool, product.slug, user);
    materials.push({
      product,
      updatedAt,
      total: steps.length,
      done: steps.filter((section) => done.has(section.step)).length
    });
  }
  return materials;
}

/**
 * Команда, которая ставит комплект сразу на сервер покупателя. Ссылка личная и
 * живёт час: пересланная знакомому, она скоро перестанет работать.
 */
export function kitCommand(config, product, user) {
  const file = product.files[0];
  if (!file) throw new PublicError('У материала нет комплекта', 404);
  const token = signShortLived({ kit: product.slug, buyer: user?.id ?? null }, config.jwtSecret, KIT_TTL_SECONDS);
  return `curl -fsSL '${config.publicBaseUrl}/kit/${token}' | tar xz`;
}

/** Файл по личной ссылке. Право проверяем заново: покупку могли вернуть. */
export async function kitFile(pool, config, token) {
  const pass = verifyShortLived(token, config.jwtSecret);
  const product = pass?.kit ? await getProduct(pool, config, pass.kit, { includeHidden: true }) : null;
  const { rows } = await pool.query('SELECT id, role FROM users WHERE id = $1', [pass?.buyer ?? null]);
  if (!product || !(await hasAccess(pool, product, rows[0] ?? null))) {
    throw new PublicError('Команда устарела: возьмите новую на странице материала', 403);
  }
  return productFile(config, product, product.files[0]?.name);
}
