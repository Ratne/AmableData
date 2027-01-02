# Esito della review avversaria

Review condotta da un worker Codex (modello gpt-6.3-astra) in sola lettura su piano, sorgenti del repo e mockup (Chromium, anche 375 px), il 02/01/2027. Ha verificato a campione le citazioni del piano sul codice (migrazioni 0072/0025, `gateway.ts:118`, `Form.tsx:245-250`, `dedicated.ts`, `risk.ts`, `render.ts:1628`, `portal/video.ts`, `webhooks/service.ts`) trovandole corrette, e ha prodotto 15 rilievi: 4 critici, 8 importanti, 3 minori. Verdetto iniziale: non implementabile senza correzioni. Tutti i rilievi sono stati accolti e incorporati nei documenti; nessuno è stato scartato.

## Critici (tutti corretti)

| # | Rilievo | Correzione |
|---|---|---|
| 1 | La cache `public, immutable` con chiave senza firma avrebbe servito segmenti a chiunque dopo la prima visita e anche dopo la scadenza del video | Riscritto [02](02-architettura.md) § 4 e [08](08-sicurezza.md): verifica di tenant, stato, scadenza e firma **a ogni richiesta, prima** della cache interna dei byte; playlist firmate riscritte per richiesta e mai cacheate; risposte protette `private, no-store`; prove Range 206 ↔ GET 200 |
| 2 | `?em=` su dominio ammesso non prova l'identità: un link inoltrato con l'email altrui faceva scattare tag e webhook | Identità a due livelli ([01](01-funzionalita.md) § 3): automazioni solo con identità verificata (link firmato `avk` generato dal CRM, modulo, tracker); `em` resta come identità dichiarata per le sole statistiche, promuovibile con interruttore esplicito di workspace |
| 3 | `videos:write` via API bastava a mettere script sulle pagine dei clienti; la sandbox proteggeva solo l'admin | Scope dedicato `videos:html` (classe publish, default solo admin, mai implicito, valido anche per API key e MCP) + opzione di isolamento in iframe sulla pagina pubblica ([04](04-cta-e-moduli.md) § 3, [06](06-api.md) § 1) |
| 4 | Un rollback del Worker avrebbe fatto processare i job `marketing` dal ramo corsi (claim senza filtro); quattro op attribuite a `dispatch.ts` stanno in `gateway.ts:128,186,245,284`; `transcoder.ts:133` non passa il kind | Rilascio in due passi con claim filtrato sui kind noti ([11](11-rilascio.md) § 1); tabella dei punti di intervento corretta con i file e le righe giuste, kind nelle props del DO, propagato a retry e restore ([02](02-architettura.md) § 3) |

## Importanti (tutti corretti)

5. Sorgente unica per video: una sostituzione fallita perdeva la versione attiva → tabella `video_sources` con slot attiva/pendente, promozione atomica, grace 48 h, clamp di resume e CTA ([02](02-architettura.md) § 2).
6. Ingest: dedupe e clamp senza stato definito, rate troppo largo (6.000 eventi/min/IP), replay gonfiabile → dedupe `eid` atomica con aggregati e outbox nella stessa transazione, rate 20 batch/min per embed, budget 2 M eventi/video/giorno, test fisso del chunk da 90 ([05](05-analytics.md) § 3).
7. Metriche promesse non derivabili dallo schema → aggiunte `buckets_muted` e `video_moment_daily`; unici di periodo dichiarati come somma dei giorni; ripartizioni non incrociate dette esplicitamente ([02](02-architettura.md) § 2, [05](05-analytics.md) § 1).
8. Conti dei costi sbagliati (invii per spettatore sottostimati di 5 volte, scenario da 1 M viste sottostimato) → cadenza progress 30 s, flush 30 s, numeri rifatti: ~$0,80 di coda per 10.000 viste, $90-180 per 1 M viste complete ([05](05-analytics.md) § 2, [09](09-costi-cloudflare.md)); fairness della coda solo per tenant e slot configurabili documentati ([02](02-architettura.md) § 3).
9. Route `/frame` assente dalla tabella, storage dell'iframe partizionato non detto, CSP del builder da comporre con Turnstile/Stripe → route aggiunta con `frame-ancestors`, limiti dell'iframe dichiarati, prova con landing video+modulo+checkout in T14 ([02](02-architettura.md) § 4, [03](03-embed-e-script.md) § 1).
10. Consenso dato per scontato e `page_url` con possibile `em` in query → hostname soltanto già all'edge, email di identify cifrata e mai in WAL/DLQ, modalità `data-amable-consent="none"` senza storage ([05](05-analytics.md) § 3 e § 5).
11. Frame a scelta inesistente nel container (frame fisso al 10%), sottotitoli senza tracce, temi senza gestione → job leggero `poster`, tabella `video_files`, temi in `tenant_meta`, tutto in T09 ([02](02-architettura.md) § 2-3).
12. Incoerenze di fase e criteri vaghi → blocco "Mostra al minuto" spostato in T22 (fase E), soglie numeriche nel gate F, pilota uniformato a 7 giorni, contratti di gallerie e prodotto dentro T30-31.

## Minori (tutti corretti)

13. Default autoplay discordante tra 01 e parametri; chiavi `videoId` vs `embedId` → uniformati (muto con overlay; chiavi sempre su `embed_id`).
14. Mockup: secondi del reveal discordanti tra CRM e demo, countdown fermo in pausa, stato non persistito al reload → demo allineata (880), countdown che continua in pausa, CTA/countdown/reveal persistiti in localStorage con riavvio esplicito.
15. Claim "128 bit" con esempi da 96 → embed_id definito nanoid da 21 caratteri (~126 bit), esempi dichiarati come accorciati.

## Cosa resta da misurare sul campo (non risolvibile a piano)

- Rapporto di hit reale della cache CDN e costi effettivi di consegna (pilota, [11](11-rilascio.md) § 2).
- Politiche di autoplay dei browser reali su dominio https pubblico, Safari iOS in testa ([10](10-test-e-accettazione.md) § 5).
- Comportamento sotto carico dell'ingest oltre i rate simulati.
