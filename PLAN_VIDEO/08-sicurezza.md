# Sicurezza e privacy

Modello delle minacce e contromisure. Regola generale: ogni controllo che conta sta sul server; il player applica solo l'esperienza.

## 1. Contenuto video

| Minaccia | Contromisura |
|---|---|
| Hotlinking dell'embed su siti altrui | Opzione "Limita ai domini autorizzati" (max 50, pattern dei form): `config` verifica `Origin`/`Referer` e consegna URL HLS firmati TTL 15 min, contesto HMAC dedicato `amable/video-embed/v1` derivato da `EDGE_GATEWAY_SECRET` (mai riusare il contesto del portale: un token non deve valere su entrambe le superfici) |
| Scraping del video | Dichiarato: senza DRM chi può guardare può scaricare. La firma a scadenza alza il costo; la UI non promette di più |
| Visione dopo la scadenza | `expires_at` verificato su ogni richiesta (config, playlist **e segmenti**) prima della cache interna: allo scadere non esce più un byte, anche con URL già in mano |
| URL firmati che girano | TTL 15 min, rinnovo dal player via `config` che riverifica dominio e scadenza a ogni giro |
| Accesso al sorgente | `source.*` mai servito dall'edge pubblico; solo HLS e poster |
| Path traversal sui file HLS | Whitelist dei nomi file (pattern `COURSE_HLS_FILE_RE`), `jobId` validato, chiave R2 costruita, mai concatenata dall'input |
| Cache che aggira firma o scadenza | La cache dei byte è interna al Worker: ogni richiesta viene verificata (tenant, stato, scadenza, firma) **prima** del lookup; le playlist firmate sono riscritte per richiesta e mai messe in cache con le firme dentro; chiave senza query e senza header del client; niente `Vary`; prove Range 206 ↔ GET 200 |

## 2. Ingest eventi

| Minaccia | Contromisura |
|---|---|
| Flood di eventi falsi | Rate limit per IP (20 batch/min per embed), batch max 50 eventi / 16 KB, Zod severo, dedupe `eid` atomica con gli aggregati (7 giorni, tetto per video), clamp dei secondi per viewer (primo progress max 35 s, poi min(60, delta+5)), budget 2 M eventi/video/giorno con campionamento dichiarato: il danno massimo è rumore limitato e visibile, nessuna riga cresce per evento |
| Gonfiare gli unici | Tetto 50.000 viewer_hash/video/giorno poi stima dichiarata; nessun costo illimitato |
| Iniezione via `page_url`/dominio | Normalizzazione a hostname, top 20 per giorno, escape in UI come ovunque |
| Email falsa in `identify`, o link inoltrato con l'email di un altro | Identità a due livelli ([01-funzionalita.md](01-funzionalita.md) § 3): automazioni, tag e webhook solo con identità **verificata** (token firmato `avk` emesso dal CRM, modulo inviato, tracker); l'`em` dichiarato attribuisce solo statistiche a contatti già esistenti (mai creazione implicita); l'interruttore di workspace che lo promuove è una scelta esplicita del titolare, con avviso |
| Payload verso terzi con PII | L'email viaggia solo nel POST eventi (body, https), mai in query string verso il CRM, mai nei log strutturati, scartata dopo la risoluzione del contatto |

## 3. CTA e HTML custom

- L'HTML custom gira sulla pagina del cliente, per scelta (come la piattaforma di riferimento). Difese: permesso dedicato `videos:html` (classe publish, default solo admin, mai incluso in `videos:write`: vale anche per API key e MCP), avviso permanente in editor, anteprima admin solo in iframe `sandbox` (mai esecuzione nella sessione admin), audit con diff, opzione per CTA di isolamento in iframe anche sulla pagina pubblica.
- La definition pubblica servita al player è una proiezione: niente id interni, note, nomi di template, impostazioni workspace.
- CTA modulo: tutte le difese del modulo restano attive (Turnstile se configurato, `allowed_domains` del form, rate 30/10 min per IP, honeypot → `failed`).
- Reveal Content agisce solo su attributi che il proprietario della pagina ha scritto: il player non tocca altri nodi della pagina.

## 4. Piattaforma

- Permessi nuovi `videos:read|write` nella matrice ruoli; nessuna rotta senza `crmRoute(permission, ...)`.
- Audit su ogni scrittura (capitolo 6 § 3); le statistiche non sono riscrivibili via API.
- Upload: sniff del container dai byte (mai dal nome), limiti 10 GiB/6 h/4096 px ereditati, rate 120/min per tenant+utente.
- Import da URL: anti-SSRF esistente (blocchi IP privati, max 5 redirect).
- Tenant isolation: tenant sempre dal lookup host/slug, mai dal payload; op TenantDb con chiavi di dominio come il resto del CRM.
- Transcoder: container senza internet (`enableInternet: false`), gateway fenced per job (409 su job superato), nessun segreto nel container: invariato.
- Migrazioni solo additive (tenant 0073+, installazione 0026+), `_down` dove possibile, `--local` prima di `--remote`.
- Soft delete ovunque: cestino 30 giorni per video e template; il purge cancella R2 e righe col pattern corsi.
- Queue nuova con DLQ e replay: un bug nel consumer non perde eventi né blocca l'edge.
- Niente nomi di prodotti terzi nel codice (`CONTRIBUTING.md`, `scripts/check-forbidden-names.mjs`): il modulo si chiama `videos`, anche il piano non cita piattaforme concorrenti.

## 5. Privacy (GDPR)

- Nessun IP persistito; UA ridotto a classe dispositivo; viewer key hashata con salt del tenant negli unici.
- Nessun tracciamento cross-site: storage per origin, nessun cookie di terza parte, nessun fingerprinting.
- Cancellazione contatto: gli eventi video del contatto seguono la cancellazione GDPR esistente; gli aggregati anonimi non sono dato personale.
- Trasparenza: guida pubblica che elenca cosa raccoglie il player, per i DPO dei clienti.
- Dati di prova: mai email reali nei test; gli esempi usano indirizzi di test dell'installazione.

## 6. Cosa resta accettato come rischio

1. Un video "pubblico" (senza limite domini) è visibile a chiunque abbia l'URL del manifest: come un video non in elenco. Mitigazione solo reputazionale (embed_id non enumerabile: nanoid da 21 caratteri, ~126 bit; gli id d'esempio nei documenti sono accorciati).
2. L'HTML custom è potente per definizione: chi ha `videos:html` può mettere script sulle pagine dove il cliente incorpora il video. Stesso potere che un admin ha già con il builder e i form; permesso separato e tracciato in audit.
3. La curva di retention può essere sporcata da bot che eseguono JS; i clamp limitano l'effetto, non lo azzerano.
