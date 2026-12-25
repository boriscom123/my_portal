// Страницы витрины: список товаров, товар, сам материал и оферта.
// Вызывается из src/routes/shop.js.
import { escapeHtml } from '../lib/html.js';
import { layout } from './layout.js';
import { paymentsReady } from '../services/yookassa.js';
import { sellerReady } from '../services/shop.js';

const STATE_LABELS = {
  hidden: 'Скрыт: видите только вы',
  soon: 'Виден всем, оплата закрыта',
  on_sale: 'В продаже'
};

function priceLabel(product) {
  return product.price === 0 ? 'Бесплатно' : `${product.price.toLocaleString('ru-RU')} ₽`;
}

function list(items) {
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

export function shopPage({ config, user, products }) {
  const isAdmin = user?.role === 'admin';
  return layout({
    config,
    user,
    path: '/shop',
    breadcrumbs: [{ title: 'Витрина' }],
    title: 'Витрина — Solo AI Journey',
    description: 'Инструкции и готовые файлы: повторите результат уроков у себя.',
    body: `
<h1>Витрина</h1>
<p class="hint">Инструкции с готовыми файлами. Видеоуроки на портале остаются бесплатными.</p>
${products.length ? '' : '<p>Товаров пока нет.</p>'}
<div class="shop-grid">
${products
  .map(
    (product) => `<article class="card shop-card">
  <h2><a href="/shop/${product.slug}">${escapeHtml(product.title)}</a></h2>
  <p>${escapeHtml(product.summary)}</p>
  <p class="shop-price">${priceLabel(product)}</p>
  ${isAdmin ? `<p><span class="badge">${STATE_LABELS[product.status]}</span></p>` : ''}
</article>`
  )
  .join('\n')}
</div>`
  });
}

/** Что показать на месте кнопки: открыть, купить, войти или подождать. */
function action({ user, product, owned, buyable }) {
  const open = `<p><a class="button-brand" href="/shop/${product.slug}/read">Открыть материал</a></p>`;
  const form = `<form data-shop-buy="${product.slug}">
  <p class="hint">Вы вошли как ${escapeHtml(user?.displayName ?? '')}. Материал откроется в этом аккаунте.</p>
  <label class="field">Почта для чека
    <input type="email" name="email" required maxlength="254" autocomplete="email">
  </label>
  <label class="shop-agree"><input type="checkbox" name="agreed" required>
    <span>Принимаю <a href="/offer" target="_blank">условия оферты</a> и
    <a href="/privacy" target="_blank">политику конфиденциальности</a></span></label>
  <button class="button-brand" type="submit">Купить за ${priceLabel(product)}</button>
</form>`;
  if (user?.role === 'admin') return `${open}${buyable ? form : ''}`;
  if (owned) return open;
  if (buyable && user) return form;
  if (buyable) {
    return `<p><a class="button-brand" href="/login?next=/shop/${product.slug}">Войти, чтобы купить</a></p>
<p class="hint">Покупка сохранится в вашем аккаунте. После входа вы вернётесь сюда.</p>`;
  }
  return '<p><button class="button" type="button" disabled>Оплата скоро откроется</button></p>';
}

const PURCHASE_NOTES = {
  paid: 'Оплата прошла, материал открыт. Чек придёт на почту.',
  pending: 'Оплата ещё не подтверждена. Обновите страницу через минуту.',
  canceled: 'Оплата не прошла, деньги не списаны. Можно попробовать ещё раз.',
  refunded: 'Деньги за эту покупку возвращены.'
};

function adminPanel({ config, product }) {
  const warnings = [];
  if (product.price > 0 && !sellerReady(config)) warnings.push('Не заполнены реквизиты продавца.');
  if (product.price > 0 && !paymentsReady(config)) warnings.push('Не подключена ЮKassa.');
  else if (product.price > 0 && !config.yookassa.live) {
    warnings.push('ЮKassa в тестовом режиме: деньги не списываются, продажу открыть нельзя.');
  }
  return `<section class="card">
  <h2>Для автора</h2>
  <p><span class="badge">${STATE_LABELS[product.status]}</span></p>
  ${warnings.map((text) => `<p class="hint danger">${text}</p>`).join('')}
  <div class="shop-states">
  ${Object.entries({ hidden: 'Скрыть', soon: 'Показать без оплаты', on_sale: 'Открыть продажу' })
    // Бесплатному оплата не нужна, и «без оплаты» для него бессмысленно.
    .filter(([status]) => status !== product.status && !(product.price === 0 && status === 'soon'))
    .map(
      ([status, label]) =>
        `<button class="button" type="button" data-shop-state="${status}" value="${product.slug}">${
          product.price === 0 && status === 'on_sale' ? 'Открыть всем' : label
        }</button>`
    )
    .join('\n  ')}
  </div>
</section>`;
}

export function productPage({ config, user, product, purchase, owned, buyable }) {
  return layout({
    config,
    user,
    path: `/shop/${product.slug}`,
    breadcrumbs: [{ title: 'Витрина', href: '/shop' }, { title: product.title }],
    title: `${product.title} — Solo AI Journey`,
    description: product.summary,
    body: `
<h1>${escapeHtml(product.title)}</h1>
<p>${escapeHtml(product.summary)}</p>
${purchase ? `<p class="card" role="status">${PURCHASE_NOTES[purchase]}</p>` : ''}
<section class="card shop-gap">
  <p class="shop-price">${priceLabel(product)}</p>
  ${action({ user, product, owned, buyable })}
</section>
${product.includes.length ? `<h2>Что внутри</h2>${list(product.includes)}` : ''}
${product.requirements.length ? `<h2>Что понадобится</h2>${list(product.requirements)}` : ''}
${
  product.price > 0
    ? `<h2>Как вы это получите</h2>
<p>Сразу после оплаты откроется инструкция. Читают её здесь, на портале, в разделе «Мои
  материалы»${product.files.length ? ', а комплект ставится на ваш сервер одной командой' : ''}. Платёж один, доступ без
  срока: входите тем же способом, и материал будет на месте.</p>
<p><a href="/offer">Условия, возврат и реквизиты</a></p>`
    : ''
}
${user?.role === 'admin' ? adminPanel({ config, product }) : ''}`
  });
}

const dateLabel = (date) =>
  date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' });

function kitBlock(product) {
  return `<div class="card" data-kit="${product.slug}">
  <p>Комплект ставится сразу на ваш сервер, на компьютер его скачивать не нужно. Команда личная
    и действует час, потом здесь можно взять новую.</p>
  <button class="button-brand" type="button">Получить команду</button>
  <div data-kit-result hidden>
    <p>Выполните на сервере:</p>
    <pre><code></code></pre>
    <button class="button" type="button" data-kit-copy>Скопировать</button>
  </div>
</div>`;
}

function stepMark({ product, step, done }) {
  return `<p><label class="step-done"><input type="checkbox" data-step="${step}" value="${product.slug}"${done ? ' checked' : ''}>
  <span>Шаг ${step} сделан</span></label></p>`;
}

export function readPage({ config, user, product, material, done, paid }) {
  const steps = material.sections.filter((section) => section.step);
  const next = steps.find((section) => !done.has(section.step));
  // Место для команды автор отмечает в тексте; нет отметки — ставим сверху.
  const slot = '<!--kit-->';
  const hasSlot = material.sections.some((section) => section.html.includes(slot));
  const kit = product.files.length ? kitBlock(product) : '';
  const html = material.sections
    .map(({ html: text, step }) => {
      const body = text.replace(slot, () => kit);
      if (!step) return body;
      const mark = user ? stepMark({ product, step, done: done.has(step) }) : '';
      return `<section id="step-${step}">${body}${mark}</section>`;
    })
    .join('');
  return layout({
    config,
    user,
    path: `/shop/${product.slug}/read`,
    breadcrumbs: [
      { title: 'Витрина', href: '/shop' },
      { title: product.title, href: `/shop/${product.slug}` },
      { title: 'Материал' }
    ],
    title: `${product.title} — Solo AI Journey`,
    description: product.summary,
    body: `
<div class="material-page">
${paid ? `<p class="card" role="status">${PURCHASE_NOTES.paid} Он всегда ждёт вас в разделе <a href="/materials">«Мои материалы»</a>.</p>` : ''}
<p class="hint">Обновлено ${dateLabel(material.updatedAt)}.${
      user && product.price > 0 ? ` Материал открыт для: ${escapeHtml(user.displayName)}.` : ''
    } Мы его дополняем, поэтому пользуйтесь этой страницей, а не копией.</p>
${
  user && done.size && next
    ? `<p><a class="button-brand" href="#step-${next.step}">Продолжить: шаг ${next.step}. ${next.title}</a></p>`
    : ''
}
${kit && !hasSlot ? kit : ''}
<article class="material">${html}</article>
</div>
<p class="material-print">Материал открыт на портале: ${escapeHtml(config.publicBaseUrl)}/materials</p>`
  });
}

export function materialsPage({ config, user, materials }) {
  return layout({
    config,
    user,
    path: '/materials',
    breadcrumbs: [{ title: 'Мои материалы' }],
    title: 'Мои материалы — Solo AI Journey',
    description: 'Инструкции, которые вам открыты.',
    body: `
<h1>Мои материалы</h1>
${materials.length ? '' : '<p>Здесь появятся купленные инструкции. Выбрать можно на <a href="/shop">витрине</a>.</p>'}
<div class="shop-grid">
${materials
  .map(
    ({ product, updatedAt, total, done }) => `<article class="card shop-card">
  <h2><a href="/shop/${product.slug}/read">${escapeHtml(product.title)}</a></h2>
  ${total ? `<p>Сделано шагов: ${done} из ${total}</p><progress value="${done}" max="${total}"></progress>` : ''}
  <p class="hint">Обновлено ${dateLabel(updatedAt)}</p>
</article>`
  )
  .join('\n')}
</div>`
  });
}

export function offerPage({ config, user }) {
  const seller = config.shop?.seller ?? {};
  const row = (label, value) =>
    `<li>${label}: ${value ? escapeHtml(value) : '<span class="hint danger">не заполнено</span>'}</li>`;
  return layout({
    config,
    user,
    path: '/offer',
    breadcrumbs: [{ title: 'Оферта' }],
    title: 'Оферта, возврат и реквизиты — Solo AI Journey',
    description: 'На каких условиях продаются материалы портала и как вернуть деньги.',
    body: `
<h1>Оферта</h1>
<section class="card">
  <h2>Что продаётся</h2>
  <p>Доступ к материалу на портале: текст инструкции и файлы к ней. Состав и цена указаны на
    странице товара. Оплачивая, вы принимаете эти условия.</p>
</section>
<section class="card">
  <h2>Как вы получаете материал</h2>
  <p>Материал открывается на странице товара сразу после подтверждения оплаты. Доступ
    привязан к аккаунту, которым вы вошли, и срока не имеет. Чек приходит на указанную почту.</p>
</section>
<section class="card">
  <h2>Как можно пользоваться</h2>
  <p>Применяйте инструкцию и файлы в своих проектах, личных и рабочих. Перепродавать их,
    выкладывать в открытый доступ и передавать доступ другим нельзя.</p>
</section>
<section class="card">
  <h2>Возврат</h2>
  <p>Если материал не подошёл, напишите в течение 14 дней после оплаты на почту ниже и укажите
    почту из чека. Деньги вернутся тем же способом, каким вы платили, доступ после этого
    закроется. Права, которые даёт вам закон, эти условия не ограничивают.</p>
</section>
<section class="card">
  <h2>За что продавец не отвечает</h2>
  <p>Инструкция опирается на сторонние программы и сервисы. Их цены, правила и доступность в
    вашей стране определяют их владельцы. Требования перечислены на странице товара: проверьте
    их до оплаты.</p>
</section>
<section class="card">
  <h2>Продавец</h2>
  <ul>
    ${row('Имя', seller.name)}
    ${row('ИНН', seller.inn)}
    ${row('ОГРНИП', seller.ogrnip)}
    ${row('Телефон', seller.phone)}
    ${row('Почта', seller.email)}
    ${row('Почтовый адрес', seller.address)}
  </ul>
</section>`
  });
}
