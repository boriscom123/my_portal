// Маршруты входа. Задача — довести человека от кнопки до куки: проверить, кто
// он, вызвать единую процедуру входа и выдать токен. Зачем здесь так мало
// логики: проверка подписи, обмен кода и правило «один человек — один аккаунт»
// живут в своих модулях, а этот файл — только их склейка и HTTP.
// Подключается в src/app.js по префиксу /api/auth.
import { Router } from 'express';
import { signSession, signShortLived, verifyShortLived } from '../lib/jwt.js';
import { verifyTelegramWidget } from '../lib/telegram-signature.js';
import { googleRedirectUri, buildConsentUrl, fetchGoogleProfile } from '../lib/google-oauth.js';
import {
  CODE_PROVIDERS,
  fetchCodeProfile,
  providerReady,
  startCodeLogin
} from '../lib/code-oauth.js';
import { forgetNewcomer, readNewcomer, rememberNewcomer } from '../lib/newcomer.js';
import { rememberReturnPath, takeReturnPath } from '../lib/return-path.js';
import { resolveIdentity } from '../services/identity.js';
import { telegramLoginUrl } from '../views/login.js';
import { SESSION_COOKIE, parseCookies, sessionCookieOptions } from '../middleware/session.js';
import { PublicError } from '../middleware/errors.js';

// Десять минут на прохождение экрана согласия. Больше не нужно, а долгоживущий
// state — это долгоживущая возможность подсунуть чужой ответ.
const STATE_TTL_SECONDS = 600;

/**
 * Завершает вход: выпускает токен, ставит куку и возвращает его же —
 * телом ответа пользуются мини-приложения, кукой сайт и PWA.
 * Вызывается всеми способами входа этого файла.
 */
function completeLogin(res, { userId, role }, config) {
  const token = signSession({ userId, role }, config.jwtSecret);
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
  return token;
}

// Проверочная строка обязана остаться у нас, а state у VK ограничен по знакам:
// поэтому незаконченный вход лежит в куке, а не внутри state, как у Google.
const FLOW_COOKIE = 'login_flow';
const flowCookie = () => ({ ...sessionCookieOptions(), maxAge: STATE_TTL_SECONDS * 1000 });

