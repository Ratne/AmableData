# Architettura

## 1. Componenti

```text
Admin (apps/web, sezione "Video")
   │ upload multipart / impostazioni / CTA / stats
   ▼
Core (apps/core, modulo videos)──────────────┐
   │ enqueue job (D1 video_jobs, kind=marketing)
   ▼                                         │
Motore transcodifica esistente               │ config + firma
   dispatch → DO VideoTranscoder → container │
   ffmpeg → HLS su R2 (bucket FILES)         │
                                             ▼
Edge (apps/edge, modulo video pubblico)
   GET /video.js            loader + player (bundle)
   GET /vd/:slug/:embedId/config     config pubblica del player
   GET /vd/:slug/:embedId/hls/...    manifest + segmenti, cache CDN
   POST /vd/:slug/:embedId/events    eventi di visione (batch)
   │
   ▼
Queue video-events → consumer → gateway core → op videos.ingestStats
   → aggregati giornalieri nel TenantDb (+ outbox per automazioni)
```

Pagina esterna: `<div data-amable-video="embedId" data-amable-tenant="slug">` + `<script async src="EDGE/video.js">`, stesso pattern di `forms.js` e `checkout.js` (`packages/forms/src/widget/embed.ts`: `scriptOrigin`, `shadowBox`, `mountEach`, `startScanning`).

## 2. Entità e dati

### TenantDb (DO SQLite), migrazione tenant 0073+

**`videos`**: speculare a `course_videos` (tenant 0043) senza `lesson_id`, più i campi embed.

| Colonna | Note |
|---|---|
| `id`, `embed_id` | `embed_id` pubblico e stabile (per Quick Embed Replace), unico, nanoid da 21 caratteri (~126 bit; gli esempi nei documenti sono accorciati) |
| `name`, `folder_id` | organizzazione in cartelle come gli shortlink |
| `status` | riassunto per la lista, derivato dalle sorgenti (pronto, in lavorazione, errore) |
| `active_source_id` | la versione servita al pubblico; le versioni stanno in `video_sources` |
| `definition` (JSON, Zod) | impostazioni player + CTA + momenti + scadenza + domini autorizzati, versionate con `schema_version` (pattern form/checkout) |
| `template_id` | riferimento facoltativo al template applicato |
| `created_at`, `updated_at`, `deleted_at` | cestino 30 giorni (pattern trash corsi, `apps/core/src/courses/trash.ts`) |

**`video_sources`**: le versioni del contenuto (upload iniziale e ogni sostituzione): `id`, `video_id`, `status` (`uploading · importing · queued · processing · ready · failed`, lifecycle identico ai corsi), `source_*`, `duration_s`, `width`, `height`, `hls_prefix`, `job_id`, `renditions` (JSON), `hls_files`, `hls_bytes`, `poster_file`, `compute_s`, `attempts`, `progress`, `last_error`, `created_at`, `activated_at`, `retired_at`. Regola slot come i corsi: al massimo una sorgente attiva `ready` e una in lavorazione per video. `complete` promuove la nuova e ritira la vecchia **nella stessa transazione**; una sostituzione fallita o ancora in corso non tocca mai `active_source_id`. Resume e tempi CTA oltre la nuova durata vengono riportati al limite (clamp); le statistiche marcano la data di sostituzione.

**`video_files`**: sottotitoli WebVTT e poster personalizzati: `id`, `video_id`, `role` (`subtitle` | `poster`), `locale`, `r2_key`, `bytes`.

**`video_templates`**: `id`, `name`, `definition` (solo parte player), timestamps. I temi colore salvati sono una lista in `tenant_meta` con gestione nella UI impostazioni.

**`video_stats_daily`**: PK (`video_id`, `day`). Contatori: `loads`, `preview_muted`, `plays`, `unmutes`, `completes`, `watched_s`, `muted_s`, `unique_viewers`, `returning_viewers`. Colonne JSON capped: `by_domain` (top 20), `by_device` (desktop/mobile/tablet).

