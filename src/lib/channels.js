// Каналы автора и слова, которыми они зовут друг к другу.
//
// Адреса в одном месте: их показывают подвал сайта, описание видео на YouTube и
// подпись в Instagram, и разойтись им нельзя.
// Instagram здесь нет намеренно: решение владельца 2026-12-25 — на него ниоткуда
// не ссылаемся (docs/superpowers/specs/2026-12-25-channel-links-design.md).
// Вызывается из src/views/layout.js, src/services/shorts.js, src/jobs/agent.js и
// src/services/platforms/youtube-fields.js.

export const CHANNELS = [
  { slug: 'telegram', name: 'Telegram', url: 'https://t.me/solo_ai_journey' },
  { slug: 'max', name: 'MAX', url: 'https://max.ru/id253802064481_biz2' },
  { slug: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/@solo_ai_journey' }
];

/** Хвост подписи в Instagram. Без адресов: в подписи они там не нажимаются. */
export const INSTAGRAM_CHANNELS_NOTE =
  'Я также в Telegram, MAX и YouTube: ссылки в шапке профиля';

/** Блок ссылок для описания видео на YouTube: сайт и каналы, кроме него самого. */
export function youtubeChannelsBlock(publicBaseUrl) {
  const others = CHANNELS.filter((channel) => channel.slug !== 'youtube');
  return [`Сайт: ${publicBaseUrl}`, ...others.map((item) => `${item.name}: ${item.url}`)].join('\n');
}
