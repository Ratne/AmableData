# Embed e script di pagina

## 1. Codice embed

Generato dalla scheda "Incorpora" del video (e da `GET /videos/{id}/embed` via API):

```html
<!-- Video: Presentazione Gennaio -->
<div data-amable-video="ve_M6MsP5rgC3o9USVh" data-amable-tenant="acme"
     style="max-width:900px;margin:0 auto"></div>
<script async src="https://edge.example.com/video.js"></script>
```

- Stesso pattern dei moduli e del checkout: `div` con attributi + script asincrono, scansione con MutationObserver (`startScanning`), quindi funziona anche se il div viene aggiunto dopo (page builder, tab, popup).
- Più video sulla stessa pagina: un solo script, più div.
- L'URL dello script usa il dominio scelto nella scheda (dominio di sistema dell'installazione o dominio collegato del cliente): il codice mostrato è sempre assoluto, mai relativo (correzione del difetto della versione precedente).
- Variante iframe per piattaforme che vietano gli script (alcuni editor email/landing chiusi):

```html
<iframe src="https://edge.example.com/vd/acme/ve_M6MsP5rgC3o9USVh/frame"
        style="width:100%;aspect-ratio:16/9;border:0" allow="autoplay; fullscreen"></iframe>
```

  Limiti della variante iframe, detti esplicitamente nella UI: niente Reveal Content sulla pagina, niente API JavaScript, e resume/ReVisit vivono nello storage dell'origin dell'iframe (partizionato dai browser), quindi non si condividono con l'embed inline. La pagina `/frame` imposta `frame-ancestors` secondo i domini autorizzati del video (tutti, se il video è pubblico) e passa dagli stessi controlli di dominio e scadenza.

## 2. API JavaScript della pagina (`window.amableVideo`)

Convenzione allineata a `window.amableCheckout`. Disponibile dopo il caricamento del loader; per codice che può girare prima, coda di callback:

```html
<script>
window.amableVideo = window.amableVideo || { q: [], ready: function (f) { this.q.push(f) } };
</script>
```

### Interfaccia

```ts
amableVideo.ready(fn)                      // fn(api) quando il loader è pronto
api.get(embedId): PlayerHandle | null      // player montato
api.on(embedId, evento, fn): () => void    // sottoscrizione, ritorna l'unsubscribe

PlayerHandle:
  getCurrentTime(): number                 // secondi reali
  getDuration(): number
  isPaused(): boolean
  isMuted(): boolean
  play(); pause()
  seekTo(s: number)                        // rifiutato se la seeking bar è spenta per lo spettatore
  on(evento, fn): () => void
```

### Eventi

| Evento | Payload | Quando |
|---|---|---|
| `ready` | `{duration}` | player montato, config caricata |
| `previewstart` | | partito l'autoplay muto |
| `play` | `{resumedFrom?}` | prima riproduzione con audio (il "vero" play) |
| `pause`, `ended` | `{time}` | |
| `time` | `{time, percent}` | ogni secondo, tempo reale |
| `moment` | `{name, time}` | raggiunto un momento chiave configurato |
| `ctashown`, `ctaclicked` | `{ctaId, time}` | |
| `formsubmitted` | `{formId, submissionId}` | CTA modulo inviata |
| `revealed` | `{name}` | contenuto rivelato |

## 3. Lo script che sostituisce quello usato oggi

Caso d'uso attuale dell'utente (CTA al secondo 880 + webhook con l'email presa dall'URL), in tre modi dal più semplice al più flessibile.

### A. Senza codice (consigliato)

1. Nel CRM, sul video: momento chiave `cta_principale` a `14:40`.
2. Nella pagina, sull'elemento da far comparire: `data-amable-show-at="ve_XXXX:880"` (o il blocco "Mostra al minuto" nelle landing interne).
3. Per il "webhook a Zapier": non serve più. Se il link della pagina arriva dalle email del CRM con `?avk=` (o l'interruttore "considera affidabile em" è acceso), lo spettatore è collegato al contatto e il momento genera l'evento `video.moment_reached` nel CRM: automazione, tag, webhook in uscita (`apps/core/src/webhooks/`) verso Zapier se proprio serve, con firma e retry inclusi.

### B. Attributi + un rigo di HTML

```html
<div id="pulsante_nascosto" data-amable-show-at="ve_M6MsP5rgC3o9USVh:880" hidden>
  ... CTA ...
</div>
```

### C. JavaScript completo (equivalente 1:1 del vecchio script)

```html
<script>
window.amableVideo = window.amableVideo || { q: [], ready: function (f) { this.q.push(f) } };
amableVideo.ready(function (api) {
  var EMBED = 've_M6MsP5rgC3o9USVh';
  api.on(EMBED, 'moment', function (m) {
    if (m.name !== 'cta_principale') return;
    var el = document.getElementById('pulsante_nascosto');
    el.hidden = false;
    el.style.display = 'block';
    // eventuale chiamata propria: fetch('https://hooks.example/...', ...)
  });
});
</script>
```

Differenze rispetto allo script che sostituisce:

- niente polling con `setTimeout` ogni secondo: eventi push;
- niente flag `CTA_VIEW` a mano: `moment` scatta una volta per spettatore (configurabile);
- niente webhook GET con l'email in chiaro nella query verso terzi: l'identità passa una volta sola al player (`em` dall'URL) e il resto viaggia dentro il CRM; il webhook in uscita, se usato, è firmato HMAC con retry;
- il momento vale anche per chi arriva al secondo 880 dopo un resume in un'altra sessione.

## 4. Identificazione nella pagina

- **Link firmato `?avk=`** (consigliato): le email e le automazioni del CRM hanno la variabile «Link con video personalizzato» che aggiunge un token HMAC legato al contatto, con scadenza. È l'identità verificata: attiva automazioni e eventi sulla scheda.
- `?em=` / `?email=` nell'URL: letto dal loader (stesso contratto delle pagine attuali), inviato una sola volta all'endpoint eventi via POST (mai in query verso il CRM, mai nei log). È identità **dichiarata**: attribuisce le visioni a un contatto già esistente senza attivare automazioni, salvo l'interruttore di workspace "considera affidabile il parametro em" ([01-funzionalita.md](01-funzionalita.md) § 3).
- API esplicita: `api.identify(embedId, { email })`, stesse regole del parametro `em`.
- Landing interne: il `visitor_id` del tracker CRM viene passato automaticamente dal renderer del builder (verificata, se il visitatore è identificato).

## 5. Monitoraggio in tempo reale dalla pagina

Tutti i dati del punto 2 sono disponibili in pagina senza chiamate di rete (`time`, `percent`, `moment`). Per dashboard esterne alla pagina c'è l'API REST delle statistiche ([06-api.md](06-api.md)); un canale realtime lato server (websocket/SSE) è fuori perimetro in questa versione.

## 6. Documentazione pubblica

- Guida su amabledata.com: "Incorporare un video", "Script di pagina", con gli esempi A/B/C sopra e la tabella eventi.
- README tecnico nel repo: `docs/videos.md` (pipeline, limiti, firma), aggiornato insieme al codice.
- Snippet pronti nella scheda Incorpora: embed base, embed + reveal, embed + script completo, ognuno con "Copia".
