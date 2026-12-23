// Вход через Яндекс и VK: ссылка на согласие и обмен кода на профиль.
//
// Оба работают с PKCE: проверочная строка остаётся у нас, и перехваченный код
// без неё бесполезен. У VK секрета приложения в обмене нет вовсе.
// Вызывается из src/routes/auth.js.
import { createHash, randomBytes } from 'node:crypto';
import { PublicError } from '../middleware/errors.js';

const PROVIDERS = {
  yandex: {
    title: 'Яндекс',
    authorize: 'https://oauth.yandex.ru/authorize',
    token: 'https://oauth.yandex.ru/token',
    // Права не перечисляем: Яндекс даёт ровно те, что отмечены у приложения.
    scope: null,
    profile: (config, token) => [
      'https://login.yandex.ru/info?format=json',
      { headers: { Authorization: `OAuth ${token}` } }
    ],
    read: (body) => ({
      externalId: body.id,
      displayName: body.real_name || body.display_name || body.login,
      avatarUrl:
        body.default_avatar_id && !body.is_avatar_empty
          ? `https://avatars.yandex.net/get-yapic/${body.default_avatar_id}/islands-200`
          : null
    })
  },
  vk: {
    title: 'VK',
    authorize: 'https://id.vk.com/authorize',
    token: 'https://id.vk.com/oauth2/auth',
    scope: 'vkid.personal_info',
    profile: (config, token) => [
      'https://id.vk.com/oauth2/user_info',
      { method: 'POST', body: new URLSearchParams({ client_id: config.vk.clientId, access_token: token }) }
    ],
    read: ({ user = {} }) => ({
      externalId: user.user_id,
      displayName: [user.first_name, user.last_name].filter(Boolean).join(' '),
      avatarUrl: user.avatar || null
    })
  }
};

export const CODE_PROVIDERS = Object.keys(PROVIDERS);

const settings = (config, name) => (name === 'yandex' ? config.yandexLogin : config.vk) ?? {};

export function providerReady(config, name) {
  const { clientId, clientSecret } = settings(config, name);
  return Boolean(clientId && (name === 'vk' || clientSecret));
}

/** Адрес возврата. Он же вписан в кабинете провайдера. */
export const callbackUri = (config, name) => `${config.publicBaseUrl}/api/auth/${name}/callback`;

/** Начало входа: ссылка на согласие и то, что нужно помнить до возврата. */
export function startCodeLogin(config, name) {
  const { authorize, scope } = PROVIDERS[name];
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: settings(config, name).clientId,
    redirect_uri: callbackUri(config, name),
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...(scope ? { scope } : {})
  });
  return { url: `${authorize}?${params}`, state, verifier };
}

/** Меняет код на профиль. deviceId присылает VK и ждёт его обратно. */
export async function fetchCodeProfile(config, name, { code, verifier, state, deviceId }, fetchImpl = fetch) {
  const { title, token, profile, read } = PROVIDERS[name];
  const { clientId, clientSecret } = settings(config, name);
  const ask = async (url, options) => {
    const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(15_000) });
    const body = await response.json().catch(() => ({}));
    // VK сообщает об отказе с кодом 200, поэтому смотрим и в тело.
    if (!response.ok || body.error) {
      console.error(`Вход через ${title}:`, response.status, body.error, body.error_description);
      throw new PublicError(`${title} не подтвердил вход, попробуйте ещё раз`, 401);
    }
    return body;
  };
  const { access_token: accessToken } = await ask(token, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
      ...(name === 'vk'
        ? { device_id: deviceId, redirect_uri: callbackUri(config, name), state }
        : { client_secret: clientSecret })
    })
  });
  const person = read(await ask(...profile(config, accessToken)));
  if (!person.externalId) throw new PublicError(`${title} не прислал профиль`, 401);
  return {
    ...person,
    externalId: String(person.externalId),
    displayName: person.displayName || `Пользователь ${title}`
  };
}
