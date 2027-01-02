# API pubblica

Base `/api/v2/t/{slug}`, router `OpenAPIHono` con `crmRoute` (`apps/core/src/crm/api/core.ts:111`), modulo nuovo `apps/core/src/videos/api.ts` registrato in `apps/core/src/public/mount.ts` (modello: `apps/core/src/shortlinks/api.ts`). Tutte le rotte entrano da sole nel catalogo OpenAPI (`/api/v2/openapi/all.json`) e nel catalogo operazioni MCP.

## 1. Permessi

Nuovi scope in `packages/core/src/permissions.ts` + `permission-meta.ts` + i18n `permissions-{en,it,es}.ts` + `agent-class-scopes.ts` + `packages/core/src/apps/scopes.ts`:

| Scope | Copre |
|---|---|
| `videos:read` | lista, dettaglio, statistiche, snippet embed, template |
| `videos:write` | crea, carica, modifica definition (CTA comprese, HTML escluso), sostituisce, cestina, template |
| `videos:html` | scrive CTA di tipo HTML (codice eseguito sulle pagine dei clienti): classe publish, di default solo admin, mai implicito in `videos:write` |

Ruoli: come `courses` (admin e ruoli col modulo attivo). Statistiche sotto `videos:read`: chi vede il video vede i numeri.

## 2. Rotte

| Metodo e path | Scope | Note |
|---|---|---|
| `GET /videos` | read | paginazione numerata server-side, ricerca, filtro cartella e stato, totale reale |
| `POST /videos` | write | crea il record (nome, cartella), stato `uploading` |
| `POST /videos/{id}/uploads` | write | avvia multipart: risponde `{upload_id, part_size}` (10 MiB) |
| `PUT /videos/{id}/uploads/parts/{n}?upload_id=` | write | parte sequenziale |
| `POST /videos/{id}/uploads/complete` | write | idempotente, accoda la transcodifica |
| `DELETE /videos/{id}/uploads` | write | annulla |
| `POST /videos/{id}/upload-url` | write | link di upload firmato TTL 24 h per agenti/script (pattern `upload-links.ts`) |
| `POST /videos/{id}/import` | write | import da URL (anti-SSRF esistente) |
| `GET /videos/{id}` | read | stato, durata, rendition, definition |
| `PATCH /videos/{id}` | write | nome, cartella, definition (Zod, versione schema) |
| `POST /videos/{id}/replace` | write | Quick Embed Replace: nuovo sorgente, stesso `embed_id` |
| `POST /videos/{id}/retranscode` | write | |
| `DELETE /videos/{id}` | write | cestino 30 giorni; `POST /videos/{id}/restore` |
| `GET /videos/{id}/embed` | read | snippet pronti (base, reveal, script) + `embed_id` |
| `GET /videos/{id}/stats?days=` | read | aggregati giornalieri + totali |
| `GET /videos/{id}/retention?days=` | read | bucket della curva + marker CTA/momenti |
| `GET /videos/{id}/ctas/stats?days=` | read | per `cta_id` |
| `GET /videoTemplates` · `POST` · `PATCH/{id}` · `DELETE/{id}` | read/write | |
| `POST /videos/{id}/poster` | write | upload poster custom o `{frame_at_s}` |

Convenzioni già attive e quindi ereditate: rate limit 600/min per API key, idempotency automatica sui POST (24 h), errori strutturati, CORS `/api/v2` solo per origin in `API_CORS_ORIGINS`.

## 3. Audit

Operazioni registrate in `audit_log` (pattern `audit(c, 'shortlinks.imported', …)`): `videos.created`, `videos.uploaded`, `videos.updated` (con diff della definition), `videos.replaced`, `videos.deleted`, `videos.restored`, `videos.retranscoded`, `videos.template_*`, `videos.settings_updated` (impostazioni workspace). Le scritture di statistiche non vanno in audit (volume).

## 4. Documentazione

- OpenAPI: automatica dal router; descrizioni e esempi nelle definizioni `crmRoute`.
- Esempi request/response nella guida `docs/videos.md` e su amabledata.com (inclusi curl di upload multipart completo e uso di `upload-url`).
- Postman: il progetto non mantiene collection Postman (verificato); si rimanda al viewer OpenAPI in Sviluppatori.

## 5. Tipi condivisi

`packages/api-types/src/videos/index.ts`: schema Zod della definition (player, CTA, momenti, scadenza, domini), limiti (riusati da `COURSE_*` dove identici), tipi di risposta. La definition pubblica servita dall'edge è una **proiezione** (campi necessari al player) generata da una funzione dedicata: mai serializzare la definition intera verso il pubblico.
