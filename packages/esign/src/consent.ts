import type { EsignLocale } from './types';

/**
 * Electronic signature consent shown above the sign button. The version is
 * stored with the signature: change it whenever the text changes, so the
 * audit trail tells which wording the signer accepted.
 */
export const ESIGN_CONSENT_VERSION = '2026-10-2';

const TEXT: Record<EsignLocale, string> = {
  en:
    'I agree to sign this document with an electronic signature and to be bound by its contents. ' +
    'I consent to the recording of my email address, IP address, device and browser details and the time of each action ' +
    'as evidence of this signature.',
  it:
    'Accetto di firmare questo documento con firma elettronica e di essere vincolato al suo contenuto. ' +
    "Acconsento alla registrazione di indirizzo email, indirizzo IP, dati del dispositivo e del browser e dell'orario di ogni azione " +
    'come prova di questa firma.',
  es:
    'Acepto firmar este documento con firma electrónica y que su contenido sea vinculante para mí. ' +
    'Doy mi consentimiento para que se registren mi dirección de correo electrónico, mi dirección IP, los datos de mi dispositivo y de mi navegador ' +
    'y la hora de cada acción como prueba de esta firma.',
};

export function consentText(locale: EsignLocale): string {
  return TEXT[locale];
}

export { resolvePublicLocale as resolveEsignLocale } from '@amable/i18n/locale';
