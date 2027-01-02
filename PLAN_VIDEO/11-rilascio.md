# Controlli di rilascio

## 1. Prima del rilascio

- Tag git di rollback e backup D1 (`wrangler d1 export`) come da prassi.
- Migrazioni additive: tenant 0073+ e installazione 0026 (`video_jobs.kind` con default `'course'`: le installazioni non aggiornate continuano identiche), `--local` poi `--remote`.
- **Rilascio del `kind` in due passi**: la release N porta la colonna e il claim filtrato sui kind noti (`apps/core/src/courses/transcode/jobs.ts`), senza funzionalità visibili; la release N+1 accende il modulo Video. Così un rollback da N+1 a N lascia i job `marketing` fermi in coda (nessun Worker li prende) invece di farli processare dal ramo corsi con op e prefissi sbagliati. Retry e restore propagano sempre il kind.
- Manifest deploy aggiornati (`deploy/cloudflare/`, `deploy/self-host/`): queue `video-events` + DLQ, nessun altro binding nuovo. Binding assente = degrado pulito (video restano `queued`, ingest risponde 503 senza rompere il player: il player funziona, mancano solo le statistiche).
- `scriptVersions` aggiornato per i bundle nuovi; ETag verificato.

## 2. Rollout a fasi

Canali esistenti dev → canary → stable.

1. **dev**: feature completa, smoke con video di prova sull'installazione dev.
2. **canary**: la sezione Video compare; un'installazione pilota (es. quella dell'utente) carica un VSL reale e lo incorpora su una pagina vera; osservazione di 7 giorni (lo stesso criterio della fase H): `wrangler tail` su errori edge, coda `video-events` (profondità e DLQ vuota), cache hit ratio, costi R2.
3. **stable**: dopo il pilota, con la guida pubblica online.

Kill switch operativo: svuotare `NON_PAGE_ROUTES`/route video in un hotfix spegne l'embed senza toccare il resto; i video restano al sicuro in R2.

## 3. Verifica end-to-end in produzione (quando il deploy è richiesto)

- `curl` su config/manifest/segmento dell'installazione pilota (200, header cache giusti).
- Embed su una pagina esterna reale: visione completa da mobile e desktop, con Safari iOS vero (autoplay).
- Statistiche del giorno presenti entro pochi minuti; automazione di prova scattata con contatto di test.
- Transcodifica reale: un upload da 1 GB, tempi e costo (`compute_s`) nei limiti attesi.
- Query D1/TenantDb mirate di controllo, nessun reset, nessuna scrittura manuale.

## 4. Osservabilità

- Errori edge e consumer in Sentry con tag `module:videos`.
- Contatori operativi: job falliti (>3 tentativi), profondità coda, DLQ, 403/410 anomali, dimensione aggregati.
- Allarme sui job bloccati oltre 6 h (lease scaduto) come per i corsi.

## 5. Documentazione e comunicazione

- Guida amabledata.com: incorporare un video, script di pagina, CTA e moduli, privacy del player.
- `docs/videos.md` nel repo per lo sviluppo; `docs/mcp.md` rigenerato.
- Changelog di release con la compatibilità: nessun comportamento esistente cambia (corsi intatti, widget `video` del builder invariato).
- `wiki/log.md` e `wiki/decisioni.md` aggiornati a ogni fase consegnata.

## 6. Ripristino

- Rollback del Worker: i dati scritti restano validi (schema additivo).
- Un rollback durante una transcodifica: il job riparte dal claim (lease), già provato nei corsi.
- Restore backup: ricrea i job pendenti anche per il kind nuovo (estensione di `backup/service.ts:848`), verificato in accettazione.
