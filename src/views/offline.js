// Офлайн-страница. Задача — объяснить человеку, что произошло, вместо пустого
// белого экрана или ошибки браузера. Показывается service worker'ом, когда
// сети нет, а нужной страницы нет и в кеше.
// Кладётся в кеш оболочки при установке worker'а (public/sw.js).
import { layout } from './layout.js';

// Скрипт встроен в страницу, а не лежит файлом: сети нет, и файл мог бы не
// загрузиться. Worker показывает эту страницу под адресом, который человек
// открывал, поэтому перезагрузка возвращает именно туда. Иначе покупатель,
// вернувшийся с оплаты, терял свою покупку на главной.
// Связь проверяем через HEAD: такие запросы worker пропускает мимо кеша, и
// старый ответ не сойдёт за живую сеть.
export const RETRY_SCRIPT = `
(() => {
  // Страницу открыли по её собственному адресу: возвращаться некуда.
  if (location.pathname === '/offline') return;
  const again = document.querySelector('#offline-retry');
  again.addEventListener('click', (event) => {
    event.preventDefault();
    location.reload();
  });
  const check = async () => {
    const answer = await fetch('/healthz', { method: 'HEAD', cache: 'no-store' }).catch(() => null);
    if (answer && answer.ok) location.reload();
    else setTimeout(check, 3000);
  };
  setTimeout(check, 2000);
})();`;

export function offlinePage(config) {
  return layout({
    config,
    path: '/offline',
    breadcrumbs: [{ title: 'Нет сети' }],
    title: 'Нет сети — Solo AI Journey',
    description: 'Страница недоступна без интернета.',
    body: `
<h1>Пока нет сети</h1>
<p class="lead">Приложение открылось, но страницу загрузить не удалось. Уроки живут
на площадках, поэтому без интернета их не посмотреть.</p>
<p>Когда сеть вернётся, нужная страница откроется сама. Если вы только что
оплатили покупку, она не потеряется.</p>
<p><a class="button-brand" href="/" id="offline-retry">Попробовать снова</a></p>
<script>${RETRY_SCRIPT}</script>`
  });
}
