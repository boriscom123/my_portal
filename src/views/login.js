// Страница входа. Задача — показать способы входа и объяснить человеку, что
// они ведут в один аккаунт: без этой строки повторный вход другим способом
// выглядит как потеря истории, и человек заводит второй профиль.
// Вызывается из src/routes/pages.js по маршруту /login.
import { escapeHtml } from '../lib/html.js';
import { providerReady } from '../lib/code-oauth.js';
import { PROVIDER_TITLES } from '../lib/newcomer.js';
import { layout } from './layout.js';

/**
 * Ссылка входа через Telegram.
 *
 * Ведёт на страницу подтверждения Telegram и возвращает человека к нам с
 * ответом в якоре адреса. Зачем не официальный виджет: виджет — чужой iframe,
 * и в приложении с домашнего экрана он появляется через раз. Обычный переход
 * работает везде одинаково и выглядит как остальные кнопки портала.
 * Вызывается из loginPage и из src/routes/auth.js.
 */
export function telegramLoginUrl(config) {
  const params = new URLSearchParams({
    bot_id: config.telegram.botId,
    origin: config.publicBaseUrl,
    // Разрешение писать нужно, чтобы бот мог доставлять уведомления тем,
    // у кого нет установленного приложения.
    request_access: 'write',
    return_to: `${config.publicBaseUrl}/auth/telegram/return`
  });
  return `https://oauth.telegram.org/auth?${params}`;
}

export function loginPage({ config, user = null, newcomer = null }) {
  const telegramEnabled = Boolean(config.telegram?.botToken && config.telegram?.botId);
  const others = Object.entries({ yandex: 'Яндекс', vk: 'VK' });
  const ready = others.filter(([name]) => providerReady(config, name));
  const waiting = others.filter(([name]) => !providerReady(config, name));

  return layout({
    config,
    user,
    path: '/login',
    breadcrumbs: [{ title: 'Вход' }],
    title: 'Вход — Solo AI Journey',
    description:
      'Войдите, чтобы оставлять отзывы, голосовать за темы будущих уроков и получать уведомления о новых выпусках.',
    body: `
<div class="login">
  <img class="login-mark" src="/icons/icon-192.png" alt="">
  <h1>Вход</h1>
  ${
    newcomer?.attach
      ? `<div class="card" role="status">
    <p>Войдите способом, которым пользовались раньше, и ${PROVIDER_TITLES[newcomer.profile.provider]}
      (${escapeHtml(newcomer.profile.displayName)}) привяжется к тому же аккаунту.</p>
    <form method="post" action="/api/auth/new/cancel"><button class="button" type="submit">Не привязывать</button></form>
  </div>`
      : user
        ? `<p>Вы вошли как <b>${escapeHtml(user.displayName)}</b>. Войдите ещё одним способом, и он
    привяжется к этому же аккаунту.</p>`
        : `<p>Уже были здесь? Войдите <b>тем же способом, что и раньше</b>. Другие способы можно
    привязать к своему аккаунту в «Настройках».</p>`
  }

  <div class="card login-methods">
    <a class="button-brand" href="/api/auth/google">Войти через Google</a>
    ${
      telegramEnabled
        ? `<a class="button" href="${escapeHtml(telegramLoginUrl(config))}">Войти через Telegram</a>`
        : '<p class="hint">Вход через Telegram пока не настроен.</p>'
    }

    ${ready.map(([name, title]) => `<a class="button" href="/api/auth/${name}">Войти через ${title}</a>`).join('\n    ')}

    <div class="divider">скоро</div>
    <div class="soon">
      ${[...waiting.map(([, title]) => title), 'MAX'].map((title) => `<span>${title}</span>`).join('\n      ')}
    </div>
  </div>

  <p class="hint">Читать уроки можно и без входа. Он нужен, чтобы оставлять отзывы, голосовать за темы и получать уведомления о новых выпусках.</p>
</div>`
  });
}

/** Незнакомый способ входа: завести аккаунт или привязать к прежнему. */
export function newcomerPage({ config, profile }) {
  const title = PROVIDER_TITLES[profile.provider];
  return layout({
    config,
    path: '/login/new',
    breadcrumbs: [{ title: 'Вход', href: '/login' }, { title: 'Первый вход' }],
    title: 'Вы здесь впервые? — Solo AI Journey',
    description: 'Создать аккаунт или привязать способ входа к прежнему.',
    body: `
<div class="login">
  <h1>Вы здесь впервые?</h1>
  <p>${title} подтвердил вас: <b>${escapeHtml(profile.displayName)}</b>. С этим способом на портал ещё не входили.</p>
  <div class="card login-methods">
    <form method="post" action="/api/auth/new"><button class="button-brand" type="submit">Да, создать аккаунт</button></form>
    <form method="post" action="/api/auth/new/existing"><button class="button" type="submit">Нет, у меня уже есть</button></form>
  </div>
  <p class="hint">Если раньше вы входили по-другому, выберите второе: войдёте прежним способом, и
    ${title} привяжется сам. Отзывы и покупки останутся на месте.</p>
</div>`
  });
}
