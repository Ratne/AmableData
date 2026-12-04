import { createAppBridge } from '@amable/app-bridge';

/** Languages of the screens. */
type Lang = 'en' | 'it' | 'es';

/** Language of a locale tag (`es`, `es-MX`); English for the others. */
const langOf = (locale: string): Lang => {
  const lang = locale.toLowerCase().split(/[-_]/)[0];
  return lang === 'it' || lang === 'es' ? lang : 'en';
};

const TEXT = {
  en: {
    intro:
      'Mapbox suggests addresses while you type on the contact page, with more complete data than the built-in OpenStreetMap search, including streets and house numbers in small towns. Searches use your own Mapbox account: it has a monthly free tier, then bills by its price list. If Mapbox does not answer, OpenStreetMap is used.',
    tokenHint:
      "Create a token under Tokens on account.mapbox.com, with no URL restrictions: requests come from the app's server, not the browser. It is checked with Mapbox and stored encrypted.",
    token: 'Mapbox access token',
    permanent: 'Permanent geocoding',
    permanentHint:
      'Mapbox terms allow keeping results only with permanent geocoding, which is priced apart from the free tier. The CRM stores the chosen address: check costs and terms on the Mapbox site before deciding.',
    save: 'Save',
    remove: 'Remove token',
    configured: (hint: string) => `Token saved (${hint}): address suggestions come from Mapbox.`,
    missing: 'No token yet: address suggestions come from OpenStreetMap.',
    saved: 'Settings saved',
    removed: 'Token removed',
    invalid: 'Mapbox refused this token (it starts with pk. or sk.)',
    unavailable: 'Mapbox did not answer, try again',
    failed: 'Could not save',
  },
  it: {
    intro:
      'Mapbox suggerisce gli indirizzi mentre scrivi nella scheda contatto, con dati più completi della ricerca OpenStreetMap integrata, anche su vie e civici dei piccoli comuni. Le ricerche usano il tuo account Mapbox: offre una quota gratuita mensile, oltre si paga secondo il suo listino. Se Mapbox non risponde si usa OpenStreetMap.',
    tokenHint:
      'Crea un token in Tokens su account.mapbox.com, senza restrizioni URL: le richieste partono dal server dell’app, non dal browser. Viene verificato con Mapbox e salvato cifrato.',
    token: 'Token di accesso Mapbox',
    permanent: 'Geocodifica permanente',
    permanentHint:
      'Le condizioni di Mapbox permettono di conservare i risultati solo con la geocodifica permanente, che ha un listino diverso dalla quota gratuita. Il CRM salva l’indirizzo scelto: verifica costi e condizioni sul sito di Mapbox prima di decidere.',
    save: 'Salva',
    remove: 'Rimuovi token',
    configured: (hint: string) => `Token salvato (${hint}): i suggerimenti arrivano da Mapbox.`,
    missing: 'Nessun token: i suggerimenti arrivano da OpenStreetMap.',
    saved: 'Impostazioni salvate',
    removed: 'Token rimosso',
    invalid: 'Mapbox ha rifiutato questo token (inizia con pk. o sk.)',
    unavailable: 'Mapbox non ha risposto, riprova',
    failed: 'Salvataggio non riuscito',
  },
  es: {
    intro:
      'Mapbox sugiere direcciones mientras escribes en la ficha del contacto, con datos más completos que la búsqueda integrada de OpenStreetMap, también en las calles y los números de localidades pequeñas. Las búsquedas usan tu propia cuenta de Mapbox: tiene una cuota gratuita al mes y después cobra según sus tarifas. Si Mapbox no responde, se usa OpenStreetMap.',
    tokenHint:
      'Crea un token en Tokens, en account.mapbox.com, sin restricciones de URL: las solicitudes salen del servidor de la app, no del navegador. Se comprueba con Mapbox y se guarda cifrado.',
    token: 'Token de acceso de Mapbox',
    permanent: 'Geocodificación permanente',
    permanentHint:
      'Las condiciones de Mapbox solo permiten conservar los resultados con la geocodificación permanente, que tiene tarifas aparte de la cuota gratuita. El CRM guarda la dirección elegida: consulta los precios y las condiciones en el sitio de Mapbox antes de decidir.',
    save: 'Guardar',
    remove: 'Quitar token',
    configured: (hint: string) => `Token guardado (${hint}): las sugerencias vienen de Mapbox.`,
    missing: 'Aún no hay ningún token: las sugerencias vienen de OpenStreetMap.',
    saved: 'Configuración guardada',
    removed: 'Token quitado',
    invalid: 'Mapbox rechazó este token (empieza por pk. o sk.)',
    unavailable: 'Mapbox no respondió, inténtalo de nuevo',
    failed: 'No se pudo guardar',
  },
} satisfies Record<Lang, object>;

const bridge = createAppBridge();
bridge.autoResize();
let t = TEXT.en;

interface Settings {
  configured?: boolean;
  hint?: string | null;
  permanent?: boolean;
  error?: string;
}

async function api(
  method: 'GET' | 'POST',
  body?: unknown,
): Promise<{ status: number; settings: Settings }> {
  const response = await fetch('api/settings', {
    method,
    headers: {
      authorization: `Bearer ${await bridge.sessionToken()}`,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, settings: (await response.json()) as Settings };
}

const status = document.querySelector<HTMLElement>('#status')!;
const form = document.querySelector<HTMLFormElement>('#settings')!;
const tokenInput = form.elements.namedItem('token') as HTMLInputElement;
const permanentInput = form.elements.namedItem('permanent') as HTMLInputElement;
let current: Settings = {};

const show = (settings: Settings) => {
  current = settings;
  status.textContent = settings.configured === true ? t.configured(settings.hint ?? '') : t.missing;
  permanentInput.checked = settings.permanent === true;
};

bridge.onContext((context) => {
  document.body.classList.toggle('dark', context.theme === 'dark');
  t = TEXT[langOf(context.locale)];
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const value = t[node.dataset['i18n'] as keyof typeof t];
    if (typeof value === 'string') node.textContent = value;
  }
  show(current);
});

async function save(body: { token?: string; permanent?: boolean }, done: string): Promise<void> {
  try {
    const { status: code, settings } = await api('POST', body);
    if (code === 422) return bridge.toast(t.invalid, 'error');
    if (code === 502) return bridge.toast(t.unavailable, 'error');
    if (code >= 400) return bridge.toast(t.failed, 'error');
    tokenInput.value = '';
    show(settings);
    bridge.toast(done, 'success');
  } catch {
    bridge.toast(t.failed, 'error');
  }
}

void api('GET').then(({ settings }) => show(settings));
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const token = tokenInput.value.trim();
  void save({ ...(token === '' ? {} : { token }), permanent: permanentInput.checked }, t.saved);
});
document
  .querySelector('#remove')!
  .addEventListener('click', () => void save({ token: '' }, t.removed));
