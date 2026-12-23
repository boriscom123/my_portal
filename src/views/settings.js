// Настройки для того, кто смотрит портал.
//
// Задача — собрать в одном месте личные настройки устройства: тему и
// уведомления. Раньше они висели двумя значками в шапке, и на телефоне это
// были две кнопки без подписей рядом с разделами.
//
// Страница открыта всем, а не только автору: тема и уведомления — настройки
// зрителя. Подключения площадок живут отдельно, в кабинете, и ссылка туда
// показывается только автору.
// Каждый блок сворачивается: блоков у автора под десяток, и нужный терялся
// в прокрутке. Сворачивает сам браузер (details), поэтому без скрипта это
// тоже работает; скрипт в public/app.js только помнит, что свёрнуто. Имя
// блока в data-block постоянное — по нему и помнит.
// Вызывается из src/routes/pages.js по адресу /settings.
import { escapeHtml } from '../lib/html.js';
import { layout } from './layout.js';
import { projectFields } from './project-links.js';

// Как назвать состояние черновика автору.
const DRAFT_STATES = {
  rendering: 'собирается',
  script: 'ждёт вашей записи',
  awaiting: 'ждёт решения',
  voice_wait: 'ждёт голосовое',
  film_wait: 'ждёт видео',
  backdrop_wait: 'ждёт фон',
  redo_wait: 'ждёт поправку',
  published: 'выложен',
  rejected: 'выброшен',
  failed: 'не собрался'
};

const ENDING_LABELS = { subscribe: 'концовка: подписка', checklist: 'концовка: чек-лист' };

/** Фразы голосом автора: послушать, отметить концовкой, убрать. */
function voicePhrases(phrases) {
  if (!phrases.length) {
    return `<h3>Мои фразы</h3>
  <p class="hint">Здесь появятся фразы из ваших голосовых: нажмите под черновиком «Надиктую сам».</p>`;
  }
  return `<h3>Мои фразы</h3>
  <p class="hint">Отметьте удачную концовку — бот будет добавлять её сам в ролики, которые вы диктуете.
    «Подписка» идёт в новости и ролики про вас, «чек-лист» — в ролики о товаре.</p>
  <label class="field">Найти фразу
    <input type="search" data-phrase-search>
  </label>
  ${phrases
    .map(
      (phrase) => `<details class="agent-topic" data-phrase="${escapeHtml(phrase.text.toLowerCase())}">
    <summary>${escapeHtml(phrase.text)}
      <span class="meta">— ${(phrase.durationMs / 1000).toFixed(1).replace('.', ',')} с${phrase.ending ? `, ${ENDING_LABELS[phrase.ending]}` : ''}</span></summary>
    <audio controls preload="none" src="/api/admin/voice/phrases/${phrase.id}/audio"></audio>
    <div class="form-row">
      ${
        phrase.ending
          ? `<button class="button" type="button" data-phrase-ending="${phrase.id}" value="">Не концовка</button>`
          : `<button class="button" type="button" data-phrase-ending="${phrase.id}" value="subscribe">Концовка: подписка</button>
      <button class="button" type="button" data-phrase-ending="${phrase.id}" value="checklist">Концовка: чек-лист</button>`
      }
      <a class="button" href="/api/admin/voice/recordings/${phrase.recordingId}/audio" target="_blank">Вся запись</a>
      <button class="button" type="button" data-voice-remove="phrases/${phrase.id}">Убрать фразу</button>
      <button class="button" type="button" data-voice-remove="recordings/${phrase.recordingId}">Убрать всю запись</button>
    </div>
  </details>`
    )
    .join('')}`;
}

const TOPIC_KINDS = { about: 'про вас', product: 'про товар' };
const TOPIC_STATES = { proposed: 'ждёт одобрения', approved: 'в очереди', used: 'ролик уже был' };

