// Сборка вертикального ролика агента из голоса и титров.
//
// Задача — сделать ролик без единого чужого кадра: фон рисует сам ffmpeg
// (медленный градиент в цветах портала), сверху логотип, под ним крупный
// заголовок на первые секунды, ниже середины — титры. Чужие картинки и видео на
// монетизируемых площадках — жалобы правообладателей, поэтому их здесь нет.
//
// Кадр 1080×1920, 30 кадров в секунду — то, что берут все площадки коротких
// видео без пересжатия с потерями.
// Здесь же — сборка из видео, которое снял сам автор («Сниму сам»).
// Вызывается из src/jobs/agent.js.
import { AGENT_LOGO, withLogo } from './logo.js';
import { subtitlesFilter } from './ffmpeg.js';

export const FRAME = { width: 1080, height: 1920, fps: 30 };

// Шрифты из образа (font-dejavu): в них есть кириллица, а без шрифта drawtext
// не нарисует ничего.
const FONT_BOLD = '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf';

// Сколько держится заголовок в начале ролика. Три секунды — зритель успевает
// прочитать пять слов, и они не мешают титрам дальше.
const HEADLINE_SECONDS = 3;

// Пауза между предложениями голоса. Без неё синтезатор читает подряд, без
// дыхания, и титры сменяют друг друга быстрее, чем их успевают прочесть.
export const SENTENCE_GAP_MS = 250;

