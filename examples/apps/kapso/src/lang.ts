/** Languages of the screens and of the onboarding result pages. */
export type Lang = 'en' | 'it' | 'es';

/** Language of a locale tag (`es`, `es-MX`); English for the others. */
export const langOf = (locale: string): Lang => {
  const lang = locale.toLowerCase().split(/[-_]/)[0];
  return lang === 'it' || lang === 'es' ? lang : 'en';
};
