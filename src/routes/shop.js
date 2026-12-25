// Маршруты витрины: список, товар, материал, файлы, покупка и приёмник ЮKassa.
// Подключается в src/app.js без префикса: здесь и страницы, и JSON.
import { Router } from 'express';
import { PublicError } from '../middleware/errors.js';
import { requireAdmin, requireUser } from '../middleware/guards.js';
import { offerPage, productPage, materialsPage, readPage, shopPage } from '../views/shop.js';
import {
  canBuy,
  checkPurchase,
  getProduct,
  handleNotification,
  hasAccess,
  listProducts,
  refreshShopOpen,
  sellerReady,
  setProductState,
  startPurchase
} from '../services/shop.js';
import { announceQuietly } from '../services/shop-notices.js';
import {
  doneSteps,
  kitCommand,
  kitFile,
  listMaterials,
  markStep,
  readMaterial
} from '../services/materials.js';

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
      // Без await: покупатель не ждёт, пока Telegram ответит автору.
      if (purchase === 'paid') announceQuietly(pool, config, fetchImpl);
    }
    const owned = await hasAccess(pool, product, user);
    // Оплатил — сразу к материалу, без лишнего нажатия.
    if (purchase === 'paid' && owned) {
      res.redirect(303, `/shop/${product.slug}/read?paid=1`);
      return;
    }
    res.set('Cache-Control', 'private, no-store');
    res.type('html').send(
      productPage({
        config,
        user,
        product,
        purchase,
        owned,
        buyable: canBuy(config, product, user)
      })
    );
  });

  router.get('/shop/:slug/read', async (req, res) => {
    const { user, product } = await opened(req);
    res.set('Cache-Control', 'private, no-store');
    res.type('html').send(
      readPage({
        config,
        user,
        product,
        material: await readMaterial(config, product),
        done: await doneSteps(pool, product.slug, user),
        paid: req.query.paid === '1'
      })
    );
  });

  router.get('/materials', async (req, res) => {
    const user = await viewer(req);
    if (!user) {
      res.redirect('/login?next=/materials');
      return;
    }
    res.set('Cache-Control', 'private, no-store');
    res
      .type('html')
      .send(materialsPage({ config, user, materials: await listMaterials(pool, config, user) }));
  });

  // Сюда приходит curl с сервера покупателя: куки у него нет, право — в ссылке.
  router.get('/kit/:token', async (req, res) => {
    const file = await kitFile(pool, config, req.params.token);
    if (!file) throw new PublicError('Не найдено', 404);
    res.set('Cache-Control', 'private, no-store');
    await new Promise((resolve, reject) =>
      res.sendFile(file, { cacheControl: false }, (error) =>
        error && !res.headersSent ? reject(error) : resolve()
      )
    );
  });

  router.post('/api/shop/:slug/kit', async (req, res) => {
    const { user, product } = await opened(req);
    res.json({ command: kitCommand(config, product, user) });
  });

  router.post('/api/shop/:slug/step', requireUser, async (req, res) => {
    const { user, product } = await opened(req);
    await markStep(pool, config, {
      product,
      user,
      step: Number(req.body?.step),
      done: req.body?.done
    });
    res.json({ ok: true });
  });

  router.post('/api/shop/yookassa', async (req, res) => {
    // Ошибка уходит наверх и даёт 500: тогда ЮKassa повторит уведомление.
    await handleNotification(pool, config, req.body, fetchImpl);
    announceQuietly(pool, config, fetchImpl);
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