/** Экранирование пути для фильтров ffmpeg: двоеточие и кавычка там — разделители. */
function escapePath(file) {
  return String(file).replace(/([\\':,[\]])/g, '\\$1');
}

/**
 * Раскладка реплик по предложениям: начало и конец каждого — по настоящей
 * длительности его звука, плюс пауза между ними. Так титры совпадают с
 * голосом без распознавания речи.
 */
export function layoutSentences(sentences, durationsMs, gapMs = SENTENCE_GAP_MS) {
  if (sentences.length !== durationsMs.length) {
    throw new Error('предложений и звуковых кусков должно быть поровну');
  }
  let at = 0;
  return sentences.map((text, index) => {
    const startedMs = at;
    const endedMs = at + Math.round(durationsMs[index]);
    at = endedMs + gapMs;
    return { startedMs, endedMs, text };
  });
}

/**
 * Аргументы ffmpeg для склейки кусков голоса с паузами между ними.
 * Каждый кусок, кроме последнего, дополняется тишиной (apad) и обрезается
 * ровно до своей длины плюс паузы — так шкала титров из layoutSentences
 * совпадает со звуком до миллисекунды.
 */
export function ffmpegArgsForVoice({ inputs, durationsMs, output, gapMs = SENTENCE_GAP_MS }) {
  const filters = inputs.map((_, index) => {
    const last = index === inputs.length - 1;
    const total = (durationsMs[index] + (last ? 0 : gapMs)) / 1000;
    return `[${index}:a]aresample=48000,aformat=channel_layouts=mono,apad,atrim=0:${total.toFixed(3)}[a${index}]`;
  });
  const chain = inputs.map((_, index) => `[a${index}]`).join('');
  return [
    '-hide_banner',
    '-loglevel', 'error',
    ...inputs.flatMap((file) => ['-i', file]),
    '-filter_complex', `${filters.join(';')};${chain}concat=n=${inputs.length}:v=0:a=1[out]`,
    '-map', '[out]',
    '-c:a', 'pcm_s16le',
    '-y',
    output
  ];
}

/**
 * Голос автора для ролика: полное качество и ровная громкость. Записи сделаны
 * в разные дни на разном расстоянии от телефона, а фразы из них стоят рядом.
 * −16 LUFS — привычная громкость речи в коротких роликах.
 */
export function ffmpegArgsForAuthorVoice(input, output) {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-i', input,
    '-vn',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
    '-ar', '48000',
    '-ac', '1',
    '-c:a', 'pcm_s16le',
    '-y',
    output
  ];
}

/**
 * Аргументы ffmpeg для самого ролика.
 * headlineFile — файл с текстом: так в drawtext не приходится экранировать
 * кавычки и двоеточия заголовка, а они в новостях бывают всегда.
 */
export function ffmpegArgsForAgentVideo({ audio, subtitles, headlineFile, durationSeconds, output, backdrop = null }) {
  const { width, height, fps } = FRAME;
  const seconds = Math.max(1, durationSeconds).toFixed(3);
  // Тёмный фон в цветах портала: глубокий синий в фиолетовый. Медленно:
  // быстрое движение утомляет за сорок секунд.
  const background =
    `gradients=s=${width}x${height}:r=${fps}:d=${seconds}:speed=0.008:` +
    'c0=0x0b1026:c1=0x2a1b6b:c2=0x0f3a5f:n=3';
  const chain = [
    'format=yuv420p',
    // Кадры автора бывают светлыми: без затемнения белые титры на них теряются.
    // Не drawbox: на yuv420p он гасит цвет сильнее яркости, и фото сереет.
    ...(backdrop
      ? ['lutyuv=y=16+(val-16)*0.65:u=128+(val-128)*0.65:v=128+(val-128)*0.65']
      : []),
    // Заголовок — под логотипом, крупно, первые секунды.
    `drawtext=fontfile=${FONT_BOLD}:textfile=${escapePath(headlineFile)}:fontsize=84:` +
      'fontcolor=white:line_spacing=18:text_align=center:x=(w-text_w)/2:y=h*0.39:' +
      'box=1:boxcolor=0x000000@0.35:boxborderw=28:' +
      `enable='lt(t\\,${HEADLINE_SECONDS})'`,
    // Титры чуть ниже середины: выше стоят логотип и заголовок, а в самом низу
    // их закрыли бы кнопки площадок. Alignment=2 — от нижнего края, MarginV —
    // отступ от него в долях условной высоты 288: 68 — это 24% кадра. Ниже нельзя:
    // квадратный предпросмотр срезает снизу 22%.
    `subtitles=${escapePath(subtitles)}:force_style='FontName=DejaVu Sans,Bold=1,Fontsize=13,` +
      "PrimaryColour=&HFFFFFF,OutlineColour=&H000000,Outline=1.4,Shadow=0,Alignment=2,MarginV=68,MarginL=20,MarginR=20'"
  ].join(',');
  // Логотип — всё время: ролик, пересланный без подписи, всё равно говорит,
  // откуда он. Он и заменил прежнюю строку с именем канала внизу кадра.
  const video = withLogo(chain, { input: '[0:v]', output: '[v]', place: AGENT_LOGO });

  return [
    '-hide_banner',
    '-loglevel', 'error',
    ...(backdrop ? ['-i', backdrop] : ['-f', 'lavfi', '-i', background]),
    '-i', audio,
    '-filter_complex', video,
    '-map', '[v]',
    '-map', '1:a',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-shortest',
    '-movflags', '+faststart',
    '-y',
    output
  ];
}

// Фото берём с запасом в полтора раза: приближение не должно мылить картинку.
const PHOTO = { width: 1620, height: 2880 };

const cover = (width, height) =>
  `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;

/**
 * Кадр автора для архива: вертикальный, видео без звука и не длиннее минуты —
 * длиннее ролик не бывает, а место на диске общее.
 */
export function ffmpegArgsForBackdropMaster({ input, kind, output }) {
  const { width, height, fps } = FRAME;
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-i', input,
    ...(kind === 'photo'
      ? ['-vf', cover(PHOTO.width, PHOTO.height), '-frames:v', '1', '-q:v', '3']
      : [
          '-t', '60',
          '-an',
          '-vf', `${cover(width, height)},fps=${fps}`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p'
        ]),
    '-y',
    output
  ];
}

/** Кусок подложки нужной длины: фото медленно приближается, видео идёт по кругу. */
export function ffmpegArgsForBackdropPart({ input, kind, seconds, output }) {
  const { width, height, fps } = FRAME;
  const frames = Math.max(1, Math.round(seconds * fps));
  const zoom =
    `zoompan=z='1+0.12*on/${frames}':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':` +
    `d=${frames}:s=${width}x${height}:fps=${fps}`;
  return [
    '-hide_banner',
    '-loglevel', 'error',
    ...(kind === 'photo' ? [] : ['-stream_loop', '-1']),
    '-i', input,
    '-an',
    '-vf', kind === 'photo' ? `${zoom},setsar=1` : `fps=${fps}`,
    '-frames:v', String(frames),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-video_track_timescale', '15360',
    '-y',
    output
  ];
}

/**
 * Аргументы ffmpeg для ролика из видео автора.
 *
 * Кадр приводится к 1080×1920: вертикальное видео телефона просто
 * масштабируется, горизонтальное или квадратный кружок режется по центру —
 * чёрные поля выглядят перезаливом с другого сервиса. Титры — внизу, как у
 * нарезок из уроков: в середине кадра лицо автора. Сверху — логотип.
 * Поворот, записанный телефоном пометкой, ffmpeg применяет при чтении сам.
 */
export function ffmpegArgsForAuthorFilm({ input, subtitles, output, style = {} }) {
  const { width, height, fps } = FRAME;
  const chain = [
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    'setsar=1',
    `fps=${fps}`,
    subtitlesFilter(subtitles, style)
  ].join(',');
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-i', input,
    '-vf', withLogo(chain),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-movflags', '+faststart',
    '-y',
    output
  ];
}

/**
 * Делит заголовок на строки по словам: drawtext сам не переносит, а строка в
 * тридцать знаков шрифтом 84 вылезает за край кадра.
 */
export function wrapHeadline(text, maxChars = 16) {
  const lines = [];
  let current = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (current && `${current} ${word}`.length > maxChars) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines.join('\n');
}
