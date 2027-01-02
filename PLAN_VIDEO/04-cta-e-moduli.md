# CTA, moduli CRM e automazioni

## 1. Modello dati delle CTA

Le CTA vivono nella `definition` del video (JSON Zod, pattern form/checkout), non in una tabella: sono configurazione, si copiano con il video e viaggiano con export/import. Ogni CTA ha un `cta_id` stabile (nanoid) generato alla creazione: etichette e testi si cambiano senza perdere lo storico statistico.

```ts
cta: {
  id: string            // stabile
  label: string         // nome interno per i report
  type: 'button' | 'html' | 'form' | 'product'   // product in fase H
  start_s: number
  end_s: number | null          // null = fino alla fine
  placement: 'below' | 'overlay_bottom' | 'overlay_center'
  pause_on_show: boolean
  sticky: boolean               // una volta apparsa resta, anche tornando indietro
  after_end: boolean            // visibile anche a video finito
  show_once_per_viewer: boolean
  button?: { text, url, new_tab, style }        // colori, raggio, dimensione
  html?: { content }                             // vedi punto 3
  form?: { form_id, mode: 'overlay' | 'below', resume_on_submit: boolean }
  countdown?: { kind: 'relative' | 'absolute', minutes?, deadline?, on_expire: 'hide' | 'text' | 'redirect', text?, url? }
}
```

Momenti chiave (per Reveal Content e automazioni) sono una lista separata nella stessa definition:

```ts
moments: [{ id, name, at_s, fire_once_per_viewer: boolean, live_only: boolean }]
```

Validazioni dell'editor: `start_s < end_s`, tempi entro la durata (avviso, non blocco, per Quick Embed Replace), conflitto di finestre nella stessa posizione segnalato e impedito al salvataggio.

## 2. CTA modulo: il punto di forza

La CTA `form` monta il **widget dei moduli esistente** dentro il player (overlay) o subito sotto:

- Il player inserisce un nodo `div data-amable-form="<id>" data-amable-tenant="<slug>"` fuori dallo Shadow DOM e carica `forms.js` in lazy: si riusa tutto, campi, validazione, Turnstile, rate limit, honeypot, `allowed_domains`, connettori (webhook, Sheets, CAPI, email, app) e automazioni post-submit. Zero logica duplicata.
- Contesto video nel submit: i campi `meta`/`source` del modulo vengono estesi con `video_embed_id` e `video_time_s` (modifica additiva in `packages/forms/src/schema.ts` e `apps/core/src/forms/gateway.ts`). Le submission mostrano "Inviato dal video X al minuto Y" nella scheda contatto.
- Il player ascolta `CustomEvent('amable-form:submitted')` (`packages/forms/src/widget/Form.tsx:245`): chiude l'overlay, riprende il video se `resume_on_submit`, emette `formsubmitted` sull'API di pagina. Con `preventDefault` il redirect del modulo viene soppresso quando il video deve continuare.
- Se il modulo raccoglie l'email, lo spettatore anonimo diventa contatto e le visioni successive dello stesso viewer key vengono collegate.

"Se è solo l'email": si crea un modulo CRM con il solo campo email e lo si aggancia; nessun percorso separato da mantenere.

## 3. Custom HTML

- L'HTML della CTA viene renderizzato in un contenitore **fuori dallo Shadow DOM** (eredita i font della pagina, come si aspetta chi lo scrive) nella posizione scelta.
- Non viene sanitizzato: può contenere script, come nella piattaforma di riferimento. Mitigazioni: permesso dedicato **`videos:html`** (classe publish, di default solo admin; le API key e gli agenti MCP devono riceverlo esplicitamente, `videos:write` da solo non basta: una chiave compromessa non deve poter mettere script sulle pagine dei clienti), avviso fisso nell'editor ("questo codice verrà eseguito sulle pagine che ospitano il video"), anteprima nell'admin **sempre in iframe `sandbox`** così l'editor del CRM non esegue mai codice arbitrario nella sessione admin, audit `videos.updated` con diff della definition. Opzione per CTA "isola l'HTML in un riquadro" (iframe sandbox anche sulla pagina pubblica) per chi non ha bisogno di script.
- Le landing del builder hanno CSP: l'HTML con script inline funziona sulle pagine esterne; sulle landing interne vale la CSP della pagina (documentato nell'editor).

## 4. Exit thumbnail, countdown, scadenza

- **Exit thumbnail**: oggetto nella definition (`exit: { image_file, headline, subline, button? }`). Mostrata su pausa manuale; non su Smart Pause, non a fine video, non quando è aperta una CTA overlay. Immagine caricata come il poster custom.
- **Countdown**: elemento della CTA (vedi schema). `relative` è per spettatore e persiste in localStorage: ricaricare la pagina non azzera il conto. `absolute` usa l'orologio server (offset calcolato dalla risposta `config`) per evitare orologi client sbagliati.
- **Scadenza video**: `expires: { at, mode: 'message' | 'redirect', text?, url? }`. Applicata dal server su `config` e manifest (410), il player mostra il fallback. La lista video in admin mostra il badge "Scade il ...".

## 5. Automazioni ed eventi CRM

Nuovi tipi evento (payload con `contactId`, solo **identità verificate**: link firmato `avk`, modulo inviato, visitatore identificato dal tracker; l'`em` dichiarato non basta, salvo interruttore di workspace, [01-funzionalita.md](01-funzionalita.md) § 3), emessi via outbox (`apps/core/src/crm/events.ts`, `emit()` + `ENGINE.kick`) dal consumer degli eventi video:

| Evento | Quando | Payload |
|---|---|---|
| `video.play` | primo play con audio della sessione | `video_id`, `embed_id`, `page_url` |
| `video.moment_reached` | momento chiave raggiunto | + `moment_name`, `time_s` |
| `video.percent_reached` | 25/50/75/95% | + `percent` |
| `video.completed` | soglia completamento (default 95%) | |
| `video.cta_clicked` | click su CTA | + `cta_id`, `cta_label`, `time_s` |

File da toccare per i trigger (lista verificata sul codice): `packages/core/src/events.ts` (o nuovo modulo), `packages/api-types/src/automation/graph.ts` (tipo + `goalTriggerSchema`), `apps/core/src/automation/graph.ts` (`TRIGGER_EVENTS`), `goals.ts` (`triggerMatches`), `references.ts`, `execution-data.ts` (`triggerFields`), `apps/core/src/mcp/reference/automations.ts`, web `features/automations/lib/{defaults.ts}` + `goal-panel.tsx` + `node-icons.tsx`, i18n `automations-{en,it,es}.ts`.

Deduplica: un evento per (contatto, video, tipo, dettaglio) al giorno, id idempotente su `Engine.ingest`. I webhook in uscita li ricevono gratis: i tipi derivano da `EVENT_TYPES` e diventano sottoscrivibili da soli (`apps/core/src/webhooks/`).

Esempi d'uso che il piano deve rendere possibili senza codice:

1. "Quando guarda il minuto 14:40 → tag `cta-vista` + webhook Zapier" (il caso dello script attuale).
2. "Se completa il video → sposta l'opportunità in fase Chiamata".
3. "Se clicca la CTA ma non compra entro 2 giorni → sequenza email".
