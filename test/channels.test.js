// Каналы ссылаются друг на друга: описание видео на YouTube и подвал сайта.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildVideoBody } from '../src/services/platforms/youtube-fields.js';
import { layout } from '../src/views/layout.js';

const TELEGRAM = 'https://t.me/solo_ai_journey';
const MAX = 'https://max.ru/id253802064481_biz2';

test('длинное описание видео не съедает ссылки на урок и каналы', () => {
  const { description } = buildVideoBody({
    lesson: { title: 'Урок', description: 'слово '.repeat(1500), tags: [], slug: 'urok' },
    publicBaseUrl: 'https://portal.example',
    privacy: 'private'
  }).snippet;
  assert.ok(description.length <= 5000);
  assert.match(description, /https:\/\/portal\.example\/lesson\/urok\n/);
  assert.match(description, /Сайт: https:\/\/portal\.example\n/);
  assert.ok(description.includes(TELEGRAM) && description.endsWith(MAX));
});

test('в подвале есть Telegram, MAX и YouTube, а Instagram нет', () => {
  const html = layout({ config: { publicBaseUrl: 'https://portal.example' }, title: 'Т', body: '' });
  const footer = html.slice(html.indexOf('<footer>'));
  for (const url of [TELEGRAM, MAX, 'https://www.youtube.com/@solo_ai_journey']) {
    assert.ok(footer.includes(`href="${url}"`), url);
  }
  assert.doesNotMatch(footer, /instagram/i);
});
