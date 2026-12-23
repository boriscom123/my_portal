// Незнакомый способ входа ждёт ответа человека: «я здесь впервые» или «у меня
// уже есть аккаунт». Без вопроса второй способ тихо заводил пустой аккаунт, и
// человек «терял» всё, что было в первом.
//
// Ответ провайдера уже проверен, поэтому лежит подписанной кукой: в базе до
// решения человека ничего не появляется.
// Вызывается из src/routes/auth.js и src/routes/pages.js.
import { signShortLived, verifyShortLived } from './jwt.js';
import { parseCookies, sessionCookieOptions } from '../middleware/session.js';

const COOKIE = 'login_new';
// Коротко: на общем компьютере чужой незаконченный вход не должен дождаться
// следующего человека.
const TTL_SECONDS = 600;

export const PROVIDER_TITLES = {
  google: 'Google',
  tg_widget: 'Telegram',
  yandex: 'Яндекс',
  vk: 'VK'
};

/** attach — человек сказал, что аккаунт у него уже есть. */
export function rememberNewcomer(res, config, profile, attach = false) {
  const { provider, externalId, displayName, avatarUrl } = profile;
  const newcomer = { provider, externalId, displayName, avatarUrl };
  res.cookie(COOKIE, signShortLived({ newcomer, attach }, config.jwtSecret, TTL_SECONDS), {
    ...sessionCookieOptions(),
    maxAge: TTL_SECONDS * 1000
  });
}

/** { profile, attach } или null. */
export function readNewcomer(req, config) {
  const data = verifyShortLived(parseCookies(req.headers.cookie)[COOKIE] ?? '', config.jwtSecret);
  return data?.newcomer ? { profile: data.newcomer, attach: data.attach === true } : null;
}

export function forgetNewcomer(res) {
  res.clearCookie(COOKIE, { ...sessionCookieOptions(), maxAge: undefined });
}
