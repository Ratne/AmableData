import { DEFAULT_LOCALE, matchLocale } from '@amable/i18n/locale';

/** Every ISO 639-1 language code (the deprecated `sh` excluded). */
export const ISO_639_1: readonly string[] = (
  'aa ab ae af ak am an ar as av ay az ba be bg bi bm bn bo br bs ca ce ch co cr cs cu cv cy ' +
  'da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht ' +
  'hu hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky ' +
  'la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny ' +
  'oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss ' +
  'st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo ' +
  'za zh zu'
).split(' ');

/** `code:English:Italiano:Español` for languages missing from Chromium's trimmed ICU data. */
const FALLBACK_TABLE =
  'aa:Afar:Afar:Afar ab:Abkhazian:Abcaso:Abjasio ae:Avestan:Avestico:Avéstico ' +
  'av:Avaric:Avaro:Avar ba:Bashkir:Baschiro:Baskir bi:Bislama:Bislama:Bislama ' +
  'bo:Tibetan:Tibetano:Tibetano ce:Chechen:Ceceno:Checheno ch:Chamorro:Chamorro:Chamorro ' +
  'cr:Cree:Cree:Cree cu:Church Slavic:Slavo ecclesiastico:Eslavo eclesiástico ' +
  'cv:Chuvash:Ciuvascio:Chuvasio dz:Dzongkha:Dzongkha:Dzongkha ff:Fula:Fula:Fula ' +
  'fj:Fijian:Figiano:Fiyiano gv:Manx:Mannese:Manés ho:Hiri Motu:Hiri motu:Hiri motu ' +
  'hz:Herero:Herero:Herero ie:Interlingue:Interlingue:Interlingue ' +
  'ii:Sichuan Yi:Yi del Sichuan:Yi de Sichuán ik:Inupiaq:Inupiak:Inupiaq io:Ido:Ido:Ido ' +
  'iu:Inuktitut:Inuktitut:Inuktitut kg:Kongo:Kongo:Kongo ki:Kikuyu:Kikuyu:Kikuyu ' +
  'kj:Kuanyama:Kuanyama:Kuanyama kl:Kalaallisut:Groenlandese:Groenlandés ' +
  'kr:Kanuri:Kanuri:Kanuri ks:Kashmiri:Kashmiri:Cachemir kv:Komi:Komi:Komi ' +
  'kw:Cornish:Cornico:Córnico li:Limburgish:Limburghese:Limburgués ' +
  'lu:Luba-Katanga:Luba-Katanga:Luba-katanga mh:Marshallese:Marshallese:Marshalés ' +
  'na:Nauru:Nauruano:Nauruano nd:North Ndebele:Ndebele del nord:Ndebele septentrional ' +
  'ng:Ndonga:Ndonga:Ndonga nr:South Ndebele:Ndebele del sud:Ndebele meridional ' +
  'nv:Navajo:Navajo:Navajo oj:Ojibwa:Ojibwe:Ojibwa os:Ossetic:Osseto:Osético pi:Pali:Pali:Pali ' +
  'rn:Rundi:Kirundi:Kirundi sc:Sardinian:Sardo:Sardo ' +
  'se:Northern Sami:Sami del nord:Sami septentrional sg:Sango:Sango:Sango ss:Swati:Swati:Suazi ' +
  'ty:Tahitian:Tahitiano:Tahitiano ve:Venda:Venda:Venda vo:Volapük:Volapük:Volapük ' +
  'za:Zhuang:Zhuang:Zhuang';

const FALLBACK_NAMES = new Map(
  FALLBACK_TABLE.split(/ (?=[a-z]{2}:)/).map((entry) => {
    const [code = '', en = '', it = '', es = ''] = entry.split(':');
    return [code, { en, it, es } as Readonly<Record<string, string>>] as const;
  }),
);

/** Static name when the runtime has no data for `code`; undefined otherwise. */
export function fallbackLanguageName(code: string, uiLocale: string): string | undefined {
  const names = FALLBACK_NAMES.get(code);
  if (!names) return undefined;
  return names[matchLocale(uiLocale) ?? DEFAULT_LOCALE] ?? names[DEFAULT_LOCALE];
}

export interface LanguageOption {
  readonly code: string;
  /** In the UI language. */
  readonly name: string;
  /** In the language itself; empty when it equals `name` or is unknown to the runtime. */
  readonly nativeName: string;
}

const displayNames = new Map<string, Intl.DisplayNames | null>();

function namesIn(locale: string): Intl.DisplayNames | null {
  let names = displayNames.get(locale);
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' });
    } catch {
      names = null;
    }
    displayNames.set(locale, names);
  }
  return names;
}

function lookup(locale: string, code: string): string | undefined {
  try {
    return namesIn(locale)?.of(code) ?? undefined;
  } catch {
    return undefined;
  }
}

const capitalize = (text: string, locale: string) =>
  text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

/** Language (or BCP-47 tag) name in the UI language; the code itself when unknown. */
export function languageName(code: string, uiLocale: string): string {
  const name = lookup(uiLocale, code) ?? fallbackLanguageName(code, uiLocale) ?? lookup('en', code);
  return name ? capitalize(name, uiLocale) : code;
}

export function nativeLanguageName(code: string): string {
  const name = lookup(code, code);
  return name ? capitalize(name, code) : '';
}

/** All ISO 639-1 languages (plus `extra`, e.g. a stored `pt-BR`), sorted by localized name. */
export function languageOptions(uiLocale: string, extra?: string | null): LanguageOption[] {
  const codes = extra && !ISO_639_1.includes(extra) ? [...ISO_639_1, extra] : ISO_639_1;
  const collator = new Intl.Collator(uiLocale);
  return codes
    .map((code) => {
      const name = languageName(code, uiLocale);
      const native = nativeLanguageName(code);
      return { code, name, nativeName: native === name ? '' : native };
    })
    .sort((a, b) => collator.compare(a.name, b.name));
}
