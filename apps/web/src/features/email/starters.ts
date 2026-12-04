import type { TiptapDocument, TiptapMark, TiptapNode } from '@amable/email-render';
import type { Locale } from '@amable/i18n/client';
import { isDark } from './import-values';

/**
 * Ready-made templates: example texts to rewrite, with colors, font and logo
 * of the workspace brand (colors by name, so they follow it when it changes).
 */

export const STARTER_IDS = [
  'newsletter',
  'welcome',
  'promotion',
  'event',
  'receipt',
  'plain',
] as const;
export type StarterId = (typeof STARTER_IDS)[number];

interface StarterOptions {
  readonly locale: Locale;
  readonly unsubscribeLabel: string;
  /** The brand has a logo: without one the image would leave a hole. */
  readonly logo: boolean;
  /** Primary color of the brand: the text on it must be readable. */
  readonly primaryColor: string;
}

/** Where the buttons lead until the author writes the real address. */
const LINK = 'https://example.com';
const WHITE = '#ffffff';
const INK = '#111827';

type Inline = string | TiptapNode;
const text = (value: string, ...marks: TiptapMark[]): TiptapNode => ({
  type: 'text',
  text: value,
  ...(marks.length > 0 ? { marks } : {}),
});
const inline = (parts: readonly Inline[]): TiptapNode[] =>
  parts.map((part) => (typeof part === 'string' ? text(part) : part));
const p = (...parts: Inline[]): TiptapNode => ({ type: 'paragraph', content: inline(parts) });
const centered = (node: TiptapNode): TiptapNode => ({
  ...node,
  attrs: { ...node.attrs, textAlign: 'center' },
});
const h = (level: 1 | 2 | 3, ...parts: Inline[]): TiptapNode => ({
  type: 'heading',
  attrs: { level },
  content: inline(parts),
});
const bold = (value: string): TiptapNode => text(value, { type: 'bold' });
const sized = (value: string, fontSize: number, ...marks: TiptapMark[]): TiptapNode =>
  text(value, ...marks, {
    type: 'textStyle',
    attrs: { color: null, fontSize: `${String(fontSize)}px` },
  });
const link = (value: string): TiptapNode => text(value, { type: 'link', attrs: { href: LINK } });
const name = (fallback: string): TiptapNode => ({
  type: 'liquidVariable',
  attrs: { path: 'contact.first_name', fallback },
});
const button = (label: string, attrs: Record<string, unknown> = {}): TiptapNode => ({
  type: 'emailButton',
  attrs: { label, href: LINK, ...attrs },
});
const section = (attrs: Record<string, unknown>, ...content: TiptapNode[]): TiptapNode => ({
  type: 'emailSection',
  attrs,
  content,
});
const card = (...content: TiptapNode[]): TiptapNode => ({
  type: 'emailColumn',
  attrs: { backgroundColor: 'soft', padding: 20, borderRadius: 8 },
  content,
});
const column = (...content: TiptapNode[]): TiptapNode => ({ type: 'emailColumn', content });
const columns = (attrs: Record<string, unknown>, ...content: TiptapNode[]): TiptapNode => ({
  type: 'emailColumns',
  attrs,
  content,
});
const list = (type: 'bulletList' | 'orderedList', ...items: Inline[][]): TiptapNode => ({
  type,
  content: items.map((item) => ({ type: 'listItem', content: [p(...item)] })),
});
const rule: TiptapNode = { type: 'horizontalRule' };
/** A row of two values that stays a row on phones. */
const row = (label: TiptapNode, value: TiptapNode): TiptapNode =>
  columns(
    { widths: [2, 1], stack: false },
    column(p(label)),
    column({ type: 'paragraph', attrs: { textAlign: 'right' }, content: [value] }),
  );

/** The section in the primary color and its button, readable on a light brand too. */
const onColor = (dark: boolean) => ({
  primary: { width: 'full', backgroundColor: 'primary', textColor: dark ? WHITE : INK },
  onPrimary: dark
    ? { backgroundColor: WHITE, textColor: 'primary' }
    : { backgroundColor: INK, textColor: WHITE },
});
const soft = { width: 'full', backgroundColor: 'soft' };

type Body = Readonly<
  Record<StarterOptions['locale'], (tone: ReturnType<typeof onColor>) => readonly TiptapNode[]>
>;

