// Ответы автора агенту роликов: кнопки под черновиком, голосовое, своё видео,
// поправка.
//
// Задача — превратить обновление от Telegram в переход черновика и задачу
// очереди. Здесь ничего долгого: Telegram ждёт ответа на обновление недолго и
// при молчании шлёт его снова, а сборка и модель идут минутами — их делает
// воркер.
//
// Кнопки остаются под черновиком, пока он не выложен или не выброшен: автор
// мог нажать «Надиктую сам», передумать и нажать «Выложить» как есть.
// Вызывается из src/routes/telegram-bot.js.
import { parseButton, isAdmin, answerButton, tellAdmin, backdropKeyboard, closeDraft, ACTIONS } from './agent-bot.js';
import {
  BACKDROP_LIMIT,
  addBackdrop,
  dropBackdrops,
  startBackdrops,
  useBackdrops
} from './agent-backdrops.js';
import { endingFor } from './voice-archive.js';
import { getDraft, moveDraft, draftWaitingFor, needsRecording, OPEN_STATES } from './shorts-agent.js';
import { addJob, JOBS } from '../queue.js';

// Сколько Telegram отдаёт боту через облачный Bot API. Больше — только через
// свой сервер Bot API (TELEGRAM_API_URL), у него предела почти нет.
const CLOUD_FILE_LIMIT = 20 * 1024 * 1024;

/**
 * Видео из сообщения: обычное, кружок или файлом. Файлом — лучший вариант:
 * обычное видео Telegram пережимает, и в ролик ушла бы уже потерянная
 * картинка.
 */
export function videoOf(message) {
  if (message.video) return message.video;
  if (message.video_note) return message.video_note;
  const document = message.document;
  if (document && String(document.mime_type ?? '').startsWith('video/')) return document;
  return null;
}

// Что из присланного файлом ffmpeg прочтёт как картинку.
const IMAGE_FILES = ['image/jpeg', 'image/png', 'image/webp'];

/** Фото из сообщения: самый крупный размер или картинка, присланная файлом. */
function photoOf(message) {
  if (message.photo?.length) return message.photo.at(-1);
  return IMAGE_FILES.includes(message.document?.mime_type) ? message.document : null;
}

/** После кадров нужен голос: ролик за автором, а надиктованного ещё нет. */
const voiceNext = (draft) => draft.byAuthor && draft.voice !== 'author';

/** Просит голосовое. fields — что ещё поменять у черновика этим же шагом. */
async function askVoice(config, pool, draft, fields, fetchImpl) {
  // Есть сохранённая концовка — диктовать её заново незачем.
  const ending = await endingFor(pool, draft.topic);
  const script = { ...draft.script, savedEnding: ending?.id ?? null };
  const moved = await moveDraft(pool, draft.shortId, {
    from: OPEN_STATES,
    to: 'voice_wait',
    fields: { ...fields, script }
  });
  if (!moved) return false;
  const sentences = draft.script.sentences ?? [];
  const text = (ending ? sentences.slice(0, -1) : sentences).join(' ');
  await tellAdmin(
    config,
    `🎙 Пришлите голосовое, до минуты. Начинайте сразу с первой фразы:\n\n${text}` +
      (ending ? `\n\nКонцовку не читайте, добавлю сохранённую: «${ending.text}»` : ''),
    fetchImpl
  );
  return true;
}