export function authRoutes(config, pool, fetchImpl = fetch) {
  const router = Router();

  /**
   * Конец любого входа. Знакомого впускает, незнакомого отправляет на вопрос
   * «Вы здесь впервые?». Возвращает, куда вести человека дальше.
   */
  async function enter(req, res, profile, currentUserId, allowCreate = false) {
    const { adminIdentities } = config;
    let result = await resolveIdentity(pool, {
      ...profile,
      currentUserId: currentUserId ?? null,
      adminIdentities,
      allowCreate
    });
    if (result.unknown) {
      rememberNewcomer(res, config, profile);
      return { next: '/login/new' };
    }
    // Сказал «аккаунт уже есть» и вошёл прежним способом — привязываем новый.
    const waiting = readNewcomer(req, config);
    if (waiting?.attach) {
      const attached = await resolveIdentity(pool, {
        ...waiting.profile,
        currentUserId: result.userId,
        adminIdentities
      });
      // Пока человек входил, этот способ мог занять кто-то другой.
      if (!attached.conflict) result = attached;
    }
    forgetNewcomer(res);
    const token = completeLogin(res, result, config);
    return { token, conflict: result.conflict, next: takeReturnPath(req, res) };
  }

  // «Да, я здесь впервые»: только теперь появляется аккаунт.
  router.post('/new', async (req, res) => {
    const waiting = readNewcomer(req, config);
    if (!waiting) {
      res.redirect(303, '/login');
      return;
    }
    const { next } = await enter(req, res, waiting.profile, null, true);
    res.redirect(303, next);
  });

  // «Нет, у меня уже есть»: ждём входа прежним способом.
  router.post('/new/existing', (req, res) => {
    const waiting = readNewcomer(req, config);
    if (waiting) rememberNewcomer(res, config, waiting.profile, true);
    res.redirect(303, '/login');
  });

  // Передумал привязывать.
  router.post('/new/cancel', (req, res) => {
    forgetNewcomer(res);
    res.redirect(303, '/login');
  });

  for (const name of CODE_PROVIDERS) {
    router.get(`/${name}`, (req, res) => {
      if (!providerReady(config, name)) throw new PublicError('Этот вход пока не настроен', 503);
      rememberReturnPath(req, res, config);
      const { url, state, verifier } = startCodeLogin(config, name);
      const flow = { flow: name, state, verifier, currentUserId: req.user?.id ?? null };
      res.cookie(FLOW_COOKIE, signShortLived(flow, config.jwtSecret, STATE_TTL_SECONDS), flowCookie());
      res.redirect(url);
    });

    router.get(`/${name}/callback`, async (req, res) => {
      const flow = verifyShortLived(String(parseCookies(req.headers.cookie)[FLOW_COOKIE] ?? ''), config.jwtSecret);
      res.clearCookie(FLOW_COOKIE, { ...flowCookie(), maxAge: undefined });
      // Человек передумал на экране согласия — это не ошибка.
      if (req.query.error) {
        res.redirect('/login');
        return;
      }
      if (flow?.flow !== name || flow.state !== req.query.state) {
        throw new PublicError('Ссылка возврата устарела, попробуйте войти заново', 400);
      }
      const profile = await fetchCodeProfile(
        config,
        name,
        {
          code: String(req.query.code ?? ''),
          verifier: flow.verifier,
          state: flow.state,
          deviceId: String(req.query.device_id ?? '')
        },
        fetchImpl
      );
      const { next } = await enter(req, res, { provider: name, ...profile }, flow.currentUserId);
      res.redirect(next);
    });
  }

  // Шаг 1 Google: уводим на экран согласия. В state кладём того, кто уже вошёл,
  // — тогда возврат станет привязкой, а не вторым аккаунтом.
  router.get('/google', (req, res) => {
    if (!config.google.clientId) throw new PublicError('Вход через Google не настроен', 503);
    rememberReturnPath(req, res, config);
    const state = signShortLived(
      { currentUserId: req.user?.id ?? null },
      config.jwtSecret,
      STATE_TTL_SECONDS
    );
    res.redirect(
      buildConsentUrl({
        clientId: config.google.clientId,
        redirectUri: googleRedirectUri(config.publicBaseUrl),
        state
      })
    );
  });

  // Шаг 2 Google: код на профиль, профиль в единую процедуру входа.
  router.get('/google/callback', async (req, res) => {
    const state = verifyShortLived(String(req.query.state ?? ''), config.jwtSecret);
    if (!state) throw new PublicError('Ссылка возврата устарела, попробуйте войти заново', 400);

    const profile = await fetchGoogleProfile({
      code: String(req.query.code ?? ''),
      clientId: config.google.clientId,
      clientSecret: config.google.clientSecret,
      redirectUri: googleRedirectUri(config.publicBaseUrl)
    });

    const { next } = await enter(req, res, { provider: 'google', ...profile }, state.currentUserId);
    res.redirect(next);
  });

  // Привязка Telegram из настроек: запоминаем, куда вернуть, и уводим.
  router.get('/telegram', (req, res) => {
    if (!config.telegram.botId) throw new PublicError('Вход через Telegram не настроен', 503);
    rememberReturnPath(req, res, config);
    res.redirect(telegramLoginUrl(config));
  });

  // Виджет Telegram: данные приходят от клиента, доверие даёт только подпись.
  router.post('/telegram', async (req, res) => {
    if (!verifyTelegramWidget(req.body ?? {}, config.telegram.botToken)) {
      throw new PublicError('Подпись Telegram не сошлась', 401);
    }
    const data = req.body;
    const profile = {
      provider: 'tg_widget',
      externalId: String(data.id),
      displayName: [data.first_name, data.last_name].filter(Boolean).join(' ') || 'Пользователь',
      avatarUrl: data.photo_url ?? null
    };
    res.json(await enter(req, res, profile, req.user?.id));
  });

  // Кто я. Единственный источник правды для клиента о текущем пользователе.
  router.get('/me', async (req, res) => {
    if (!req.user) {
      res.json({ user: null });
      return;
    }
    const { rows } = await pool.query(
      'SELECT id, display_name, avatar_url, role FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!rows.length) {
      res.json({ user: null });
      return;
    }
    const { rows: links } = await pool.query(
      'SELECT provider FROM identities WHERE user_id = $1 ORDER BY provider',
      [req.user.id]
    );
    res.json({
      user: {
        id: Number(rows[0].id),
        displayName: rows[0].display_name,
        avatarUrl: rows[0].avatar_url,
        role: rows[0].role,
        providers: links.map((l) => l.provider)
      }
    });
  });

  // Выход. Токен не отзывается на сервере — гасится кука; для портала с
  // отзывами о видеоуроках этого достаточно, список отозванных токенов был бы
  // хранилищем ради одного случая.
  router.post('/logout', (req, res) => {
    res.clearCookie(SESSION_COOKIE, { ...sessionCookieOptions(), maxAge: undefined });
    res.json({ ok: true });
  });

  return router;
}
