# Prove di accettazione

Regole trasversali: lavoro locale (`wrangler dev`/Miniflare, `@cloudflare/vitest-pool-workers`), dati fittizi, nessun invio reale, orologio controllato nei test a tempo. Ogni fase si chiude con typecheck, lint, build, test mirati, `pnpm check:names`, e la prova del comportamento reale (curl, browser) prima della revisione indipendente.

## 1. Unit e integrazione (Vitest)

- **Dominio video**: lifecycle stati, slot di sostituzione (Quick Embed Replace atomico), cestino e purge, validazione definition (CTA in conflitto, momenti oltre durata, scadenze).
- **Motore condiviso**: con `kind='marketing'` claim, op e prefissi giusti; il claim con il solo codice "vecchio" (kind noti: `course`) **non** prende job marketing, che restano `queued`; retry e restore conservano il kind; **regressione corsi completa** (suite courses esistente intatta, stessi contatori: è la prova che la parametrizzazione non ha cambiato i corsi).
- **Firma embed**: contesto `amable/video-embed/v1`, scadenza, rifiuto token portale sul percorso embed e viceversa, clock skew, verifica ripetuta su playlist e segmenti.
- **Edge HLS**: riscrittura playlist per richiesta (nessuna firma in cache), whitelist nomi file, Range 206 ↔ GET 200 senza avvelenare la cache interna, header al client (`public`/`immutable` vs `private, no-store`), 410 dopo scadenza anche sui segmenti e anche a cache calda, 403 dominio non autorizzato, replace con promozione atomica e grace 48 h senza rompere sessioni in corso, sostituzione fallita che non tocca la sorgente attiva.
- **Ingest**: Zod, limiti batch e rate, dedupe `eid` atomica con aggregati e outbox (un retry del batch non conta doppio), clamp anti-frode, aggregazione per bucket, tetto unici con overflow, budget giornaliero con campionamento, chunk da 90 parametri (test fisso), DLQ e replay senza PII in chiaro.
- **Eventi CRM**: `avk` valido → contatto → trigger; `avk` scaduto o manomesso → nessun trigger; `em` dichiarato → solo statistiche (con interruttore spento) e trigger solo a interruttore acceso; dedupe giornaliera; nessun evento per spettatori anonimi.
- **Forms**: submission con `video_embed_id`/`video_time_s`; evento `amable-form:submitted` gestito dal player (unit sul widget).
- **API**: permessi (chiave senza `videos:write` → 403), idempotency, paginazione, audit scritti.
- **MCP**: `risk.test.ts` verde con le voci nuove, docs rigenerate, scenario upload-da-URL via `call_operation`.
- Logica a rischio (firma, clamp, curve bucket, countdown persistito): almeno un test per ramo, mutation check a campione come per il lavoro www-twin.

## 2. Player in browser (Playwright)

Pagina di prova statica servita localmente che incorpora il player vero contro l'edge locale:

1. **Smart Autoplay**: con autoplay bloccato dal browser → overlay; click → audio dall'inizio; evento `play` unico.
2. **Resume**: guarda 30 s, ricarica, overlay "Riprendi/Ricomincia"; entrambe le scelte.
3. **Smart Pause**: cambio scheda → pausa; ritorno → ripresa secondo config.
4. **Rapid Engage Bar**: screenshot a 10%, 50%, 90%: barra monotona, arriva al 100% con `ended`.
5. **ReVisit**: prima visita barra non cliccabile; seconda visita (flag) cliccabile.
6. **CTA**: compare al secondo giusto, click tracciato, finestra chiusa a `end_s`; due CTA in posizioni diverse; seek avanti non fa comparire CTA passate.
7. **Reveal**: `data-amable-show-at` mostra l'elemento; persistenza al reload; `live_only` no.
8. **Exit thumbnail**: pausa manuale → overlay; Smart Pause → niente overlay.
9. **Countdown relativo**: persiste al reload; allo scadere fa quello configurato.
10. **Scadenza video**: con orologio server oltre la data → messaggio, nessun manifest.
11. **CTA modulo**: submit completo su form locale → video riprende, submission con contesto video.
12. **API di pagina**: lo script equivalente a quello usato oggi dall'utente (sezione C di [03-embed-e-script.md](03-embed-e-script.md)) funziona: elemento nascosto compare a 880 s (orologio accelerato).
13. **Errori**: HLS 404 → messaggio con poster, nessun loop di richieste.
14. Mobile 375 px e desktop 1440 px, tema chiaro/scuro admin, console senza errori.

## 3. End-to-end locale

- Upload reale di un mp4 piccolo → transcodifica con container locale (harness esistente dei corsi) → `ready` → embed su pagina di prova → visione → statistiche che tornano: play 1, retention coerente, CTA vista/cliccata.
- `curl` sul percorso pubblico: manifest, un segmento con Range, config, 403/410 nei casi limite.
- Import CSV/restore: backup e restore del tenant con video e job pendenti (pattern `backup/service.ts:848`).

## 4. Accettazione funzionale (con l'utente)

Checklist da spuntare sul CRM locale, una voce per riga della tabella funzionalità del [README](README.md) § 2, più:

- lo snippet incollato in una pagina WordPress di prova funziona senza modifiche;
- la sostituzione video non cambia lo snippet già incollato;
- il grafico di retention mostra i marker CTA e risponde al filtro giorni;
- un'automazione "minuto 14:40 → tag" scatta con `?em=` di un contatto esistente.

## 5. Non verificato in locale (dichiarato)

- Autoplay policies reali di Safari iOS/macOS su dominio https pubblico (in locale si simulano): prova manuale su dispositivi veri prima del rilascio stable.
- Cache hit ratio CDN reale: osservazione post-deploy con header di debug.
- Carico di ingest oltre i rate simulati.