/** Свои темы агента: список и форма. Факты видны: ролик строится только на них. */
function ownTopics(topics, products) {
  return `<h3>Свои темы</h3>
  <p class="hint">Модель берёт только записанные здесь факты и ничего о вас не добавляет.
    Темы о товаре ждут, пока товар откроется посетителям, и выкладываются только на сайт и в MAX.</p>
  ${topics
    .map(
      (topic) => `<details class="agent-topic">
    <summary>${escapeHtml(topic.title)}
      <span class="meta">— ${TOPIC_KINDS[topic.kind]}, ${TOPIC_STATES[topic.state]}</span></summary>
    <p>${escapeHtml(topic.facts)}</p>
    <div class="form-row">
      ${
        topic.state === 'approved'
          ? ''
          : `<button class="button" type="button" data-topic-approve="${topic.id}">${topic.state === 'used' ? 'Повторить' : 'Одобрить'}</button>`
      }
      <button class="button" type="button" data-topic-remove="${topic.id}">Убрать</button>
    </div>
  </details>`
    )
    .join('')}
  <form data-topic-form>
    <label>О чём
      <select name="about">
        <option value="">Про вас</option>
        ${products.map((product) => `<option value="${escapeHtml(product.slug)}">Товар: ${escapeHtml(product.title)}</option>`).join('')}
      </select>
    </label>
    <label>Тема
      <input name="title" type="text" maxlength="150" required>
    </label>
    <label>Факты
      <textarea name="facts" rows="4" minlength="40" maxlength="2000" required></textarea>
    </label>
    <div class="form-row"><button class="button" type="submit">Добавить тему</button></div>
  </form>`;
}

/**
 * Блок агента роликов: сколько роликов в день, когда, каким голосом, и
 * последние черновики. Сами черновики приходят в личку от бота — здесь только
 * обзор, чтобы видеть, что агент жив.
 */
function agentBlock({ settings, voices, botUsername, hasChat, recent, topics = [], products = [], phrases = [] }) {
  return `<details class="card settings-block" data-block="agent" open>
  <summary><h2>Агент роликов</h2></summary>
  <p class="hint">
    Каждый день половину роликов агент делает сам по свежим новостям из источников
    анонсов ниже, а на вторую половину пишет сценарии вам: по вашим темам, на два
    ролика про вас один про товар. Кончились темы — сценарий будет по новости.
    Вы снимаете себя или диктуете и прикладываете кадры, агент собирает.
    Готовый ролик приходит вам в личку от
    ${botUsername ? `<a href="https://t.me/${escapeHtml(botUsername)}">@${escapeHtml(botUsername)}</a>` : 'бота портала'}
    с кнопками «Выложить», «Надиктую сам», «Сниму сам», «Свой фон», «Переделать»,
    «Выбросить». Без
    «Выложить» никуда ничего не уходит.
  </p>
  ${
    hasChat
      ? ''
      : '<p class="hint danger">В ADMIN_IDENTITIES нет Telegram-номера — черновики некуда присылать.</p>'
  }
  <p class="hint">Если черновики не приходят — откройте бота и нажмите «Start»: писать первым бот не может.</p>
  <form data-agent-form>
    <label class="checkbox-row">
      <input type="checkbox" name="enabled" ${settings.enabled ? 'checked' : ''}>
      Собирать по расписанию
    </label>
    <label>Роликов в день
      <input name="perDay" type="number" min="1" max="10" value="${settings.perDay}">
    </label>
    <label>Час сбора по Москве
      <input name="runHour" type="number" min="0" max="23" value="${settings.runHour}">
    </label>
    <label>Голос
      <select name="voice">
        ${voices
          .map(
            (voice) =>
              `<option value="${escapeHtml(voice.name)}"${voice.name === settings.voice ? ' selected' : ''}>${escapeHtml(voice.title)}</option>`
          )
          .join('')}
      </select>
    </label>
    <div class="form-row">
      <button class="button-brand" type="submit">Сохранить</button>
      <button class="button" type="button" data-agent-collect>Собрать сейчас</button>
    </div>
  </form>
  ${
    recent.length
      ? `<p class="hint">Последние черновики:</p>
         <ul>${recent
           .map(
             (row) =>
               `<li><a href="/short/${encodeURIComponent(row.slug)}">${escapeHtml(row.title)}</a>
                 <span class="meta">— ${escapeHtml(DRAFT_STATES[row.state] ?? row.state)}</span></li>`
           )
           .join('')}</ul>`
      : '<p class="hint">Черновиков пока не было.</p>'
  }
  ${ownTopics(topics, products)}
  ${voicePhrases(phrases)}
</details>

`;
}

