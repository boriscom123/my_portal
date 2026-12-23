// Правописание титров по сценарию.
//
// Автор читает почти по сценарию, а распознавание пишет на слух: «клаут-код»,
// «гидхап». Где сказанное звучит как написанное, берём написанное. Где автор
// сказал иначе — оставляем его слова: титры обязаны совпадать с голосом.
// Вызывается из src/jobs/agent.js.

const LATIN = {
  a: 'а', b: 'п', c: 'к', d: 'т', e: 'е', f: 'ф', g: 'к', h: 'х', i: 'и', j: 'ж', k: 'к', l: 'л', m: 'м',
  n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'ф', w: 'ф', x: 'кс', y: 'и', z: 'с'
};
// Звонкие и глухие на слух путаются чаще всего.
const VOICED = new Map(['бп', 'вф', 'гк', 'дт', 'жш', 'зс', 'ёе', 'йи'].map(([from, to]) => [from, to]));
// Похожесть, с которой слова считаются одним и тем же.
const SAME = 0.6;
// Длиннее — это уже другая мысль, а не ослышка.
const GAP_WORDS = 5;

const plain = (word) => word.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]/gu, '');
const sound = (words) =>
  [...plain(words.join(''))].map((char) => LATIN[char] ?? VOICED.get(char) ?? char).join('');

function similarity(a, b) {
  if (!a || !b) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

/** Пары одинаковых слов по порядку — наибольшая общая подпоследовательность. */
function anchors(said, written) {
  const best = Array.from({ length: said.length + 1 }, () => new Array(written.length + 1).fill(0));
  for (let i = said.length - 1; i >= 0; i -= 1) {
    for (let j = written.length - 1; j >= 0; j -= 1) {
      best[i][j] =
        said[i] && said[i] === written[j]
          ? best[i + 1][j + 1] + 1
          : Math.max(best[i + 1][j], best[i][j + 1]);
    }
  }
  const pairs = [];
  for (let i = 0, j = 0; i < said.length && j < written.length; ) {
    if (said[i] && said[i] === written[j]) pairs.push([i++, j++]);
    else if (best[i + 1][j] >= best[i][j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

/** Исправляет текст реплик по предложениям сценария. Время реплик не меняется. */
export function correctByScript(segments, sentences = []) {
  const said = segments.flatMap((segment, index) =>
    segment.text.split(/\s+/).filter(Boolean).map((word) => ({ word, index }))
  );
  const written = sentences.join(' ').split(/\s+/).filter((word) => plain(word));
  const pairs = anchors(said.map((item) => plain(item.word)), written.map(plain));
  let i = 0;
  let j = 0;
  for (const [nextSaid, nextWritten] of [...pairs, [said.length, written.length]]) {
    const heard = said.slice(i, nextSaid);
    const right = written.slice(j, nextWritten);
    if (
      heard.length && right.length && heard.length <= GAP_WORDS && right.length <= GAP_WORDS &&
      similarity(sound(heard.map((item) => item.word)), sound(right)) >= SAME
    ) {
      // Знак в конце — из речи: паузу автор мог сделать в другом месте.
      const mark = /[^\p{L}\p{N}]*$/u.exec(heard.at(-1).word)[0];
      heard[0].word = right.join(' ').replace(/[^\p{L}\p{N}]*$/u, '') + mark;
      for (const item of heard.slice(1)) item.word = '';
    }
    i = nextSaid + 1;
    j = nextWritten + 1;
  }
  return segments
    .map((segment, index) => ({
      ...segment,
      text: said.filter((item) => item.index === index && item.word).map((item) => item.word).join(' ')
    }))
    .filter((segment) => segment.text);
}
