# Stima dei costi Cloudflare

Numeri della pipeline esistente da `docs/courses.md` e `packages/api-types/src/courses/index.ts:633` (`COURSE_VIDEO_COST_PER_SECOND_USD = 0.0001114`). Tutto nell'account Cloudflare dell'installazione: nessun costo per visualizzazione verso terzi (la piattaforma usata oggi fattura per piano e limiti di traffico; qui si paga solo l'infrastruttura).

## 1. Transcodifica (una tantum per video)

- Container `standard-4`: circa **$0,15 per ora di sorgente 1080p** (fino a $0,23 osservato), circa 23 minuti di container per ora di video.
- Un VSL di 40 minuti: circa $0,10. Cento video da 30 minuti: circa $7,50.
- Il contatore `compute_s` per video resta, quindi il costo è attribuibile.

## 2. Storage R2

- Rendition HLS: circa **4,5 GB per ora** di video (3 rung) + sorgente conservata.
- VSL 40 min: 3 GB HLS + sorgente (es. 2 GB) ≈ 5 GB ≈ **$0,075/mese** ($0,015/GB-mese).
- 100 video da 30 min: ≈ 340 GB ≈ $5,1/mese.

## 3. Consegna (il punto dove la cache cambia tutto)

Senza egress fee (R2 → Workers → internet è gratuito). Si paga:

- **Richieste Worker edge**: $0,30/milione dopo la quota. Un video di 30 min = ~300 segmenti; 10.000 visualizzazioni complete ≈ 3 M richieste ≈ **$0,90** (in pratica meno: la retention media taglia i segmenti finali). Gli invii di eventi aggiungono ~0,6 M richieste ≈ $0,18.
- **Letture R2 (classe B, $0,36/milione)**: la cache interna dei byte legge un segmento da R2 una volta per PoP per finestra di cache, non per spettatore. 10.000 viste dello stesso video ≈ poche migliaia di letture R2: **centesimi**. Senza cache (stile portale `private`) sarebbero 3 M letture ≈ $1,08 ogni 10.000 viste: è il motivo della scelta in [02-architettura.md](02-architettura.md) § 4. Il rapporto di hit va misurato al pilota, non dato per scontato.
- **Queue video-events**: $0,40/milione di operazioni (scrittura + lettura + ack ≈ 3 op/messaggio). Uno spettatore di 30 min ≈ 60-70 invii; 10.000 viste complete ≈ 0,65 M messaggi ≈ 2 M operazioni ≈ **$0,80**.
- Scritture TenantDb: aggregati per (video, giorno), non per evento: trascurabile. Righe unici: fino a 1,75 M per video nel caso peggiore (tetto 50.000 × purge 35 giorni), dentro i limiti del DO (10 GiB).

## 4. Totale indicativo

| Scenario mensile | Costo stimato |
|---|---|
| 20 video, 5.000 viste totali | < $2 |
| 100 video, 100.000 viste | $15-30 |
| VSL virale, 1 M viste su un video | $90-180 se tutti guardassero per intero (≈$90 di sole richieste segmenti + ≈$70 di coda eventi); con la retention tipica, in pratica $40-80 |

Il budget di 2 M eventi/video/giorno ([05-analytics.md](05-analytics.md) § 3) mette un tetto al costo della coda anche sotto flood.

Da comunicare al cliente dell'installazione: i costi stanno nel suo account Cloudflare (piano Workers Paid già richiesto dal CRM); nessun nuovo servizio a pagamento, nessuna licenza.

## 5. Controlli sul costo

- `hls_bytes` e `compute_s` per video già previsti: mostrare nella lista admin lo spazio occupato, come per i corsi.
- Limiti ereditati: 10 GiB sorgente, 6 h, 2 transcodifiche concorrenti per installazione (coda condivisa coi corsi: un carico anomalo di upload non moltiplica i container).
- Tetto unici/giorno e JSON capped: nessuna tabella cresce con il traffico.
- Cache hit ratio osservabile: header di debug `x-cache` sul percorso HLS nelle prime settimane.
