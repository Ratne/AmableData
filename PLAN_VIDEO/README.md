# PLAN_VIDEO · Video con player a conversione

## Materiale di progetto

[Mockup interattivo del CRM](mockup/index.html) · [Demo della pagina esterna](mockup/pagina-esterna.html) · [Checklist delle milestone](tasks/todo.md) · [Ordine di lavoro](tasks/plan.md)

**Stato:** approvato dall'utente e realizzato il 02/01/2027. Dove il codice è diverso dal piano lo dice [13-realizzazione.md](13-realizzazione.md); il riferimento per chi sviluppa è [docs/videos.md](../docs/videos.md).

Il mockup usa dati fittizi e simula la riproduzione senza un video reale.

- [Specifica funzionale, feature per feature](01-funzionalita.md)
- [Componenti, dati e riuso della pipeline corsi](02-architettura.md)
- [Codice embed, loader e API JavaScript della pagina](03-embed-e-script.md)
- [CTA, moduli CRM e automazioni](04-cta-e-moduli.md)
- [Analytics di visione e in tempo reale](05-analytics.md)
- [API pubblica](06-api.md)
- [Strumenti MCP](07-mcp.md)
- [Sicurezza e privacy](08-sicurezza.md)
- [Stima dei costi Cloudflare](09-costi-cloudflare.md)
- [Prove di accettazione](10-test-e-accettazione.md)
- [Controlli di rilascio](11-rilascio.md)
- [Esito della review avversaria e correzioni](12-revisione-avversaria.md)
- [Come è stato realizzato](13-realizzazione.md)

## 1. Visione

Una sezione **Video** del CRM con le funzioni delle piattaforme di video marketing: si carica un file, il sistema lo trasforma in HLS multi-bitrate su R2 con la pipeline già in produzione per i Corsi, e lo si pubblica ovunque con un codice embed: pagine del builder interno e pagine esterne (WordPress, ClickFunnels, siti custom). Il player è orientato alla conversione: autoplay intelligente, ripresa, barra di avanzamento accelerata, CTA a tempo collegate ai moduli e alle automazioni del CRM, analytics di retention per decidere dove mettere le CTA.

Differenze volute rispetto alla piattaforma di riferimento:

- i dati restano nell'account Cloudflare dell'installazione: nessun servizio terzo, nessun costo per visualizzazione;
- le CTA parlano direttamente con i moduli, i contatti, i tag e le automazioni del CRM: niente Zapier per sapere chi ha visto cosa;
- "Shoppable video" punta al checkout del CRM, non a Shopify;
- white label di serie: il player non ha alcun marchio.

Una versione precedente in un altro progetto (Cloudflare Stream) resta dov'è e non viene toccata: serve solo come riferimento. Il suo player ha già risolto autoplay muto con overlay, resume da localStorage e barra accelerata: la logica viene riscritta qui sopra la pipeline R2+HLS, con le lacune corrette (CTA sovrapposte, cue globali, gestione errori hls.js, conteggi gonfiati dall'autoplay muto).

## 2. Funzionalità e fasi

Fasi di consegna: **B** fondamenta · **C** embed e player · **D** controlli avanzati · **E** CTA · **F** analytics · **G** API, MCP e docs · **H** extra e rilascio. Dettaglio nella [checklist](tasks/todo.md).

### Player

| Funzionalità | Fase | Note |
|---|---|---|
| Upload R2 → HLS multi-bitrate | B | pipeline corsi riusata, ladder 1080/720/480 |
| Thumbnail personalizzata | B | upload immagine o frame a scelta; default: poster generato |
| Embed su pagine esterne | C | snippet `div` + `script`, nessun iframe |
| Smart Autoplay | C | parte muto con overlay "Clicca per ascoltare", click riavvia con audio |
| Resume Play | C | localStorage per spettatore, con richiesta "Riprendi o ricomincia?" |
| Smart Pause | C | pausa al cambio scheda, ripresa al ritorno |
| Quick Embed Replace | C | l'ID embed resta, il video dietro si sostituisce |
| Rapid Engage Bar | D | barra non lineare, più veloce all'inizio |
| ReVisit Seeking Bar | D | ricerca temporale abilitata solo per chi torna |
| Focused Fullscreen | D | schermo intero senza distrazioni |
| Personalizzazione controlli | D | visibilità di play, volume, tempo, velocità, barra |
| Player Themes | D | colori, forma dei controlli, presets salvabili |
| White Label | D | di serie, nessun marchio |
| Chapters | D | capitoli cliccabili, come nel portale corsi |
| Video Templates | D | configurazione salvata e riapplicabile |
| Video Galleries | H | raccolte di video con pagina dedicata |

### CTA e vendita