export function settingsPage({
  config,
  user,
  loginWays = [],
  youtube = null,
  channels = [],
  shortPlatforms = [],
  drawing = null,
  sources = [],
  agent = null,
  projects = [],
  seriesList = [],
  selectedSeries = null
}) {
  // Правится одна серия — выбранная в списке. Серий набирается десяток, и
  // десяток форм подряд превращал блок в ленту, где форма заведения новой
  // терялась в самом низу. Без выбора открыта первая по алфавиту.
  const currentSeries =
    seriesList.find((series) => series.slug === selectedSeries)?.slug ?? seriesList[0]?.slug ?? null;
  return layout({
    config,
    user,
    path: '/settings',
    breadcrumbs: [{ title: 'Настройки' }],
    title: 'Настройки — Solo AI Journey',
    description: 'Тема оформления и уведомления о новых уроках.',
    body: `
<h1>Настройки</h1>

<details class="card settings-block" data-block="appearance" open>
  <summary><h2>Оформление</h2></summary>
  <p class="hint">
    По умолчанию портал берёт тему из настроек устройства. Кнопка перебивает
    её: выбор хранится в этом браузере и на другом устройстве не появится.
  </p>
  <p class="form-row">
    <button class="button" type="button" data-theme-toggle>Светлая или тёмная</button>
  </p>
</details>

<details class="card settings-block" data-block="notifications" open>
  <summary><h2>Уведомления о новых уроках</h2></summary>
  ${
    user
      ? `<p class="hint">
           Приходят в браузер и на телефон, если портал установлен как
           приложение. Одно уведомление на человека, а не по каждому каналу.
         </p>
         <p class="form-row">
           <button class="button" type="button" data-notifications hidden>Включить</button>
           <span class="hint" data-notifications-note hidden>
             В этом браузере уведомления недоступны.
           </span>
         </p>`
      : '<p class="hint">Уведомления приходят вошедшим: <a href="/login">войдите</a>, чтобы включить.</p>'
  }
</details>

${
  user
    ? `<details class="card settings-block" data-block="login" open>
  <summary><h2>Способы входа</h2></summary>
  <p class="hint">Привяжите второй способ: если первый станет недоступен, аккаунт не потеряется.</p>
  <ul class="settings-list">
    ${loginWays
      .map(
        (way) => `<li class="form-row"><span>${way.title}</span>
      ${way.linked ? '<span class="badge">Привязан</span>' : `<a class="button" href="${way.href}">Привязать</a>`}</li>`
      )
      .join('\n    ')}
  </ul>
</details>`
    : ''
}

${
  user?.role === 'admin'
    ? `<details class="card settings-block" data-block="author" open>
  <summary><h2>Для автора</h2></summary>
  <p class="form-row">
    <a class="button" href="/lessons">Уроки</a>
    <a class="button" href="/admin/upload">Загрузка и Яндекс Диск</a>
  </p>
</details>

<details class="card settings-block" data-block="projects" open>
  <summary><h2>Проекты</h2></summary>
  <p class="hint">
    Проект — пометка уроков, новостей и серий: по кнопке проекта на карточке
    зритель видит только его материалы. Адрес проекта собирается из названия
    один раз и потом не меняется — иначе сломались бы ссылки с фильтром.
  </p>
  <ul class="settings-list">
    ${projects
      .map(
        (project) => `<li>
      <form data-project-form="${escapeHtml(project.slug)}">
        <label>Название
          <input name="title" value="${escapeHtml(project.title)}" maxlength="200" required>
        </label>
        <label>Описание
          <textarea name="description" rows="2" maxlength="1000">${escapeHtml(project.description)}</textarea>
        </label>
        <p class="meta">уроков ${project.lessonCount} · новостей ${project.newsCount} · серий ${project.seriesCount}</p>
        <div class="form-row">
          <button class="button" type="submit">Сохранить</button>
          <button class="button" type="button" data-project-delete="${escapeHtml(project.slug)}"
            data-main-count="${project.mainCount}">Удалить</button>
        </div>
      </form>
    </li>`
      )
      .join('')}
  </ul>
  <form data-project-form="">
    <label>Название
      <input name="title" placeholder="IDLE игра" maxlength="200" required>
    </label>
    <label>Описание
      <textarea name="description" rows="2" maxlength="1000"></textarea>
    </label>
    <div class="form-row">
      <button class="button-brand" type="submit">Завести проект</button>
    </div>
  </form>
</details>

<details class="card settings-block" data-block="series" open>
  <summary><h2>Серии</h2></summary>
  <p class="hint">
    Порядок уроков в серии — стрелками на странице серии или номером на экране
    урока. Основной проект серии получают все её уроки.
  </p>
  <div class="form-row series-picker">
    ${
      seriesList.length
        ? `<label class="field">Серия
      <select data-series-picker>
        ${seriesList
          .map(
            (series) =>
              `<option value="${escapeHtml(series.slug)}"${
                series.slug === currentSeries ? ' selected' : ''
              }>${escapeHtml(series.title)}</option>`
          )
          .join('')}
      </select>
    </label>`
        : '<p class="hint">Серий пока нет — заведите первую.</p>'
    }
    <button class="button-brand" type="button" data-series-add>Добавить</button>
  </div>
  ${seriesList
    .map(
      (series) => `<div class="series-editor" data-series-item="${escapeHtml(series.slug)}"${
        series.slug === currentSeries ? '' : ' hidden'
      }>
      <form data-series-settings="${escapeHtml(series.slug)}">
        <label>Название
          <input name="title" value="${escapeHtml(series.title)}" maxlength="200" required>
        </label>
        <label>Описание
          <textarea name="description" rows="2" maxlength="1000">${escapeHtml(series.description)}</textarea>
        </label>
        ${projectFields({
          projects,
          mainId: series.projects?.main?.id ?? null,
          relatedIds: (series.projects?.related ?? []).map((item) => item.id)
        })}
        <p class="meta">уроков ${series.lessonCount} ·
          <a href="/series/${encodeURIComponent(series.slug)}">страница серии</a></p>
        <div class="form-row">
          <button class="button" type="submit">Сохранить</button>
          <button class="button" type="button" data-series-settings-delete="${escapeHtml(series.slug)}">Удалить</button>
        </div>
      </form>
    </div>`
    )
    .join('')}
  <!-- Новая серия заводится по одному названию: описание и проекты правятся
       потом, в форме выбранной серии. -->
  <dialog class="dialog" data-series-dialog>
    <form method="dialog" data-series-new>
      <h3>Новая серия</h3>
      <label>Название
        <input name="title" placeholder="Игра с нуля" maxlength="200" required>
      </label>
      <div class="form-row">
        <button class="button-brand" type="submit">Добавить</button>
        <button class="button" type="button" data-series-dialog-close>Отмена</button>
      </div>
    </form>
  </dialog>
</details>

<details class="card settings-block" data-block="youtube" open>
  <summary><h2>Площадки · YouTube</h2></summary>
  <p class="hint">
    Ключи берутся в консоли Google Cloud — отдельным проектом, не тем, где живёт
    вход на портал. Порядок расписан в docs/youtube-setup.md.
  </p>
  <form id="youtube-app-form" data-youtube-app>
    <label>Client ID
      <input name="clientId" value="${escapeHtml(youtube?.clientId ?? '')}"
             autocomplete="off" maxlength="200" required>
    </label>
    <label>Client secret
      <input name="clientSecret" type="password" autocomplete="off" maxlength="200"
             placeholder="${youtube?.hasSecret ? 'сохранён — оставьте пустым, чтобы не менять' : 'вставьте секрет'}"
             ${youtube?.hasSecret ? '' : 'required'}>
    </label>
    <label>Что делать с роликом
      <select name="mode">
        <option value="semi" ${youtube?.mode === 'auto' ? '' : 'selected'}>
          оставлять приватным — открываю сам
        </option>
        <option value="auto" ${youtube?.mode === 'auto' ? 'selected' : ''}>
          публиковать сразу — приложение прошло проверку Google
        </option>
      </select>
    </label>
    <div class="form-row">
      <button class="button-brand" type="submit">Сохранить</button>
    </div>
  </form>
  <p class="hint">
    Адрес возврата для Google Cloud — скопируйте его туда до последнего знака:<br>
    <code>${escapeHtml(youtube?.redirectUri ?? '')}</code>
  </p>
  <p class="hint">
    Пока приложение не прошло проверку Google, ролики, залитые через API,
    принудительно остаются приватными: второй вариант заработает только после неё.
  </p>
  ${
    youtube?.configured
      ? youtube.connected
        ? `<p class="form-row">
             <span class="hint">Канал подключён.</span>
             <button class="button" type="button" data-youtube-disconnect>Отключить канал</button>
           </p>`
        : `<p class="form-row">
             <a class="button-brand" href="/api/integrations/youtube/connect?from=/settings">Подключить канал</a>
           </p>`
      : '<p class="hint">Сохраните ключи — после этого появится кнопка подключения канала.</p>'
  }
</details>

${shortPlatforms
  .map(
    (platform) => `<details class="card settings-block" data-block="platform-${escapeHtml(platform.name)}" open>
  <summary><h3>${escapeHtml(platform.title)}</h3></summary>
  <p class="hint">${escapeHtml(platform.hint)}</p>
  <form data-short-platform="${escapeHtml(platform.name)}">
    <label>${escapeHtml(platform.idLabel)}
      <input name="clientId" value="${escapeHtml(platform.clientId)}"
             autocomplete="off" maxlength="200" required>
    </label>
    <label>${escapeHtml(platform.secretLabel)}
      <input name="clientSecret" type="password" autocomplete="off" maxlength="200"
             placeholder="${
               platform.hasSecret ? 'сохранён — оставьте пустым, чтобы не менять' : 'вставьте секрет'
             }"
             ${platform.hasSecret ? '' : 'required'}>
    </label>
    <div class="form-row">
      <button class="button-brand" type="submit">Сохранить</button>
    </div>
  </form>
  <p class="hint">
    Адрес возврата — скопируйте его в панель площадки до последнего знака:<br>
    <code>${escapeHtml(platform.redirectUri)}</code>
  </p>
  <p class="hint">
    ${platform.hasSecret ? '' : escapeHtml(platform.next)}
  </p>
  ${
    platform.hasSecret && platform.connect
      ? platform.connected
        ? `<p class="form-row">
             <span class="hint">Аккаунт подключён.</span>
             <button class="button" type="button"
               data-platform-disconnect="${escapeHtml(platform.name)}">Отключить</button>
           </p>`
        : `<p class="form-row">
             <a class="button-brand" href="${escapeHtml(platform.connect)}">Подключить аккаунт</a>
           </p>`
      : platform.hasSecret
        ? '<p class="hint">Ключи сохранены. Подключение аккаунта — следующий шаг работы.</p>'
        : ''
  }
</details>`
  )
  .join('')}

${channels
  .map(
    (channel) => `<details class="card settings-block" data-block="channel-${escapeHtml(channel.name)}" open>
  <summary><h3>${escapeHtml(channel.title)}</h3></summary>
  <p class="hint">${escapeHtml(channel.hint)}</p>
  <form data-channel-app="${escapeHtml(channel.name)}">
    <label>Адрес канала
      <input name="channel" value="${escapeHtml(channel.channel)}" autocomplete="off"
             maxlength="200" placeholder="${escapeHtml(channel.placeholder)}" required>
    </label>
    ${
      channel.needsToken
        ? `<label>Токен бота
      <input name="token" type="password" autocomplete="off" maxlength="200"
             placeholder="${
               channel.hasToken
                 ? 'сохранён — оставьте пустым, чтобы не менять'
                 : channel.tokenOptional
                   ? 'пусто — постит бот портала'
                   : 'вставьте токен бота'
             }"
             ${channel.hasToken || channel.tokenOptional ? '' : 'required'}>
    </label>`
        : ''
    }
    <div class="form-row">
      <button class="button-brand" type="submit">Сохранить</button>
      ${
        channel.name === 'telegram' && channel.hasToken
          ? `<button class="button" type="button" data-channel-reset="telegram">
               Вернуть бота портала
             </button>`
          : ''
      }
      ${
        channel.name === 'telegram'
          ? '<button class="button" type="button" data-telegram-check-api>Проверить связь</button>'
          : ''
      }
    </div>
  </form>
  <p class="hint">
    ${
      channel.configured
        ? 'Канал настроен — анонс отправляется с экрана урока, а пост о новости — с её страницы.'
        : 'Пока не настроен: анонс отправить не получится.'
    }
    ${
      channel.hasToken
        ? 'Сейчас постит ваш бот: его токен сохранён и на экране не показывается.'
        : ''
    }
  </p>
</details>`
  )
  .join('')}

${
  drawing
    ? `<details class="card settings-block" data-block="drawing" open>
  <summary><h2>Рисование (Hugging Face)</h2></summary>
  <p class="hint">
    Обложки уроков рисует FLUX через Hugging Face. Токен: huggingface.co →
    Settings → Access Tokens → Create new token → тип Fine-grained → право
    «Make calls to Inference Providers». Бесплатно даётся $0.10 в месяц — это
    около тридцати обложек, карта не нужна.
  </p>
  <form data-drawing-form>
    <label>Токен Hugging Face
      <input name="token" type="password" autocomplete="off" maxlength="200"
             placeholder="${drawing.hasToken ? 'сохранён — оставьте пустым, чтобы не менять' : 'hf_…'}"
             ${drawing.hasToken ? '' : 'required'}>
    </label>
    <label>Модели через запятую — пусто означает список по умолчанию
      <input name="models" value="${escapeHtml(drawing.models)}" autocomplete="off"
             maxlength="500" placeholder="${escapeHtml(drawing.defaultModels)}">
    </label>
    <div class="form-row">
      <button class="button-brand" type="submit">Сохранить</button>
      ${
        drawing.hasToken
          ? `<button class="button" type="button" data-drawing-check>Проверить</button>
             <button class="button" type="button" data-drawing-forget>Убрать токен</button>`
          : ''
      }
    </div>
  </form>
  <p class="hint">
    ${
      drawing.hasToken
        ? 'Токен сохранён: кнопка «Нарисовать обложку» у урока работает.'
        : 'Пока токена нет, рисование выключено.'
    }
  </p>
</details>

`
    : ''
}${agent ? agentBlock(agent) : ''}<details class="card settings-block" data-block="sources" open>
  <summary><h2>Источники анонсов</h2></summary>
  <p class="hint">
    Их ленты портал показывает в форме новости — по кнопке «Свежие анонсы».
    Выключенный источник остаётся в списке, но не спрашивается.
  </p>
  <ul class="sources">
    ${sources
      .map(
        (source) => `<li>
      <label class="checkbox-row">
        <input type="checkbox" data-source-toggle="${source.id}" ${source.enabled ? 'checked' : ''}>
        <span>${escapeHtml(source.title)}</span>
      </label>
      <span class="meta">${escapeHtml(source.url)}</span>
      <button class="button" type="button" data-source-remove="${source.id}">Убрать</button>
    </li>`
      )
      .join('')}
  </ul>
  <form data-source-form>
    <label>Название
      <input name="title" placeholder="NVIDIA" maxlength="100" required>
    </label>
    <label>Адрес ленты
      <input name="url" placeholder="https://blogs.nvidia.com/feed/" maxlength="500" required>
    </label>
    <div class="form-row">
      <button class="button-brand" type="submit">Добавить источник</button>
    </div>
  </form>
</details>`
    : ''
}`
  });
}
