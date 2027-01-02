# Analytics di visione

## 1. Cosa misura (e cosa no)

Metriche per video, per giorno, filtrabili per intervallo, dominio e dispositivo:

- **Caricamenti** (player montato) e **anteprime mute** (autoplay muto partito).
- **Play**: prima riproduzione con audio. L'autoplay muto **non** è un play (correzione del dato gonfiato della versione precedente).
- **Unmute rate** = play / anteprime mute, quando Smart Autoplay è attivo.
- **Spettatori unici** e **di ritorno** (viewer key), esatti per giorno, con stima dichiarata oltre il tetto giornaliero; il valore di periodo è la somma dei giorni, etichettata come tale.
- **Curva di retention**: % di spettatori ancora presenti per bucket temporale (bucket = max(2 s, durata/100)); i secondi muti contano in una serie separata, sovrapponibile nel grafico.
- **Tempo medio visto**, **completamenti** (soglia default 95%).
- **CTA**: impression, click, CTR, tempo medio del click, per `cta_id`.
- **Momenti**: quante volte raggiunti.
- Ripartizioni: dominio della pagina (top 20/giorno), classe dispositivo (desktop/mobile/tablet). Sono ripartizioni dei totali giornalieri: non si incrociano tra loro né con la curva di retention (lo schema non lo permette e la UI non lo promette).

Non misurati in questa versione: geografia, referrer/UTM dello spettatore anonimo, ricavi per video, realtime "spettatori adesso" (eventuale dopo la fase H), quartili espliciti (derivabili dalla curva).

## 2. Eventi dal player

| Evento | Note |
|---|---|
| `load` | player montato, config ok |
| `preview` | autoplay muto partito |
| `play` | con audio; porta `resumed: boolean` |
| `progress` | ogni 30 s di riproduzione effettiva (come il portale): secondi visti nel periodo + bucket coperti (bitmap compressa), `muted: boolean` |
| `pause`, `ended` | con posizione |
| `cta_view`, `cta_click` | con `cta_id` e posizione |
| `moment` | con `moment_id` |
| `identify` | una tantum: `em` dall'URL, `visitor_id` tracker, o submission modulo |

Trasporto: flush ogni 30 s in regime (un invio porta il `progress` corrente più gli eventi accumulati), immediato per `play`, `cta_click`, `moment`, `ended` e a `visibilitychange`/`pagehide` con `sendBeacon` (fallback `fetch keepalive`), max 50 eventi per invio, body max 16 KB. Uno spettatore che guarda 30 minuti produce circa 60-70 invii, non centinaia. Ogni evento ha un `eid` casuale per la deduplica. Conteggio dei secondi realmente riprodotti con l'algoritmo del portale (`packages/portal/src/app/progress.ts`: salti > 4 s × velocità esclusi).

## 3. Ingest e aggregazione

```text
POST /vd/:slug/:embedId/events (edge, CORS aperto, no cookie)
  → validazioni sincrone economiche: embed esistente in cache host (60 s), payload Zod,
    dimensioni, rate limit per IP (20 batch/min per embed, 60 complessivi), niente auth
  → la query della pagina non viaggia mai: page_url ridotto a hostname già all'edge;
    l'eventuale email di identify cifrata all'edge con la chiave dell'installazione
  → Queue `video-events` (batch 100 / 2 s) + DLQ e replay cron (pattern apps/edge/src/analytics/):
    nel WAL R2 e nella DLQ non c'è PII in chiaro
  → consumer: clamp anti-frode per viewer (primo progress max 35 s, poi min(60, delta + 5)),
    id e dimensioni rivalidati
  → gateway core → op `videos.ingestStats`: NELLA STESSA TRANSAZIONE del TenantDb stanno
    la dedupe `eid` (tabella rolling 7 giorni con tetto per video), gli UPSERT degli aggregati
    e l'outbox degli eventi CRM: un retry del batch non conta due volte e non riemette eventi.
    Chunk da 90 parametri, con un test fisso che lo verifica
  → budget per video: 2 M eventi/giorno; oltre, campionamento dichiarato in UI
```

Scelte e motivi:

- **Niente scrittura diretta nel TenantDb per evento** (il pattern shortlink "una chiamata DO per click" non regge gli heartbeat video).
- **Niente Analytics Engine**: nel repo AE ha solo scritture e la lettura richiederebbe token API esterni; gli aggregati in TenantDb si interrogano con le API normali e finiscono nei backup/restore esistenti.
- **Non si riusa `POST /e` del tracker siti**: risponde 403 se l'host non è tra gli hostname del sito (`apps/edge/src/analytics/routes.ts`), mentre i video vivono su domini arbitrari. Endpoint proprio con la stessa infrastruttura di coda.
- Tabelle e tetti in [02-architettura.md](02-architettura.md) § 2: righe per (video, giorno), JSON capped, unici con tetto e purge a 35 giorni. Nessuna tabella cresce con gli eventi.
- `identify` con email: l'email non viene mai salvata negli aggregati; serve solo a risolvere il contatto nel consumer e viene scartata.

## 4. UI del dettaglio video

- Grafico retention con overlay dei marker CTA e momenti (per decidere dove mettere le CTA si vede subito dove cade la curva).
- Cards: play, play rate, unmute rate, tempo medio, completamento, spettatori unici.
- Tabella CTA con CTR; tabella domini; intervallo 1-90 giorni; confronto prima/dopo una sostituzione video (badge "Sostituito il ...").
- Export CSV dell'aggregato filtrato (standard tabelle del progetto).
- Stato vuoto e stato errore espliciti: se l'ingest è indietro (coda in ritardo), la UI mostra "dati fino alle HH:MM", mai zeri silenziosi (correzione del difetto della versione precedente con AE senza token).

## 5. Privacy e GDPR

- Viewer key: UUID casuale, salvato come `viewer_hash = SHA-256(viewer_key + salt_tenant)` nelle righe degli unici; nessun IP persistito, UA ridotto a classe dispositivo.
- Nessun cookie: localStorage first-party della pagina ospite; il player non traccia tra siti diversi (chiave per origin, è una proprietà, non un limite).
- Spettatori identificati: il collegamento contatto-visioni vive negli eventi CRM del contatto; merge e cancellazione contatto seguono i percorsi GDPR esistenti; la cancellazione rimuove gli eventi, gli aggregati anonimi restano perché non riconducibili.
- Banner/consenso: il player da solo non richiede consenso (nessun tracciamento cross-site, nessun dato personale senza azione esplicita); `em` nell'URL e moduli sono responsabilità della pagina, documentato nella guida. In più, modalità senza memoria: `data-amable-consent="none"` sul div (o impostazione del video) spegne localStorage (niente resume/ReVisit) e lascia solo aggregati anonimi di sessione, per chi monta il player prima del consenso ai cookie.
- L'email di `identify` viaggia cifrata dall'edge al consumer, viene scartata dopo la risoluzione del contatto e non entra mai in WAL, DLQ o log.
