// @vitest-environment jsdom
import { AmableEditor } from '@amable/editor';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('language of the editor toolbar', () => {
  let container: HTMLElement;
  let root: Root;
  const labels = () =>
    [...container.querySelectorAll('[role="toolbar"], [role="toolbar"] button')].map((el) =>
      el.getAttribute('aria-label'),
    );

  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    root.unmount();
    container.remove();
    document.documentElement.lang = '';
    vi.unstubAllGlobals();
  });

  it('follows <html lang>, also when it changes with the editor open', async () => {
    document.documentElement.lang = 'en';
    const uploadImage = () => Promise.resolve('');
    flushSync(() => root.render(createElement(AmableEditor, { uploadImage })));
    expect(labels()).toEqual([
      'toolbar',
      'Undo',
      'Redo',
      'Format text as heading',
      'List options',
      'Blockquote',
      'Code Block',
      'Bold',
      'Italic',
      'Underline',
      'Strike',
      'Code',
      'Highlight',
      'Link',
      'Align left',
      'Align center',
      'Align right',
      'Add image',
    ]);

    // Only the attribute changes, as when the app switches language: nothing renders the editor again.
    document.documentElement.lang = 'it';
    await vi.waitFor(() => expect(labels()).toContain('Grassetto'));
    expect(labels()).toEqual([
      'Barra degli strumenti',
      'Annulla',
      'Ripeti',
      'Formatta il testo come titolo',
      'Opzioni elenco',
      'Citazione',
      'Blocco di codice',
      'Grassetto',
      'Corsivo',
      'Sottolineato',
      'Barrato',
      'Codice',
      'Evidenzia',
      'Link',
      'Allinea a sinistra',
      'Allinea al centro',
      'Allinea a destra',
      'Aggiungi immagine',
    ]);

    document.documentElement.lang = 'es';
    await vi.waitFor(() => expect(labels()).toContain('Negrita'));
    expect(labels()).toEqual([
      'Barra de herramientas',
      'Deshacer',
      'Rehacer',
      'Dar formato de título al texto',
      'Opciones de lista',
      'Cita textual',
      'Bloque de código',
      'Negrita',
      'Cursiva',
      'Subrayado',
      'Tachado',
      'Código',
      'Resaltar',
      'Enlace',
      'Alinear a la izquierda',
      'Alinear al centro',
      'Alinear a la derecha',
      'Añadir imagen',
    ]);
  });

  it('translates the highlight popover and the image upload box', async () => {
    document.documentElement.lang = 'es';
    const uploadImage = () => Promise.resolve('');
    flushSync(() => root.render(createElement(AmableEditor, { uploadImage })));
    const click = (label: string) =>
      flushSync(() => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click());

    click('Resaltar');
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll('[aria-label="Colores de resaltado"] button')].map((el) =>
          el.getAttribute('aria-label'),
        ),
      ).toEqual([
        'Color de resaltado: Fondo verde',
        'Color de resaltado: Fondo azul',
        'Color de resaltado: Fondo rojo',
        'Color de resaltado: Fondo morado',
        'Color de resaltado: Fondo amarillo',
        'Quitar resaltado',
      ]),
    );

    click('Añadir imagen');
    const box = () => container.querySelector('.tiptap-image-upload-content')?.textContent;
    await vi.waitFor(() =>
      expect(box()).toBe(
        'Haz clic para subir o arrastra aquíMáximo 3 archivos, de hasta 5 MB cada uno.',
      ),
    );
    document.documentElement.lang = 'en';
    await vi.waitFor(() =>
      expect(box()).toBe('Click to upload or drag and dropMaximum 3 files, 5MB each.'),
    );
  });
});
