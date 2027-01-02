# Piano di implementazione

**Stato**: approvato e realizzato il 02/01/2027, con le differenze elencate in [13-realizzazione.md](../13-realizzazione.md). Le decisioni sono nel [README](../README.md) § 3; la checklist numerata è in [todo.md](todo.md).

## Ordine di lavoro

| Tappa | Cosa si può provare alla fine | Dipendenza principale |
|---|---|---|
| A · Piano e mockup, T01-04 | Mockup navigabile del CRM e demo della pagina esterna; piano rivisto dalla review avversaria | Approvazione dell'utente |
| B · Fondamenta, T05-09 | Upload di un mp4 dalla nuova sezione Video, transcodifica HLS, anteprima admin, poster custom; i corsi funzionano identici | Decisioni 1 e 10 approvate |
| C · Embed e player, T10-14 | Snippet incollato in una pagina HTML esterna locale: video che parte muto con overlay, resume, smart pause; stesso blocco su una landing del builder; sostituzione video senza cambiare lo snippet | B |
| D · Controlli avanzati, T15-17 | Barra accelerata, seeking per chi torna, temi, preset VSL/Completo, fullscreen, capitoli | C |
| E · CTA, T18-22 | CTA al minuto scelto con pausa, modulo CRM dentro il player che crea il contatto, countdown persistente, exit thumbnail, scadenza servita col 410, reveal content e script di pagina equivalente a quello usato oggi | C (D non blocca) |
| F · Analytics, T23-26 | Curva di retention con marker CTA, play/unmute rate, CTR per CTA, export CSV; automazione "minuto X → tag" che scatta con `?em=` | C; E per il tracking CTA |
| G · API e MCP, T27-29 | Un agente MCP carica un video da URL, imposta una CTA e restituisce lo snippet; OpenAPI pubblicata; guida online in bozza | B-F per le superfici da esporre |
| H · Extra e rilascio, T30-33 | Gallerie, CTA prodotto col checkout CRM, collaudo completo, canary con installazione pilota | Tutte |

E può partire appena C è stabile; D e F procedono in parallelo se serve. Evitare modifiche simultanee non coordinate a: migrazioni tenant, matrice permessi, contratto eventi, `video_jobs`.

## Verifiche trasversali per ogni tappa

- Prima il test che riproduce il caso, poi il codice. Typecheck, lint, build, Vitest mirato, `pnpm check:names`, prova reale (curl o browser) prima della revisione indipendente di tappa.
- La suite corsi completa gira a ogni tappa che tocca il motore condiviso (B su tutte): stessi numeri di prima.
- Schema additivo, operazioni atomiche, audit, i18n it/en/es, tema chiaro/scuro, mobile 375 px, stati di caricamento e di errore espliciti.
- Nessun deploy implicito; "niente deploy" finché non richiesto.

## Parametri iniziali adottati (modificabili in revisione)

| Parametro | Valore proposto | Motivo |
|---|---|---|
| Autoplay default | Muto con overlay, click riparte da zero | Il pattern VSL che l'utente usa oggi |
| Resume default | Chiedi (Riprendi/Ricomincia) | Rispetta lo spettatore, massimizza i minuti visti |
| Seeking default | Mai (preset VSL) | Come nella piattaforma di riferimento per i funnel |
| Firma HLS | Solo con "Limita ai domini", TTL 15 min | Cache CDN piena per il caso comune |
| Bucket retention | max(2 s, durata/100), max 200 | Curva leggibile e righe piccole |
| Soglia completamento | 95% | Code dei VSL spesso con CTA finale |
| Percentuali evento CRM | 25/50/75/95 | Standard di settore |
| Tetto unici | 50.000/video/giorno, poi stima | Costo limitato, trasparenza in UI |
| Cache manifest | 30-60 s, riscritto per richiesta se firmato | Quick replace quasi immediato senza purge |
| Slot transcodifica | 2 condivisi con i corsi (configurabili) | Nessun aumento di spesa non richiesto |
| Identità per automazioni | Solo verificata: `avk`, modulo, tracker | L'`em` dichiarato non basta; interruttore di workspace per il comportamento attuale |
| Flush eventi | 30 s in regime, immediato sui critici | ~60-70 invii per spettatore di 30 min |
| Grace della sorgente sostituita | 48 h | Le sessioni a metà riproduzione finiscono il video |
| Budget eventi | 2 M/video/giorno, poi campionamento dichiarato | Tetto al costo della coda anche sotto flood |
