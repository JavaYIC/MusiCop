import { splitRomaji } from '../../shared/study/studyKana.js';

const han = /[\p{Script=Han}々〆]/u;

/** A title and lyric may both be written entirely in kanji. Only extend
 * detection when the provider also supplies a compatible reading track. */
export function hasStudyJapanese(
  title: string,
  lines: readonly { text: string; pronunciation?: string }[]
): boolean {
  // A middle dot or a prolonged sound mark alone is not a language signal.
  const hasKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
  if (hasKana.test(title) || lines.some((line) => hasKana.test(line.text))) return true;
  const candidates = lines.filter((line) => line.pronunciation?.trim() && han.test(line.text));
  return (
    candidates.length > 0 &&
    candidates.every((line) => {
      const reading = splitRomaji(line.pronunciation!);
      return reading.length > 0 && reading.every((s) => /^(?:[a-z]{0,2}[aeiou]|[nkstp])$/.test(s));
    })
  );
}
