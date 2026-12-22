// Маршруты витрины: список, товар, материал, файлы, покупка и приёмник ЮKassa.
// Подключается в src/app.js без префикса: здесь и страницы, и JSON.
import { Router } from 'express';
import { PublicError } from '../middleware/errors.js';
import { requireAdmin, requireUser } from '../middleware/guards.js';
import { offerPage, productPage, readPage, shopPage } from '../views/shop.js';
import {
  canBuy,
  checkPurchase,
  getProduct,
  handleNotification,
  hasAccess,
  listProducts,
  productFile,
  readContent,
  refreshShopOpen,
  sellerReady,
  setProductState,
  startPurchase
} from '../services/shop.js';

export function shopRoutes(config, pool, fetchImpl) {
  const router = Router();
  if (pool) {
    refreshShopOpen(pool, config).catch((error) =>
      console.error('Состояние витрины не прочитано:', error.message)
    );
  }

  // Роль берём из базы, а не из сессии: от неё зависит доступ к платному.
  async function viewer(req) {
    if (!req.user) return null;
    const { rows } = await pool.query('SELECT id, display_name, role FROM users WHERE id = $1', [
      req.user.id
    ]);
    return rows.length
      ? { id: rows[0].id, displayName: rows[0].display_name, role: rows[0].role }
      : null;
  }

  async function productFor(req, user) {
    const product = await getProduct(pool, config, req.params.slug, {
      includeHidden: user?.role === 'admin'
    });
    if (product) return product;
    // Купленное открывается и после того, как товар убрали с витрины.
    const hidden = await getProduct(pool, config, req.params.slug, { includeHidden: true });
    if (hidden && hidden.price > 0 && (await hasAccess(pool, hidden, user))) return hidden;
    throw new PublicError('Не найдено', 404);
  }

  async function opened(req) {
    const user = await viewer(req);
    const product = await productFor(req, user);
    if (!(await hasAccess(pool, product, user))) {
      throw new PublicError('Материал откроется после покупки', 403);
    }
    return { user, product };
  }

  router.get('/shop', async (req, res) => {
    const user = await viewer(req);
    const products = await listProducts(pool, config, { includeHidden: user?.role === 'admin' });
    // Пока витрина закрыта, для посетителя её нет вовсе.
    if (!products.length && user?.role !== 'admin') throw new PublicError('Не найдено', 404);
    res.type('html').send(shopPage({ config, user, products }));
  });

  router.get('/offer', async (req, res) => {
    const user = await viewer(req);
    if (user?.role !== 'admin' && !(config.shop?.open && sellerReady(config))) {
      throw new PublicError('Не найдено', 404);
    }
    res.type('html').send(offerPage({ config, user }));
  });

  router.get('/shop/:slug', async (req, res) => {
    const user = await viewer(req);
    const product = await productFor(req, user);
    let purchase = null;
    if (req.query.purchase) {
      // Сбой проверки не прячет страницу: итог придёт и уведомлением.
      purchase = await checkPurchase(
        pool,
        config,
        { purchaseId: req.query.purchase, slug: product.slug, user },
        fetchImpl
      ).catch(() => 'pending');
    }
    res.set('Cache-Control', 'private, no-store');
    res.type('html').send(
      productPage({
        config,
        user,
        product,
        purchase,
        owned: await hasAccess(pool, product, user),
        buyable: canBuy(config, product, user)
      })
    );
  });

  router.get('/shop/:slug/read', async (req, res) => {
    const { user, product } = await opened(req);
    res.set('Cache-Control', 'private, no-store');
    res
      .type('html')
      .send(readPage({ config, user, product, content: await readContent(config, product) }));
  });

  router.get('/shop/:slug/file/:name', async (req, res) => {
    const { product } = await opened(req);
    const file = productFile(config, product, req.params.name);
    if (!file) throw new PublicError('Не найдено', 404);
    res.set('Cache-Control', 'private, no-store');
    await new Promise((resolve, reject) =>
      res.download(file, req.params.name, { cacheControl: false }, (error) =>
        error && !res.headersSent ? reject(error) : resolve()
      )
    );
  });

  router.post('/api/shop/yookassa', async (req, res) => {
    // Ошибка уходит наверх и даёт 500: тогда ЮKassa повторит уведомление.
    await handleNotification(pool, config, req.body, fetchImpl);
    res.json({ ok: true });
  });

  router.post('/api/shop/:slug/buy', requireUser, async (req, res) => {
    const user = await viewer(req);
    if (!user) throw new PublicError('Нужно войти', 401);
    const product = await productFor(req, user);
    const url = await startPurchase(
      pool,
      config,
      { product, user, email: req.body?.email, agreed: req.body?.agreed },
      fetchImpl
    );
    res.json({ url });
  });

  router.post('/api/shop/:slug/state', requireAdmin, async (req, res) => {
    await setProductState(pool, config, req.params.slug, req.body?.status);
    res.json({ ok: true });
  });

  return router;
}