**`video_retention_daily`**: PK (`video_id`, `source_id`, `day`). `buckets` e `buckets_muted` JSON: array di contatori, bucket = `max(2 s, durata/100)`, max 200 bucket, calcolati sulla durata della sorgente: una sostituzione apre una serie nuova. Somma su più giorni fatta in lettura.

**`video_cta_daily`**: PK (`video_id`, `cta_id`, `day`). `views`, `clicks`, `avg_click_time_s`.

**`video_moment_daily`**: PK (`video_id`, `moment_id`, `day`). `count`.

**`video_viewers_daily`**: PK (`video_id`, `day`, `viewer_hash`), nessun altro campo; serve solo per il conteggio unici, purge dopo 35 giorni, tetto 50.000 righe/video/giorno poi si incrementa un contatore `overflow` e gli unici diventano una stima dichiarata in UI. Gli «spettatori unici del periodo» mostrati in UI sono la somma degli unici giornalieri, etichettata come tale (un visitatore che torna in giorni diversi conta più volte).

**`video_galleries`**, **`video_gallery_items`** (fase H).

### D1 installazione, migrazione 0026+

`video_jobs`: colonna additiva `kind TEXT NOT NULL DEFAULT 'course'`. Il claim (`apps/core/src/courses/transcode/jobs.ts`) resta identico; `dispatch.ts` sceglie le op e il prefisso R2 in base a `kind`. Aggiornare `apps/core/test/migrate.test.ts:106` (`toBe(25)` fisso).

### R2 (bucket `FILES`)

- Sorgente: `tenants/<tid>/videos/<videoId>/source.<ext>`
- HLS: `tenants/<tid>/videos/<videoId>/hls/<jobId>/`
- Poster custom: `tenants/<tid>/videos/<videoId>/poster/<fileId>.jpg`

## 3. Riuso del motore di transcodifica

Punti di disaccoppiamento individuati (da non rifare: sono gli unici accoppiamenti del motore ai corsi):

| Punto | Oggi | Intervento |
|---|---|---|
| `C/transcode/jobs.ts:37-54` (claim) | nessuna distinzione di dominio | il claim filtra sui `kind` che il codice in esecuzione conosce: un Worker vecchio non prende mai job `marketing` (rilascio in due passi, [11-rilascio.md](11-rilascio.md) § 1) |
| `C/transcode/dispatch.ts:214` e `C/transcode/gateway.ts:128,186,245,284` | op fisse `courses.videos.{start,fence,reserveFile,heartbeat,complete,fail}` | mappa op per `kind`: `videos.*` per il marketing, `courses.videos.*` per i corsi |
| `C/transcode/gateway.ts:118` | `jobPrefix` fisso `courses/videos` | prefisso per `kind` |
| `C/transcode/gateway.ts` | audit `courses.video_*` | audit `videos.*` per il kind nuovo |
| `C/transcode/transcoder.ts:133` | le props del DO non portano il dominio | `kind` nelle props e nel callback di fine tentativo (`endVideoAttempt`) |
| Container `containers/video-transcoder/` | nessun concetto di corso | nessuna modifica per la transcodifica; job leggero nuovo `poster` (ffmpeg `-ss`) per il frame scelto come copertina, oggi inesistente (frame fisso al 10%, `containers/video-transcoder/lib.mjs:393`) |
| Coda | `VIDEO_TRANSCODE_CONCURRENCY` (default 2, range 1-50) per installazione | condivisa tra corsi e Video; la fairness è per tenant (`C/transcode/jobs.ts:76`), non per dominio: molti upload marketing ritardano anche i corsi dello stesso tenant; prova dedicata in accettazione |
| Purge/restore/retry | `C/purge.ts`, `apps/core/src/backup/service.ts:848`, retry in `C/videos-api.ts` | rami equivalenti per `videos`; retry e restore propagano sempre il `kind` |

Upload: stesse route multipart dei corsi (modello `C/videos-api.ts:226-340`), parti da 10 MiB sequenziali, limite 10 GiB, sniff del container dai byte (`detectVideoContainer`, `C/hls.ts`). Import da URL: riuso di `CourseImporter` parametrizzato o DO gemello (`C/importer.ts`, fetch anti-SSRF già pronto). Upload via API/MCP: variante di `C/upload-links.ts` (token HMAC stateless, TTL 24 h).