async function onButton(config, pool, queue, query, fetchImpl) {
  const button = parseButton(query.data);
  if (!button) return false;
  if (!isAdmin(config, query.from?.id)) {
    await answerButton(config, query.id, 'Эти кнопки — только для автора', fetchImpl);
    return true;
  }

  const draft = await getDraft(pool, button.shortId);
  const closed = () => answerButton(config, query.id, 'Этот черновик уже закрыт', fetchImpl);
  if (!draft) return closed().then(() => true);

  if (button.action === ACTIONS.publish) {
    if (needsRecording(draft)) {
      await answerButton(config, query.id, 'Сначала запишите этот ролик', fetchImpl);
      return true;
    }
    if (!(await moveDraft(pool, draft.shortId, { from: OPEN_STATES, to: 'published' }))) return closed().then(() => true);
    await addJob(queue, JOBS.agentPublish, { shortId: draft.shortId });
    await answerButton(config, query.id, 'Выкладываю', fetchImpl);
    return true;
  }

  if (button.action === ACTIONS.reject) {
    if (!(await moveDraft(pool, draft.shortId, { from: OPEN_STATES, to: 'rejected' }))) return closed().then(() => true);
    await closeDraft(config, draft, '🗑 Выброшено', fetchImpl);
    await answerButton(config, query.id, 'Выброшено', fetchImpl);
    return true;
  }

  if (button.action === ACTIONS.voice) {
    if (!(await askVoice(config, pool, draft, {}, fetchImpl))) return closed().then(() => true);
    await answerButton(config, query.id, '', fetchImpl);
    return true;
  }

  if (button.action === ACTIONS.film) {
    if (!(await moveDraft(pool, draft.shortId, { from: OPEN_STATES, to: 'film_wait' }))) return closed().then(() => true);
    await answerButton(config, query.id, '', fetchImpl);
    await tellAdmin(
      config,
      '🎥 Снимите вертикальное видео по этому тексту, до минуты, и пришлите сюда. Начинайте сразу с первой фразы, ' +
        'лицо крупно, свет спереди. Лучше файлом (скрепка → Файл): так Telegram его не пережмёт. Титры и логотип наложу сам.\n\n' +
        (draft.script.sentences ?? []).join(' '),
      fetchImpl
    );
    return true;
  }

  if (button.action === ACTIONS.backdrop) {
    if (!(await moveDraft(pool, draft.shortId, { from: OPEN_STATES, to: 'backdrop_wait' }))) return closed().then(() => true);
    await startBackdrops(pool, draft.shortId);
    await answerButton(config, query.id, '', fetchImpl);
    await tellAdmin(
      config,
      `🖼 Пришлите фото и видео для фона, до ${BACKDROP_LIMIT} штук: они разделят ролик поровну в том же порядке. ` +
        'Лучше вертикальные и обычным видео, не файлом. Звук из видео уберу. ' +
        (voiceNext(draft)
          ? 'Когда пришлёте всё, нажмите «Дальше: голос», и надиктуете текст.'
          : 'Голос останется прежним. Когда пришлёте всё, нажмите «Собрать».'),
      fetchImpl,
      backdropKeyboard(draft.shortId, voiceNext(draft))
    );
    return true;
  }

  if (button.action === ACTIONS.build || button.action === ACTIONS.plain) {
    if (draft.state !== 'backdrop_wait') return closed().then(() => true);
    const plain = button.action === ACTIONS.plain;
    if (plain) await dropBackdrops(pool, draft.shortId);
    else if (!(await useBackdrops(pool, draft.shortId))) {
      await answerButton(config, query.id, 'Сначала пришлите фото или видео', fetchImpl);
      return true;
    }
    if (voiceNext(draft)) {
      // Прежний вариант «в кадре» закрываем: дальше ролик будет другим.
      if (!needsRecording(draft)) await closeDraft(config, draft, '🖼 Делаем с вашими кадрами', fetchImpl);
      const fields = needsRecording(draft) ? {} : { voice: 'synth', authorFileId: null, botMessageId: null };
      if (!(await askVoice(config, pool, draft, fields, fetchImpl))) return closed().then(() => true);
      await answerButton(config, query.id, '', fetchImpl);
      return true;
    }
    const moved = await rebuild(
      config,
      pool,
      queue,
      draft,
      {
        to: 'rendering',
        // Ролик «Сниму сам» — это видео целиком, фон под него не подложить:
        // дальше текст читает синтезатор, пока автор не надиктует.
        fields: draft.voice === 'film' ? { voice: 'synth', authorFileId: null } : {},
        outcome: plain ? '🎬 Возвращаю обычный фон' : '🖼 Собираю с вашим фоном',
        rewrite: false
      },
      fetchImpl
    );
    await answerButton(config, query.id, moved ? 'Собираю, пришлю через пару минут' : 'Уже собираю', fetchImpl);
    return true;
  }

  if (button.action === ACTIONS.synth) {
    if (!needsRecording(draft) || !OPEN_STATES.includes(draft.state)) return closed().then(() => true);
    const moved = await rebuild(
      config,
      pool,
      queue,
      draft,
      { to: 'rendering', fields: { byAuthor: false }, outcome: '🤖 Озвучиваю сам', rewrite: false },
      fetchImpl
    );
    await answerButton(config, query.id, moved ? 'Собираю, пришлю через пару минут' : 'Уже собираю', fetchImpl);
    return true;
  }

  if (button.action === ACTIONS.redo) {
    if (!(await moveDraft(pool, draft.shortId, { from: OPEN_STATES, to: 'redo_wait' }))) return closed().then(() => true);
    await answerButton(config, query.id, '', fetchImpl);
    await tellAdmin(
      config,
      '🔁 Что поправить? Напишите одним сообщением. Или /skip — просто другой вариант.',
      fetchImpl
    );
    return true;
  }
  return false;
}

