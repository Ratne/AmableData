# Attività di sviluppo

Fatto il 02/01/2027. Dove il risultato è diverso dal testo del piano lo spiega [13-realizzazione.md](../13-realizzazione.md).

### Fase A · Piano e mockup

- [x] **T01** Documentare pipeline esistente, superfici della piattaforma e versione precedente di riferimento; scrivere il piano (questa cartella).
- [x] **T02** Mockup interattivo del CRM: lista video, impostazioni player, editor CTA, scheda Incorpora, statistiche.
- [x] **T03** Demo interattiva della pagina esterna: autoplay muto, barra accelerata, CTA a tempo, exit thumbnail, reveal content.
- [x] **T04** Review avversaria del piano (Codex gpt-6.3-astra, 15 rilievi) e correzioni applicate ([12-revisione-avversaria.md](../12-revisione-avversaria.md)); approvato dall'utente il 02/01/2027.

**Criterio di avanzamento:** l'utente approva decisioni, mockup e parametri iniziali.

### Fase B · Fondamenta

- [x] **T05** Migrazioni: tenant 0073 (`videos`, `video_sources`, `video_files`, `video_templates`, tabelle stats e momenti) e installazione 0026 (`video_jobs.kind`); tipi e schema definition in `packages/api-types/src/videos/`.
- [x] **T06** Parametrizzare il motore di transcodifica per `kind` (claim filtrato sui kind noti, dispatch, gateway, transcoder props, purge, restore, retry) senza cambiare i corsi; rilascio in due passi predisposto ([11-rilascio.md](../11-rilascio.md) § 1); regressione corsi completa e prova di fairness con coda mista corsi+marketing.
- [x] **T07** Modulo `apps/core/src/videos/`: CRUD, upload multipart, import da URL, upload-link firmato, cestino e purge, permessi `videos:read|write`, audit.
- [x] **T08** Sezione Video in `apps/web`: voce menu, lista con paginazione server e cartelle, upload con avanzamento, dettaglio con stato transcodifica.
- [x] **T09** Poster personalizzato (upload, o frame scelto tramite nuovo job leggero `poster` nel container), sottotitoli WebVTT (`video_files`), template del player (CRUD, applica) e temi salvati.

**Criterio di avanzamento:** mp4 caricato → `ready` con HLS su R2; suite corsi invariata; permessi e audit verificati.

### Fase C · Embed e player

- [x] **T10** Modulo `apps/edge/src/video/`: config pubblica (proiezione), manifest e segmenti con cache CDN, scadenza e domini autorizzati lato server, CORS, `NON_PAGE_ROUTES`.
- [x] **T11** `packages/video-embed`: loader con scansione, Shadow DOM, player Preact + hls.js lazy, gestione errori, bundle < 120 KB.
- [x] **T12** Smart Autoplay (3 modalità con fallback), Resume (chiedi/automatico), Smart Pause.
- [x] **T13** Scheda Incorpora: snippet con dominio scelto, variante iframe (`/frame`, `frame-ancestors` dai domini autorizzati), domini autorizzati; Quick Embed Replace end-to-end su `video_sources` (promozione atomica, grace 48 h, sostituzione fallita innocua).
- [x] **T14** Blocco `video-embed` nel builder (checklist widget completa) + CSP (`blob:`, connect) componibile con Turnstile e Stripe degli altri widget: prova di una landing con video, modulo e checkout insieme.

**Criterio di avanzamento:** la demo T03 rifatta con il player vero su pagina esterna locale e su landing interna; sostituzione video senza toccare lo snippet.

### Fase D · Controlli avanzati

- [x] **T15** Rapid Engage Bar (curva monotona sull'intera durata) e ReVisit Seeking Bar.
- [x] **T16** Visibilità controlli per preset, temi del player, Focused Fullscreen (con modalità teatro iOS).
- [x] **T17** Capitoli (con regola di salto) e rifiniture responsive/accessibilità del player (tastiera, aria, riduzione movimento).

**Criterio di avanzamento:** prove Playwright 1-5 di [10-test-e-accettazione.md](../10-test-e-accettazione.md) § 2 verdi.

### Fase E · CTA e conversioni

- [x] **T18** Schema CTA e momenti nella definition + editor CTA in admin (timeline, conflitti di posizione, anteprima HTML in iframe sandbox).
- [x] **T19** Runtime CTA nel player: pulsante e HTML, posizioni, finestre, sticky, pausa alla comparsa, comportamento sul seek.
- [x] **T20** CTA modulo: mount lazy di `forms.js`, contesto `video_embed_id`/`video_time_s` nella submission, ripresa al submit.
- [x] **T21** Countdown (relativo persistito e assoluto con ora server), Exit Thumbnail, scadenza video con 410 e fallback.
- [x] **T22** Reveal Content (`data-amable-show-at`, persistenza, `live_only`), blocco "Mostra al minuto" nel builder e API di pagina `amableVideo` completa con gli snippet documentati.

**Criterio di avanzamento:** lo script equivalente a quello usato oggi dall'utente funziona tale e quale (prova 12 del collaudo); modulo inviato dal player crea contatto e submission col contesto video.

### Fase F · Analytics

- [x] **T23** Ingest: endpoint eventi (rate limit per IP, hostname al posto della query, identify cifrato), queue `video-events` + DLQ + replay senza PII in chiaro, op `videos.ingestStats` con dedupe `eid` atomica insieme ad aggregati e outbox, budget giornaliero e tetti.
- [x] **T24** Statistiche in admin: curva retention con marker, cards, tabella CTA e domini, filtro giorni, export CSV, stato "dati fino alle HH:MM".
- [x] **T25** Identificazione a due livelli (link firmato `avk` con variabile di unione nelle email/automazioni; `em` dichiarato con interruttore di workspace; visitor tracker; modulo) + eventi CRM `video.*` + trigger automazioni + webhook in uscita.
- [x] **T26** Prove di carico locale dell'ingest e verifiche anti-frode (flood, replay, unici oltre tetto).

**Criterio di avanzamento:** visione reale → numeri nel giorno stesso con scostamento < 5% rispetto al simulato; l'automazione "minuto X → tag" scatta solo con identità verificata; flood e replay di prova non spostano le metriche oltre i tetti dichiarati.

### Fase G · API, MCP e documentazione

- [x] **T27** API REST del capitolo 6 complete di scopes, idempotency, audit, OpenAPI con esempi.
- [x] **T28** Tool MCP nominati + `RISK_ENTRIES` + reference `videos` + `docs/mcp.md` rigenerato; scenario agente completo.
- [x] **T29** Guida pubblica (embed, script, CTA, privacy) e `docs/videos.md`.

**Criterio di avanzamento:** scenario MCP "carica da URL → CTA → snippet → stats" eseguito da un agente senza UI.

### Fase H · Extra e rilascio

- [x] **T30** Gallerie video: contratto API e dati (`video_galleries`), embed griglia/playlist, rotte e OpenAPI aggiornate.
- [x] **T31** CTA prodotto: contratto con offerte/checkout, apertura del checkout embed in dialog sopra il video, prova end-to-end di pagamento in modalità test.
- [x] **T32** Collaudo completo ([10-test-e-accettazione.md](../10-test-e-accettazione.md)): suite intera, browser reali iOS/Android, regressioni CRM, mutation check sulle logiche a rischio.
- [ ] **T33** Rilascio per canali con pilota ([11-rilascio.md](../11-rilascio.md)), osservazione, guida online, wiki aggiornata.

**Criterio di avanzamento:** pilota reale con un VSL in produzione per 7 giorni senza errori in coda/DLQ e con costi nei limiti stimati.