| Funzionalità | Fase | Note |
|---|---|---|
| Timed CTA | E | pulsante in un momento preciso |
| Multiple CTA | E | più CTA con finestre che non si sovrappongono |
| Custom HTML CTA | E | blocco HTML dell'utente dentro il player |
| Reveal Content | E | sezioni della pagina mostrate a un secondo preciso, anche su pagine esterne |
| Countdown Timer | E | conto alla rovescia in overlay |
| Video Expiration | E | scadenza con messaggio o redirect |
| Exit Thumbnail | E | immagine e messaggio alla pausa |
| CTA con modulo CRM | E | il modulo del CRM dentro il player, con tutte le sue integrazioni |
| CTA Tracking | F | impression e click per CTA, nel dettaglio video |
| Momenti chiave → automazioni | F | "ha guardato il minuto X" come trigger di automazione, senza script |
| Shoppable (prodotti + checkout CRM) | H | prodotto agganciato al video, checkout del CRM |

### Piattaforma

| Funzionalità | Fase | Note |
|---|---|---|
| Analytics: retention, play rate, unmute rate | F | curva per secondo, per dispositivo e dominio |
| API REST `videos:*` | G | CRUD, upload, CTA, stats, embed |
| Strumenti MCP | G | lista, stato, impostazioni, statistiche |
| Script di pagina documentato | C/G | `window.AmableVideo`, eventi e momenti, guida pubblica |
| Blocco "Video" nel builder | C | le landing interne usano lo stesso player |

## 3. Decisioni (approvate il 02/01/2027)

1. **Entità nuova, motore condiviso.** Tabella tenant `videos` separata da `course_videos`: i corsi non vengono toccati. Il motore di transcodifica (container, `video_jobs`, gateway, dispatch) viene parametrizzato con un discriminatore di dominio, così corsi e Video condividono coda e fairness.
2. **Embed inline, niente iframe.** Come fanno le piattaforme di video marketing: il loader inserisce il player nella pagina. Serve per Reveal Content, per l'API JavaScript della pagina e per il fullscreen affidabile su iOS. L'iframe resta come variante per chi non può inserire script.
3. **Consegna pubblica con cache interna al Worker.** Nuove route edge per manifest e segmenti: ogni richiesta viene verificata (stato, scadenza, eventuale firma) prima di toccare la cache dei byte, che quindi non aggira mai i controlli, ma un segmento si legge da R2 una volta per PoP, non una volta per spettatore. Le playlist firmate (opzione "Limita ai domini autorizzati", TTL 15 min) sono riscritte per richiesta e mai cacheate con le firme dentro.
4. **Un video, una configurazione.** Impostazioni del player e CTA stanno sul video (più template riusabili), non nel widget della pagina: lo stesso embed su dieci pagine si aggiorna in un posto solo. Correzione esplicita rispetto alla versione precedente.
5. **Spettatore anonimo con chiave locale, identità a due livelli.** UUID in localStorage per resume, ReVisit e conteggio spettatori. Le automazioni partono solo con identità **verificata**: link firmato `?avk=` generato dalle email del CRM, invio della CTA modulo, o tracker sulle pagine interne. Il parametro `em` nell'URL resta supportato ma è identità dichiarata: attribuisce le statistiche a contatti già esistenti, senza automazioni, salvo interruttore esplicito di workspace (chiunque può inoltrare un link con l'email di un altro).
6. **Autoplay muto non conta come play.** Il play parte al primo ascolto con audio o al click: play rate e retention restano credibili. I secondi muti si contano a parte.
7. **Niente velocità di riproduzione visibile di default** nei VSL: controlli ridotti al minimo, tutto riattivabile dalle impostazioni.
8. **HTML delle CTA senza sanitizzazione lato player, ma dietro il permesso dedicato `videos:html`** (classe publish, di default solo admin, mai incluso in `videos:write`, nemmeno per API key e MCP) con avviso in UI e anteprima admin in iframe sandbox. Sulle pagine esterne l'HTML gira sul dominio del cliente, come qualsiasi embed.
9. **Scadenza e domini verificati lato server**, non solo nel player: un video scaduto o richiesto da un dominio non autorizzato non riceve la playlist.
10. **I limiti della pipeline corsi restano**: sorgente fino a 10 GiB e 6 ore, ladder fissa a tre rung, 2 transcodifiche concorrenti per installazione.

## 4. Fonti e riferimenti

- Pipeline corsi: `apps/core/src/courses/{videos.ts,hls.ts,videos-api.ts,transcode/}`, `containers/video-transcoder/`, `apps/edge/src/portal/video.ts`, `docs/courses.md`.
- Player portale: `packages/portal/src/app/Player.tsx`, firma URL in `packages/portal/src/video.ts`.
- Upload generico: `apps/web/src/features/landing/lib/upload-file.ts` (`PartUploader`).
- Script usato oggi dall'utente sulle pagine: riprodotto e sostituito in [03-embed-e-script.md](03-embed-e-script.md).