const BODIES: Readonly<Record<StarterId, Body>> = {
  newsletter: {
    it: ({ primary }) => [
      section(
        primary,
        centered(h(1, 'Le novità del mese')),
        centered(p('Tre cose da leggere con calma, scelte per te.')),
      ),
      p('Ciao ', name('a te'), ','),
      p(
        'questo mese abbiamo lavorato a due novità e vogliamo raccontartele. Scrivi qui due o tre righe di apertura.',
      ),
      columns(
        { stack: true },
        card(
          h(3, 'La prima notizia'),
          p('Spiega in poche frasi cosa è successo e perché interessa a chi legge.'),
          p(link('Leggi tutto')),
        ),
        card(
          h(3, 'La seconda notizia'),
          p('Un altro aggiornamento breve. Se serve, aggiungi una colonna o un’immagine.'),
          p(link('Leggi tutto')),
        ),
      ),
      h(2, 'Da segnare in agenda'),
      list(
        'bulletList',
        [bold('12 marzo'), ' incontro aperto a tutti'],
        [bold('28 marzo'), ' ultimo giorno per iscriversi'],
      ),
      button('Vai al sito'),
    ],
    en: ({ primary }) => [
      section(
        primary,
        centered(h(1, 'This month’s news')),
        centered(p('Three things worth a slow read, picked for you.')),
      ),
      p('Hi ', name('there'), ','),
      p(
        'this month we worked on two things we want to tell you about. Write two or three opening lines here.',
      ),
      columns(
        { stack: true },
        card(
          h(3, 'The first story'),
          p('Say in a few sentences what happened and why it matters to the reader.'),
          p(link('Read more')),
        ),
        card(
          h(3, 'The second story'),
          p('Another short update. Add a column or an image if you need one.'),
          p(link('Read more')),
        ),
      ),
      h(2, 'Save the date'),
      list(
        'bulletList',
        [bold('12 March'), ' open meeting for everyone'],
        [bold('28 March'), ' last day to sign up'],
      ),
      button('Visit the website'),
    ],
    es: ({ primary }) => [
      section(
        primary,
        centered(h(1, 'Las novedades del mes')),
        centered(p('Tres lecturas para disfrutar con calma, elegidas para ti.')),
      ),
      p('Hola, ', name('qué tal'), ':'),
      p(
        'Este mes trabajamos en dos novedades y queremos contártelas. Escribe aquí dos o tres líneas de introducción.',
      ),
      columns(
        { stack: true },
        card(
          h(3, 'La primera noticia'),
          p('Explica en pocas frases qué pasó y por qué le interesa a quien lee.'),
          p(link('Leer más')),
        ),
        card(
          h(3, 'La segunda noticia'),
          p('Otra novedad breve. Si lo necesitas, añade una columna o una imagen.'),
          p(link('Leer más')),
        ),
      ),
      h(2, 'Reserva la fecha'),
      list(
        'bulletList',
        [bold('12 de marzo'), ' encuentro abierto al público'],
        [bold('28 de marzo'), ' último día para inscribirte'],
      ),
      button('Visitar el sitio web'),
    ],
  },
  welcome: {
    it: () => [
      centered(h(1, 'Ti diamo il benvenuto')),
      p('Ciao ', name('a te'), ','),
      p(
        'grazie per l’iscrizione. Da qui in poi riceverai solo quello che ti abbiamo promesso, senza email inutili.',
      ),
      section(
        soft,
        h(3, 'Per cominciare'),
        list(
          'orderedList',
          ['Completa il tuo profilo'],
          ['Guarda la guida di cinque minuti'],
          ['Rispondi a questa email se hai una domanda'],
        ),
      ),
      button('Inizia da qui'),
      p('A presto,'),
      p('Il tuo nome'),
    ],
    en: () => [
      centered(h(1, 'Welcome aboard')),
      p('Hi ', name('there'), ','),
      p(
        'thanks for signing up. From now on you will get only what we promised, and no useless emails.',
      ),
      section(
        soft,
        h(3, 'First steps'),
        list(
          'orderedList',
          ['Complete your profile'],
          ['Watch the five-minute guide'],
          ['Reply to this email if you have a question'],
        ),
      ),
      button('Start here'),
      p('Talk soon,'),
      p('Your name'),
    ],
    es: () => [
      centered(h(1, 'Te damos la bienvenida')),
      p('Hola, ', name('qué tal'), ':'),
      p(
        'Gracias por registrarte. A partir de ahora recibirás solo lo que te prometimos, sin correos innecesarios.',
      ),
      section(
        soft,
        h(3, 'Primeros pasos'),
        list(
          'orderedList',
          ['Completa tu perfil'],
          ['Mira la guía de cinco minutos'],
          ['Responde a este correo si tienes alguna pregunta'],
        ),
      ),
      button('Empezar aquí'),
      p('Hasta pronto,'),
      p('Tu nombre'),
    ],
  },
  promotion: {
    it: ({ primary, onPrimary }) => [
      section(
        { ...primary, paddingTop: 48, paddingBottom: 40 },
        centered(p(sized('20% di sconto', 48, { type: 'bold' }))),
        centered(p(sized('Su tutto il catalogo, fino a domenica.', 18))),
        button('Approfittane ora', { ...onPrimary, size: 'large' }),
      ),
      columns(
        { stack: true, gap: 24 },
        column(centered(h(3, 'Spedizione rapida')), centered(p('A casa tua in due giorni.'))),
        column(centered(h(3, 'Reso gratuito')), centered(p('Hai trenta giorni per ripensarci.'))),
        column(centered(h(3, 'Assistenza vera')), centered(p('Rispondiamo in giornata.'))),
      ),
      section(soft, centered(p('Usa il codice ', bold('GRAZIE20'), ' al momento del pagamento.'))),
      centered(
        p(sized('Offerta valida fino a domenica, non cumulabile con altre promozioni.', 12)),
      ),
    ],
    en: ({ primary, onPrimary }) => [
      section(
        { ...primary, paddingTop: 48, paddingBottom: 40 },
        centered(p(sized('20% off', 48, { type: 'bold' }))),
        centered(p(sized('On the whole catalogue, until Sunday.', 18))),
        button('Shop now', { ...onPrimary, size: 'large' }),
      ),
      columns(
        { stack: true, gap: 24 },
        column(centered(h(3, 'Fast delivery')), centered(p('At your door in two days.'))),
        column(centered(h(3, 'Free returns')), centered(p('Thirty days to change your mind.'))),
        column(centered(h(3, 'Real support')), centered(p('We reply the same day.'))),
      ),
      section(soft, centered(p('Use the code ', bold('THANKS20'), ' at checkout.'))),
      centered(
        p(sized('Offer valid until Sunday. It cannot be combined with other promotions.', 12)),
      ),
    ],
    es: ({ primary, onPrimary }) => [
      section(
        { ...primary, paddingTop: 48, paddingBottom: 40 },
        centered(p(sized('20% de descuento', 48, { type: 'bold' }))),
        centered(p(sized('En todo el catálogo, hasta el domingo.', 18))),
        button('Comprar ahora', { ...onPrimary, size: 'large' }),
      ),
      columns(
        { stack: true, gap: 24 },
        column(centered(h(3, 'Envío rápido')), centered(p('En tu casa en dos días.'))),
        column(
          centered(h(3, 'Devolución gratuita')),
          centered(p('Tienes treinta días para cambiar de opinión.')),
        ),
        column(centered(h(3, 'Atención de verdad')), centered(p('Respondemos el mismo día.'))),
      ),
      section(soft, centered(p('Usa el código ', bold('GRACIAS20'), ' al pagar.'))),
      centered(
        p(sized('Oferta válida hasta el domingo. No se puede combinar con otras promociones.', 12)),
      ),
    ],
  },
  event: {
    it: ({ primary }) => [
      section(
        soft,
        centered(p(bold('Invito'))),
        centered(h(1, 'Una giornata insieme')),
        centered(p('Incontri, laboratori e tempo per conoscersi.')),
      ),
      section(
        primary,
        columns(
          { stack: true },
          column(h(3, 'Quando'), p('Sabato 12 marzo, dalle 10 alle 17')),
          column(h(3, 'Dove'), p('Via Roma 1, Bologna')),
        ),
      ),
      p('Ciao ', name('a te'), ','),
      p('ci farebbe piacere averti con noi. I posti sono pochi: conferma entro il 5 marzo.'),
      h(3, 'Il programma'),
      list(
        'bulletList',
        [bold('10:00'), ' accoglienza e caffè'],
        [bold('11:00'), ' laboratorio'],
        [bold('15:00'), ' visita guidata'],
      ),
      button('Riserva il posto'),
    ],
    en: ({ primary }) => [
      section(
        soft,
        centered(p(bold('Invitation'))),
        centered(h(1, 'A day together')),
        centered(p('Talks, workshops and time to meet.')),
      ),
      section(
        primary,
        columns(
          { stack: true },
          column(h(3, 'When'), p('Saturday 12 March, 10am to 5pm')),
          column(h(3, 'Where'), p('12 High Street, London')),
        ),
      ),
      p('Hi ', name('there'), ','),
      p('we would love to have you with us. Places are limited: confirm by 5 March.'),
      h(3, 'The programme'),
      list(
        'bulletList',
        [bold('10:00'), ' welcome and coffee'],
        [bold('11:00'), ' workshop'],
        [bold('15:00'), ' guided tour'],
      ),
      button('Reserve your place'),
    ],
    es: ({ primary }) => [
      section(
        soft,
        centered(p(bold('Invitación'))),
        centered(h(1, 'Un día para compartir')),
        centered(p('Charlas, talleres y tiempo para conocernos.')),
      ),
      section(
        primary,
        columns(
          { stack: true },
          column(h(3, 'Cuándo'), p('Sábado 12 de marzo, de 10:00 a 17:00')),
          column(h(3, 'Dónde'), p('Calle Mayor 1, Madrid')),
        ),
      ),
      p('Hola, ', name('qué tal'), ':'),
      p(
        'Nos encantaría contar contigo. Los lugares son limitados: confirma a más tardar el 5 de marzo.',
      ),
      h(3, 'El programa'),
      list(
        'bulletList',
        [bold('10:00'), ' bienvenida y café'],
        [bold('11:00'), ' taller'],
        [bold('15:00'), ' visita guiada'],
      ),
      button('Reservar mi lugar'),
    ],
  },
  receipt: {
    it: () => [
      h(1, 'Grazie per il tuo acquisto'),
      p('Ciao ', name('a te'), ','),
      p('abbiamo ricevuto il tuo ordine. Ecco il riepilogo.'),
      rule,
      row(text('Primo prodotto'), text('40,00 €')),
      row(text('Secondo prodotto'), text('25,00 €')),
      row(text('Spedizione'), text('5,00 €')),
      rule,
      row(bold('Totale'), bold('70,00 €')),
      button('Vedi l’ordine'),
      section(soft, p('Qualcosa non torna? Rispondi a questa email e lo sistemiamo.')),
    ],
    en: () => [
      h(1, 'Thank you for your purchase'),
      p('Hi ', name('there'), ','),
      p('we have received your order. Here is the summary.'),
      rule,
      row(text('First product'), text('€40.00')),
      row(text('Second product'), text('€25.00')),
      row(text('Delivery'), text('€5.00')),
      rule,
      row(bold('Total'), bold('€70.00')),
      button('View your order'),
      section(soft, p('Something not right? Reply to this email and we will fix it.')),
    ],
    es: () => [
      h(1, 'Gracias por tu compra'),
      p('Hola, ', name('qué tal'), ':'),
      p('Recibimos tu pedido. Este es el resumen.'),
      rule,
      row(text('Primer producto'), text('40,00 €')),
      row(text('Segundo producto'), text('25,00 €')),
      row(text('Envío'), text('5,00 €')),
      rule,
      row(bold('Total'), bold('70,00 €')),
      button('Ver el pedido'),
      section(soft, p('¿Algo no está bien? Responde a este correo y lo solucionamos.')),
    ],
  },
  plain: {
    it: () => [
      p('Ciao ', name('a te'), ','),
      p('ti scrivo per una cosa sola. Raccontala qui, come faresti in una email scritta a mano.'),
      p('Se vuoi saperne di più, trovi tutto ', link('in questa pagina'), '.'),
      p('Rispondi pure a questa email: leggo tutto io.'),
      p('Il tuo nome'),
    ],
    en: () => [
      p('Hi ', name('there'), ','),
      p(
        'I am writing about one thing only. Tell it here, as you would in an email written by hand.',
      ),
      p('If you want to know more, it is all ', link('on this page'), '.'),
      p('Feel free to reply: I read everything myself.'),
      p('Your name'),
    ],
    es: () => [
      p('Hola, ', name('qué tal'), ':'),
      p('Te escribo por una sola cosa. Cuéntala aquí, como en un correo escrito a mano.'),
      p('Si quieres saber más, encontrarás todo ', link('en esta página'), '.'),
      p('Puedes responder a este correo: leo todos los mensajes.'),
      p('Tu nombre'),
    ],
  },
};

export function starterDocument(id: StarterId, options: StarterOptions): TiptapDocument {
  const withLogo = options.logo && id !== 'plain';
  return {
    type: 'doc',
    content: [
      ...(withLogo ? [{ type: 'image', attrs: { src: '', logo: true } }] : []),
      ...BODIES[id][options.locale](onColor(isDark(options.primaryColor))),
      {
        type: 'emailFooter',
        attrs: { unsubscribeLabel: options.unsubscribeLabel },
        content: [{ type: 'paragraph' }],
      },
    ],
  };
}