Il modulo corsi non cambia comportamento: le sue op, i suoi permessi e le sue tabelle restano. Le prove di regressione corsi fanno parte dell'accettazione ([10-test-e-accettazione.md](10-test-e-accettazione.md)).

## 4. Consegna pubblica

Nuovo modulo `apps/edge/src/video/`, montato in `apps/edge/src/index.ts` prima di `pagesCatchAll`; path in `NON_PAGE_ROUTES` (`apps/edge/src/public/dedicated.ts`) per funzionare anche dove il lookup host fallisce. Serve su host edge condiviso e sugli host collegati (stessa scelta di `/forms.js`, opzione A del rilievo; un host dedicato tipo `video.dominio.com` resta possibile dopo, riusando il meccanismo `WHOLE_HOST_KINDS`).

### Route

| Route | Contenuto | Cache |
|---|---|---|
| `GET /video.js` | loader + player, bundle IIFE da `packages/video-embed/generated/bundle.ts`, servito con `serveBundle` (ETag) | `public, max-age=3600`, `stale-while-revalidate` |
| `GET /vd/:slug/:embedId/config` | JSON: stato, durata, poster, definition pubblica (senza dati interni), URL playlist eventualmente firmati, versione | `no-store` se domini limitati, altrimenti `public, max-age=60` |
| `GET /vd/:slug/:embedId/hls/<jobId>/master.m3u8` | manifest riscritto **per richiesta** (`rewritePlaylist`, `packages/portal/src/hls.ts`): le firme non finiscono mai in cache | pubblico: `public, max-age=30` · protetto: `no-store` |
| `GET /vd/:slug/:embedId/hls/<jobId>/<file>` | playlist di rung e segmenti `.ts`, con Range | byte dalla cache interna; al client: pubblico `public, max-age=31536000, immutable` · protetto `private, no-store` |
| `GET /vd/:slug/:embedId/frame` | pagina iframe minimale (variante per chi non può inserire script); stesso controllo di domini e scadenza in `config` | `public, max-age=3600` |
| `POST /vd/:slug/:embedId/events` | ingest eventi, CORS aperto | `no-store` |

- **Ogni richiesta passa dal Worker e viene verificata prima di toccare la cache**: tenant, embed, stato, sorgente attiva o in grace, scadenza e, se il video è protetto, la firma. Solo dopo si consulta la cache interna dei byte (entrypoint `PublicCache`, `apps/edge/src/public/cached.ts`, tipo nuovo `video`), con chiave `tenant+video+source+file`, mai l'URL con la query: la cache non è raggiungibile saltando le verifiche, un video scaduto o cestinato smette subito di essere servito, e un segmento si legge da R2 una volta per PoP, non per spettatore. Prove dedicate: Range 206 seguito da GET 200 e viceversa senza avvelenare né duplicare la cache.
- CORS: `OPEN_CORS` senza credenziali, come i bundle (`apps/edge/src/public/http.ts`).
- `embed_id` nel path, mai l'id interno; tenant dal `:slug`, risolto col gateway pubblico esistente.
- Quick Embed Replace: `config` e `master.m3u8` puntano alla sorgente attiva; la vecchia resta servita in grace per 48 h (le sessioni a metà riproduzione hanno URL col vecchio `jobId`), poi i suoi file vengono eliminati. Una sostituzione fallita non tocca la sorgente attiva.

### Protezione

- Video pubblico (default): URL HLS senza firma, cache piena. Chiunque abbia l'URL può guardare, come un video non in elenco.
- "Limita ai domini autorizzati": `config` verifica `Origin`/`Referer` contro la lista (max 50, pattern `allowed_domains` dei form) e risponde con URL firmati `?e=<exp>&s=<sig>` con TTL 15 min, contesto HMAC nuovo `amable/video-embed/v1` derivato da `EDGE_GATEWAY_SECRET` (schema di `packages/portal/src/video.ts`, variante senza sessione; un token del portale non vale mai sul percorso embed e viceversa). Il player rinnova la firma via `config` prima della scadenza (pattern del portale, rinnovo 60 s prima; vale anche per Safari con HLS nativo, dove il rinnovo ricarica il manifest). La firma copre `tenant + video + jobId + exp` ed è verificata **a ogni richiesta**, playlist e segmenti compresi; la cache interna resta efficace perché la sua chiave non contiene la firma, ma nessun byte protetto esce senza una firma valida in quel momento.
- Scadenza video (`expires_at` nella definition): verificata in `config` e in `master.m3u8`. Dopo: 410 con payload del messaggio/redirect.
- È deterrenza contro l'hotlinking, non DRM: scritto anche nella UI.

