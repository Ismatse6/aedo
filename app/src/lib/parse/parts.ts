const ORDINAL = '(?:[IVXLCDM]{1,7}|\\d{1,3}|[A-Z]|PRELIMINAR|[ÚU]NIC[OA]|PRIMER[OA]?|SEGUND[OA]|TERCER[OA]?|CUART[OA]|QUINT[OA]|SEXT[OA]|S[ÉE]PTIM[OA]|OCTAV[OA]|NOVEN[OA]|D[ÉE]CIM[OA]|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN)';
/** The parts of laws and books are told by their words, since they are often printed like the rest of the text. */
export const PART = new RegExp(`^(?:T[ÍI]TULO|CAP[ÍI]TULO|LIBRO|PARTE|ANEXO|TITLE|CHAPTER|BOOK|PART|ANNEX|APPENDIX)\\s+${ORDINAL}(?:\\.?ª|\\.?º)?(?:$|[.:\\s–—-])`, 'iu');
export const SECTION = new RegExp(
  `^(?:(?:SECCI[ÓO]N|SECTION)\\s+${ORDINAL}(?:$|[.:\\s–—-])|(?:ART[ÍI]CULO|ARTICLE)\\s+(?:\\d{1,4}|[ÚU]NICO|${ORDINAL})(?:\\s(?:bis|ter|qu[áa]ter))?(?:$|[.:]|\\s[–—-])|DISPOSICI[ÓO]N\\s(?:ADICIONAL|TRANSITORIA|FINAL|DEROGATORIA)\\b)`,
  'iu',
);
export const OPENING = /^(?:pre[áa]mbulo|exposici[óo]n de motivos|pr[óo]logo|ep[íi]logo|prefacio|preamble|prologue|epilogue|foreword|preface)$/iu;
