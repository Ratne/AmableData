/// <reference types="node" />
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { envelope } from '../../app-bridge/src/protocol';

/** The parts of a page the tests look at (jsdom is a dev dependency of the CRM's web app). */
interface Page extends Window {
  eval(code: string): void;
  MessageEvent: typeof MessageEvent;
  Element: typeof Element;
}
const root = new URL('../../../', import.meta.url);
const { JSDOM } = createRequire(new URL('apps/web/package.json', root))('jsdom') as {
  JSDOM: new (html: string, options: Record<string, unknown>) => { window: Page };
};

const HOST = 'https://crm.test';

export interface ScreenRun {
  readonly document: Document;
  /** Messages the screen sent to the CRM (toasts, resizes…). */
  readonly sent: ReadonlyArray<{ type?: string; message?: string }>;
  /** Waits for the answers the screen asked for. */
  settle(): Promise<void>;
}

/**
 * Runs the script of an app page as a browser would: bundled from `entry`, in
 * the HTML the app serves, with `locale` coming from the CRM like any user's
 * language. `answers` are the JSON answers of the app's backend, by path.
 */
export async function runScreen(
  entry: URL,
  options: { html: string; locale?: string; answers?: Readonly<Record<string, unknown>> },
): Promise<ScreenRun> {
  const bundle = await build({
    entryPoints: [fileURLToPath(entry)],
    bundle: true,
    format: 'iife',
    write: false,
    logLevel: 'silent',
    alias: {
      '@amable/app-bridge': fileURLToPath(new URL('packages/app-bridge/src/index.ts', root)),
    },
  });
  const token = `x.${btoa(JSON.stringify({ exp: 4_102_444_800 }))}.x`;
  const { window } = new JSDOM(options.html.replace(/<script[^>]* src=[^>]*><\/script>/g, ''), {
    url: `https://app.test/ui?host=${encodeURIComponent(HOST)}&session_token=${token}`,
    runScripts: 'outside-only',
  });
  const sent: Array<{ type?: string; message?: string }> = [];
  Object.assign(window, {
    postMessage: (message: { type?: string }) => void sent.push(message),
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    fetch: async (input: string) => {
      const path = new URL(input, 'https://app.test/').pathname;
      return Response.json(options.answers?.[path] ?? {});
    },
  });
  window.Element.prototype.scrollIntoView = () => undefined;
  window.eval(bundle.outputFiles[0]!.text);
  if (options.locale !== undefined) {
    const data = envelope({ type: 'context', context: { locale: options.locale, theme: 'light' } });
    window.dispatchEvent(
      new window.MessageEvent('message', { origin: HOST, source: window, data }),
    );
  }
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
  await settle();
  return { document: window.document, sent, settle };
}

/** The translated elements of a screen: their text by `data-i18n` key. */
export const translated = (document: Document): Record<string, string | null> =>
  Object.fromEntries(
    [...document.querySelectorAll('[data-i18n]')].map((node) => [
      node.getAttribute('data-i18n'),
      node.textContent,
    ]),
  );

/** The English texts of a manifest that have no `lang` version. */
export function untranslated(manifest: unknown, lang: string): string[] {
  if (typeof manifest !== 'object' || manifest === null) return [];
  const text = manifest as Record<string, unknown>;
  if (typeof text['en'] === 'string') return typeof text[lang] === 'string' ? [] : [text['en']];
  return Object.values(text).flatMap((value) => untranslated(value, lang));
}
