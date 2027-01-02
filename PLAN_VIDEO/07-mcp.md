# Strumenti MCP

Il server MCP (`apps/core/src/mcp/`, endpoint `POST /api/mcp/t/:slug`) espone da solo ogni rotta REST v2 tramite `search_operations` / `describe_operation` / `call_operation`: con la sola API del capitolo 6, i video sono già utilizzabili via MCP. In più, tool nominati per i flussi frequenti.

## 1. Tool nominati (CuratedSpec in `apps/core/src/mcp/tools/videos.ts`)

Modello: `apps/core/src/mcp/tools/courses.ts` (`import_lesson_video`, `start_lesson_video_upload`, `get_lesson_video`).

| Tool | Operazione | Uso tipico |
|---|---|---|
| `list_videos` | `GET /videos` | "che video ho, in che stato" |
| `get_video` | `GET /videos/{id}` | stato transcodifica, durata, definition |
| `import_video` | `POST /videos/{id}/import` | "carica questo video da URL" |
| `start_video_upload` | `POST /videos/{id}/upload-url` | upload via curl dall'agente |
| `update_video_settings` | `PATCH /videos/{id}` | autoplay, tema, controlli |
| `set_video_ctas` | `PATCH /videos/{id}` (proiezione CTA) | "metti una CTA al minuto 14:40" |
| `replace_video` | `POST /videos/{id}/replace` | Quick Embed Replace |
| `get_video_embed` | `GET /videos/{id}/embed` | snippet da incollare |
| `get_video_stats` | `GET /videos/{id}/stats` | play, retention, CTA |

Nota su `set_video_ctas`: il tool guida l'agente con uno schema CTA esplicito nell'`hint`, così non serve conoscere l'intera definition per aggiungere una CTA. Le CTA di tipo HTML richiedono lo scope `videos:html` anche via MCP: una chiave con solo `videos:write` riceve un rifiuto esplicito.

## 2. Obblighi di piattaforma (verificati sul codice)

- Ogni operazione di **scrittura** richiede la voce in `RISK_ENTRIES` (`apps/core/src/mcp/risk.ts`), altrimenti `apps/core/test/mcp/risk.test.ts` fallisce. Classi proposte: `write` per CRUD e impostazioni, `publish` per `replace` (cambia ciò che il pubblico vede), `irreversible` per `DELETE` oltre il cestino.
- Lista tool registrata in `apps/core/src/mcp/tools.ts`; pagina `tools/list` max 110.000 byte: i 9 tool nuovi rientrano, verificare col test esistente.
- Rigenerare la tabella in `docs/mcp.md`: `MCP_UPDATE_TOOL_DOCS=1 pnpm vitest run apps/core/test/mcp/docs.test.ts`.
- Reference per gli agenti: nuova pagina `apps/core/src/mcp/reference/videos.ts` (come `page-builder.ts`) con: lifecycle degli stati, come costruire una CTA, come leggere la curva di retention, esempi di momenti chiave. Aggiornare `automations.ts` con i trigger video.
- Auth invariata: Bearer API key o token app; le chiavi `agent` funzionano solo su MCP.

## 3. Scenari da verificare in accettazione

1. Un agente carica un video da URL, aspetta `ready`, imposta Smart Autoplay e una CTA, restituisce lo snippet embed: tutto via MCP, senza UI.
2. "Come sta andando il VSL di gennaio?" → `get_video_stats` con retention e CTR.
3. `replace_video` su un video con CTA oltre la nuova durata → il tool riporta l'avviso, non errore muto.