## 5. Player (`packages/video-embed`)

- Preact + `hls.js/light` lazy (caricato solo al primo play o subito se autoplay), fallback HLS nativo (Safari/iOS come nel portale). Shadow DOM per isolare i CSS dalla pagina ospite (pattern `shadowBox`), con slot senza shadow per la CTA HTML custom.
- Build esbuild IIFE → `generated/bundle.ts` (pattern `packages/checkout/scripts/build.mjs`). Obiettivo dimensioni: loader < 15 KB, player completo < 120 KB min+gzip, hls.js lazy a parte.
- Gestione errori hls.js: retry su errore di rete con backoff, un recupero su media error (come il portale), poi messaggio con poster.
- Stato locale per spettatore: `av:viewer` (UUID), `av:pos:<embedId>`, `av:ret:<embedId>`, `av:rev:<embedId>:<momento>` (reveal persistiti), `av:cd:<embedId>:<ctaId>` (countdown per spettatore).
- Riusa la logica già scritta e provata: `playbackMode`/`qualityLevels` e il tracking dei secondi effettivi di `packages/portal/src/app/progress.ts` (salti > 4 s × velocità esclusi).

## 6. Landing interne (builder)

Blocco nuovo `video-embed` con la checklist standard dei widget (riferimento commit `1f858d9b`):

1. `packages/builder/src/catalog.ts` (WidgetDef + `WIDGET_LIST`), picker del video dalla libreria
2. `packages/builder/src/widgets.ts` (renderer + `ctx.embeds.add`), `EmbedKind` nuovo `video`
3. `packages/builder/src/render.ts`: `EMBED_SCRIPTS` (:1406) + `builderPageCsp` (:1628)
4. `packages/builder/src/lint.ts` (`EMBEDS`, `EMBED_ATTRIBUTES`)
5. etichette it/es + cataloghi `packages/i18n/src/catalogs/landing-*.ts`
6. `apps/web/src/features/landing/editor/{controls.tsx,widget-pickers.tsx}`
7. `apps/core/src/pages/references.ts` e `transfer.ts`
8. `apps/core/src/mcp/reference/page-builder.ts` + semantics
9. `scriptVersions` in `apps/edge/src/pages/render.ts`

CSP delle landing da estendere per il kind `video`: `media-src` + `blob:` (hls.js usa MSE), `connect-src` verso l'origin edge per config/HLS/eventi. Restringere l'aggiunta alle pagine che contengono il blocco, come già avviene per gli altri embed. Blocco "Mostra al minuto" (Reveal Content) come contenitore che emette `data-amable-show-at`.

Il widget `video` esistente (`packages/builder/src/widgets.ts:276`, YouTube/Vimeo/file) resta invariato.

## 7. Configurazione e interruttori

- Niente flag globali nuovi: la sezione Video compare con il permesso (`videos:read`) e la voce menu in `apps/web/src/navigation.ts`.
- Impostazioni per workspace (default del player, tema predefinito, dominio preferito per lo snippet): chiave in `tenant_meta` con il pattern `apps/core/src/courses/portal/settings.ts` (default nel codice, lettura difensiva, audit sulla PUT).
- Nessun binding nuovo: il motore usa `VIDEO_TRANSCODER`, `FILES`, `EDGE_GATEWAY_SECRET` già presenti. Unica aggiunta: queue `video-events` (+ DLQ) in `wrangler.jsonc` di core/edge e nei manifest `deploy/cloudflare/` e `deploy/self-host/`.
