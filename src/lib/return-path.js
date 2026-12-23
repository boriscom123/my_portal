// Куда вернуть человека после входа: туда, откуда он нажал «Войти».
//
// Хранится кукой, а не параметром через провайдера: способов входа четыре, и у
// каждого возврат устроен по-своему.
// Вызывается из src/routes/pages.js и src/routes/auth.js.
import { parseCookies, sessionCookieOptions } from '../middleware/session.js';

const COOKIE = 'login_next';
const TTL_MS = 10 * 60 * 1000;

/** Только путь своего сайта: чужой адрес увёл бы вошедшего на подделку. */
export function safePath(value) {
  const text = String(value ?? '');
  if (text.length > 300 || !/^\/(?![/\\])[\x21-\x7e]*$/.test(text)) return null;
  return /^\/(login|auth|api)([/?]|$)/.test(text) ? null : text;
}

/** Страница, с которой пришли: ссылок «Войти» много, и помнить их все незачем. */
function cameFrom(req, config) {
  const from = String(req.get('referer') ?? '');
  return from.startsWith(`${config.publicBaseUrl}/`) ? from.slice(config.publicBaseUrl.length) : null;
}

export function rememberReturnPath(req, res, config) {
  const target = safePath(req.query.next) ?? safePath(cameFrom(req, config));
  if (target) res.cookie(COOKIE, target, { ...sessionCookieOptions(), maxAge: TTL_MS });
}

export function takeReturnPath(req, res) {
  res.clearCookie(COOKIE, { ...sessionCookieOptions(), maxAge: undefined });
  return safePath(parseCookies(req.headers.cookie)[COOKIE]) ?? '/';
}