/** Пересборка: старое сообщение закрываем, чтобы не нажать его кнопки по ошибке. */
async function rebuild(config, pool, queue, draft, { to, fields, outcome, rewrite }, fetchImpl) {
  const moved = await moveDraft(pool, draft.shortId, { from: [draft.state], to, fields });
  if (!moved) return false;
  await closeDraft(config, draft, outcome, fetchImpl);
  await addJob(queue, JOBS.agentRender, { shortId: draft.shortId, rewrite });
  return true;
}

async function onMessage(config, pool, queue, message, fetchImpl) {
  if (!isAdmin(config, message.from?.id)) return false;

  const video = videoOf(message);
  const photo = photoOf(message);
  if (video || photo) {
    // Видео ждут и «Сниму сам», и «Свой фон»: оно для того, что нажато последним.
    const draft = await draftWaitingFor(pool, video ? ['film_wait', 'backdrop_wait'] : 'backdrop_wait');
    if (!draft) return false;
    if (!config.telegram?.apiUrl && Number((video ?? photo).file_size ?? 0) > CLOUD_FILE_LIMIT) {
      // Черновик остаётся ждать видео: автор пришлёт покороче или сжатое.
      await tellAdmin(
        config,
        '🎥 Файл больше 20 МБ — Telegram не отдаёт боту такие файлы. Пришлите покороче или в меньшем качестве.',
        fetchImpl
      );
      return true;
    }
    if (draft.state === 'backdrop_wait') {
      const { count, first, full } = await addBackdrop(pool, {
        shortId: draft.shortId,
        messageId: message.message_id,
        album: message.media_group_id ?? null,
        kind: video ? 'video' : 'photo',
        fileId: (video ?? photo).file_id
      });
      const go = voiceNext(draft) ? 'Дальше: голос' : 'Собрать';
      if (first) {
        await tellAdmin(
          config,
          full
            ? `🖼 Уже ${count} кадров, больше не возьму. Нажмите «${go}».`
            : message.media_group_id
              ? `🖼 Альбом принял. Пришлите ещё или нажмите «${go}».`
              : `🖼 Кадр принят, всего ${count}. Пришлите ещё или нажмите «${go}».`,
          fetchImpl,
          backdropKeyboard(draft.shortId, voiceNext(draft))
        );
      }
      return true;
    }
    await rebuild(
      config,
      pool,
      queue,
      draft,
      {
        to: 'rendering',
        fields: { voice: 'film', authorFileId: video.file_id },
        outcome: '🎥 Собираю из вашего видео',
        rewrite: false
      },
      fetchImpl
    );
    await tellAdmin(config, '🎥 Видео получено: накладываю титры и логотип — пришлю через пару минут.', fetchImpl);
    return true;
  }

  const voice = message.voice ?? message.audio;
  if (voice) {
    const draft = await draftWaitingFor(pool, 'voice_wait');
    if (!draft) return false;
    await rebuild(
      config,
      pool,
      queue,
      draft,
      {
        to: 'rendering',
        fields: { voice: 'author', authorFileId: voice.file_id },
        outcome: '🎙 Пересобираю с вашим голосом',
        rewrite: false
      },
      fetchImpl
    );
    await tellAdmin(config, '🎙 Голос получен, собираю ролик — пришлю через пару минут.', fetchImpl);
    return true;
  }

  const text = String(message.text ?? '').trim();
  if (!text || (text.startsWith('/') && text !== '/skip')) return false;
  const draft = await draftWaitingFor(pool, 'redo_wait');
  if (!draft) return false;
  await rebuild(
    config,
    pool,
    queue,
    draft,
    {
      to: 'rendering',
      // Переделанный сценарий читает синтезатор: прежнее голосовое автора к
      // новому тексту уже не подходит.
      fields: { instruction: text === '/skip' ? '' : text.slice(0, 1000), voice: 'synth', authorFileId: null },
      outcome: '🔁 Переделываю',
      rewrite: true
    },
    fetchImpl
  );
  await tellAdmin(config, '🔁 Принял, переделываю — пришлю новый вариант через пару минут.', fetchImpl);
  return true;
}

/**
 * Разбирает обновление бота. true — это было агенту, и отвечать «Здравствуйте,
 * этот бот присылает уроки» не нужно.
 */
export async function handleAgentUpdate(config, pool, queue, update, fetchImpl = fetch) {
  if (!queue) return false;
  if (update?.callback_query) return onButton(config, pool, queue, update.callback_query, fetchImpl);
  if (update?.message) return onMessage(config, pool, queue, update.message, fetchImpl);
  return false;
}
