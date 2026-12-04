import { createAppBridge } from '@amable/app-bridge';

/** Runs inside the CRM iframe: talks to the CRM page through the bridge, to your backend with the session token. */

/** The texts of the screen, by language. To add one, add its block here and its texts in manifest.json. */
const TEXT = {
  en: { greeting: 'Greeting', save: 'Save', saved: 'Saved', failed: 'Could not save' },
  it: { greeting: 'Saluto', save: 'Salva', saved: 'Salvato', failed: 'Salvataggio non riuscito' },
  es: { greeting: 'Saludo', save: 'Guardar', saved: 'Guardado', failed: 'No se pudo guardar' },
};
const texts = new Map(Object.entries(TEXT));
let t = TEXT.en;

const bridge = createAppBridge();
bridge.autoResize();
bridge.onContext((context) => {
  document.body.classList.toggle('dark', context.theme === 'dark');
  // The user's language, with or without a country (`es`, `es-MX`); English when the app does not have it.
  t = texts.get(context.locale.toLowerCase().split(/[-_]/)[0] ?? '') ?? TEXT.en;
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    node.textContent = t[node.dataset['i18n'] as keyof typeof t];
  }
});

async function api(method: 'GET' | 'POST', body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch('api/settings', {
    method,
    headers: { authorization: `Bearer ${await bridge.sessionToken()}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  return (await response.json()) as Record<string, unknown>;
}

const form = document.querySelector<HTMLFormElement>('#settings');
if (form !== null) {
  const greeting = form.elements.namedItem('greeting') as HTMLInputElement;
  void api('GET').then((settings) => {
    greeting.value = typeof settings['greeting'] === 'string' ? settings['greeting'] : '';
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    api('POST', { greeting: greeting.value })
      .then(() => bridge.toast(t.saved, 'success'))
      .catch(() => bridge.toast(t.failed, 'error'));
  });
}
