const STOP: Record<string, string[]> = {
  es: ['de', 'la', 'que', 'el', 'en', 'y', 'los', 'se', 'del', 'las', 'un', 'por', 'con', 'una', 'su', 'para', 'es', 'al', 'lo', 'como', 'más', 'pero'],
  en: ['the', 'of', 'and', 'to', 'in', 'is', 'that', 'it', 'was', 'for', 'on', 'are', 'as', 'with', 'his', 'they', 'be', 'at', 'this', 'have'],
  fr: ['de', 'la', 'le', 'et', 'les', 'des', 'en', 'un', 'du', 'une', 'que', 'est', 'pour', 'qui', 'dans', 'par', 'sur', 'pas', 'au', 'plus', 'ce'],
  pt: ['de', 'a', 'o', 'que', 'e', 'do', 'da', 'em', 'um', 'para', 'com', 'não', 'uma', 'os', 'no', 'se', 'na', 'por', 'mais', 'as', 'dos', 'ao'],
  it: ['di', 'che', 'e', 'la', 'il', 'un', 'a', 'per', 'in', 'una', 'mi', 'sono', 'ho', 'non', 'ma', 'lo', 'ha', 'le', 'si', 'con', 'della', 'del'],
  de: ['der', 'die', 'und', 'in', 'den', 'von', 'zu', 'das', 'mit', 'sich', 'des', 'auf', 'für', 'ist', 'im', 'dem', 'nicht', 'ein', 'eine', 'als'],
};

/** Good enough to choose a voice: counts common words in a sample of the text. */
export function detectLang(text: string, fallback = 'en'): string {
  const sample = text.slice(0, 20000);
  if (/[\u3040-\u30ff]/.test(sample)) return 'ja';
  if (/[\uac00-\ud7af]/.test(sample)) return 'ko';
  if ((sample.match(/[\u4e00-\u9fff]/g)?.length ?? 0) > sample.length * 0.2) return 'zh';
  if ((sample.match(/[\u0400-\u04ff]/g)?.length ?? 0) > sample.length * 0.3) return 'ru';
  if ((sample.match(/[\u0370-\u03ff]/g)?.length ?? 0) > sample.length * 0.3) return 'el';
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 5) return fallback;
  let best = fallback;
  let top = 0;
  for (const [lang, list] of Object.entries(STOP)) {
    const set = new Set(list);
    let n = 0;
    for (const w of words) if (set.has(w)) n++;
    if (n > top) [top, best] = [n, lang];
  }
  return top / words.length > 0.08 ? best : fallback;
}

export const baseLang = (l: string) => (l || '').toLowerCase().split(/[-_]/)[0];
