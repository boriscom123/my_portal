// Обвязка любой страницы портала: голова документа, теги для превью ссылок,
// шапка со знаком, подвал. Задача — держать всё это в одном месте: теги Open
// Graph нужны на каждой странице, ради них серверный рендер и существует, а
// разъехавшиеся шапки — первое, что бросается в глаза на учебном сайте.
// Вызывается из всех остальных файлов src/views/.
import { escapeHtml } from '../lib/html.js';
import { assetUrl } from '../lib/assets.js';
import { CHANNELS } from '../lib/channels.js';
import { rocket } from './rocket.js';
import { breadcrumbsHtml } from './breadcrumbs.js';

/**
 * Собирает полную страницу.
 * body вставляется как есть — это разметка, которую собрал вызывающий вид;
 * всё пользовательское он обязан прогнать через escapeHtml сам.
 */
export function layout({
  config,
  title,
  description,
  body,
  path = '/',
  image = null,
  user = null,
  refreshSeconds = null,
  // Хлебные крошки: пункты после «Главной», последний — сама страница. У главной
  // их нет — выше неё идти некуда.
  breadcrumbs = null
}) {
  // Полный адрес страницы. Нужен дважды: поисковику — как канонический, чтобы
  // один урок не считался тремя страницами из-за меток в ссылках; мессенджеру —
  // в превью, где относительный адрес не разворачивается.
  const pageUrl = `${config.publicBaseUrl}${path}`;
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
${refreshSeconds ? `<meta http-equiv="refresh" content="${Number(refreshSeconds)}">\n` : ''}
<meta property="og:site_name" content="Solo AI Journey">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${escapeHtml(pageUrl)}">
<link rel="canonical" href="${escapeHtml(pageUrl)}">
${
  image
    ? `<meta property="og:image" content="${escapeHtml(
        image.startsWith('http') ? image : `${config.publicBaseUrl}${image}`
      )}">\n`
    : ''
}<meta name="theme-color" content="#0c0a20">
<!-- Значок вкладки — одна ракета на прозрачном: во вкладке он ложится на
     цвет темы браузера, и тёмный квадрат смотрелся бы заплаткой. SVG для тех,
     кто умеет, растр запасным. Иконка приложения при этом с фоном: iOS кладёт
     прозрачную на чёрное. -->
<link rel="icon" type="image/svg+xml" href="/icons/favicon.svg">
<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-title" content="Solo">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="stylesheet" href="${assetUrl('/styles.css')}">
</head>
<body>
<header class="site-header">
  <a class="logo" href="/">
    ${rocket({ height: 34, id: 'header' })}
    <span class="wordmark">
      <span class="brand-mark" style="font-size:16px">SOLO AI</span>
      <span class="wordmark-tail">JOURNEY</span>
    </span>
  </a>
  <!-- Меню на details, а не на своей кнопке с обработчиком: оно должно
       открываться, даже если скрипт не загрузился или упал.
       Разделы лежат СОСЕДОМ, а не внутри details, и это не мелочь: содержимое
       закрытого details браузер прячет сам, и вернуть его стилями на широком
       экране не выходит — навигация пропала на настольной версии, пока не
       переделал. Соседом видимостью распоряжаемся мы, а не браузер. -->
  <details class="nav-menu" data-nav-menu>
    <summary class="nav-toggle" title="Разделы" aria-label="Разделы">
      <span class="nav-toggle-bars" aria-hidden="true"></span>
      ${user ? `<span class="nav-toggle-name">${escapeHtml(user.displayName)}</span>` : ''}
    </summary>
  </details>
  <nav class="nav">
    <a href="/search">Поиск</a>
    <a href="/news">Новости</a>
    <a href="/lessons">Уроки</a>
    <a href="/shorts">Ролики</a>
    ${
      // До открытия витрины пункт видит только автор: посетителю он вёл бы в «Не найдено».
      config.shop?.open || user?.role === 'admin' ? '<a href="/shop">Витрина</a>' : ''
    }
    ${user && (config.shop?.open || user.role === 'admin') ? '<a href="/materials">Мои материалы</a>' : ''}
    <a href="/settings">Настройки</a>
    ${
      user
        ? // «Выйти» — такой же пункт списка, как остальные: кнопкой другого
          // вида он читался бы как главное действие в меню, хотя это
          // последнее, что человек делает.
          '<button class="nav-item" type="button" data-logout>Выйти</button>'
        : '<a class="button-brand" href="/login">Войти</a>'
    }
  </nav>
</header>
<!-- Летающий знак. Отдельный слой поверх страницы, а не тот же узел, что в
     шапке: ракета в шапке — это стоянка, и вырывать её из разметки ради полёта
     значит ломать вёрстку шапки на время движения.
     Слой не ловит нажатия: иначе пролетающая ракета перехватывала бы их у
     кнопок, над которыми проходит. -->
<div class="rocket-flight" data-rocket hidden aria-hidden="true">${rocket({ height: 34, id: 'flight' })}</div>

<main>${breadcrumbsHtml(breadcrumbs)}${body}</main>
<!-- Полоска про файлы браузера. Скрыта разметкой и открывается скриптом, если
     человек её ещё не закрывал: иначе вернувшийся зритель видел бы её мельканием
     на каждой странице. -->
<aside class="cookie-note" data-cookie-note hidden>
  <p>
    Портал держит в браузере только нужное для работы: то, что вы вошли, и
    выбранную тему оформления. Счётчиков и рекламных файлов здесь нет —
    <a href="/privacy">подробности в политике</a>.
  </p>
  <button class="button" type="button" data-cookie-ok>Понятно</button>
</aside>

<footer>
  <span>soloaijourney.online</span>
  <span class="tagline">от идеи до продукта</span>
  ${
    // ИНН и ОГРНИП — на каждой странице и до открытия витрины: их ищет проверка
    // ЮKassa. Остальные реквизиты живут только в оферте.
    config.shop?.seller?.inn && config.shop.seller.ogrnip
      ? `<span>ИНН ${escapeHtml(config.shop.seller.inn)} · ОГРНИП ${escapeHtml(config.shop.seller.ogrnip)}</span>`
      : ''
  }
  <!-- Каналы автора — своей группой, отдельно от служебных ссылок. -->
  <span class="footer-links">
    ${CHANNELS.map(
      (channel) =>
        `<a href="${escapeHtml(channel.url)}" rel="noopener" target="_blank">${escapeHtml(channel.name)}</a>`
    ).join('\n    ')}
  </span>
  <span class="footer-links">
    ${
      // История переписки с ботом по дням — то, из чего портал вырос. Ссылка
      // ведёт в открытый репозиторий, а не на страницу портала: там она
      // хранится, там же лежит и код каждого дня, и одно от другого не
      // отделить.
      config.repoUrl
        ? `<a href="${escapeHtml(config.repoUrl)}/tree/main/docs/history" rel="noopener"
             target="_blank">Как это делалось</a>
           <a href="${escapeHtml(config.repoUrl)}" rel="noopener" target="_blank">Исходный код</a>`
        : ''
    }
    <!-- «Обратная связь» — здесь, а не в шапке: разделы там теснились, а
         написать автору ищут внизу, рядом с остальными служебными ссылками. -->
    <a href="/feedback">Обратная связь</a>
    <a href="/privacy">Конфиденциальность</a>
    <a href="/terms">Условия</a>
    ${config.shop?.open && config.shop.seller?.name ? '<a href="/offer">Оферта и реквизиты</a>' : ''}
  </span>
</footer>
<script src="${assetUrl('/app.js')}" type="module"></script>
</body>
</html>`;
}
