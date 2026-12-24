# Runtime JavaScript delle automazioni

Il passo esegue il codice e le librerie in una nuova istanza QuickJS WebAssembly a ogni invocazione. Il Core riutilizza il Dynamic Worker esterno con una chiave composta da tenant e digest del runner. Gli script dell’admin, i contatti e le versioni delle librerie viaggiano come dati. Cambiando uno script, la chiave del Worker resta la stessa. [API Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/api-reference/)

## Riprodurre la verifica locale

Dalla radice del monorepo, con le dipendenze del workspace installate e Node 24 o 26, eseguire:

```sh
cd PLAN_AUTOMAZIONI/prototipo
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

La CI esegue gli stessi comandi. `npm run build` ricostruisce il modulo TypeScript distribuito in `apps/core/src/automation/javascript-runtime/generated.ts`. Il primo controllo di `npm test` ricompila il Worker, ricalcola il digest di JavaScript e Wasm e verifica la corrispondenza con il file distribuito. Il file lock fissa QuickJS 0.32.0 e la toolchain del test. [Script di build](build-runner.mjs)

## Prove del 24 dicembre 2026

| Verifica | Risultato osservato |
| --- | --- |
| Dynamic Worker in locale | Il vero processo `workerd` carica il Wasm precompilato. Il Core ottiene `42` dal figlio. |
| Dynamic Worker su Cloudflare | `POST /probe` su anteprima autenticata, HTTP 200. Risultato `{"answer":42,"ora":3}`, una chiamata al gateway simulato, limite Cloudflare impostato a 250 ms CPU. |
| Isolamento dei contatti | Due invocazioni simultanee e una successiva mantengono dati, callback e variabili globali separati. |
| Rete | Il controllo positivo del Worker genitore raggiunge un servizio locale di prova. Il figlio con `globalOutbound: null` riceve un diniego e il servizio osserva solo la richiesta del genitore. |
| Richieste asincrone | `GET` e `POST` attraversano il callback assegnato alla singola invocazione. Anche con `Promise.all` il gateway le riceve in ordine. Un POST sospeso per 15 secondi termina con `js_gateway_uncertain` e la richiesta successiva resta ineseguita. |
| Dati e orologio | Oggetti, liste, numeri, booleani e `null` mantengono il proprio tipo. Per il 29 marzo 2026 alle 01:00 UTC, `time.now('Europe/Rome').hour` restituisce `3`. `Date.now()` e `new Date()` leggono l’istante fissato dal motore. |
| Librerie | Il vero bundle CommonJS di `decimal.js@10.6.0` calcola `0.10 + 0.20` come `"0.30"`. La distribuzione QuickJS usata qui non espone `Intl`; `time.now` usa il database dei fusi orari del Worker ospite. |
| Limiti | Ciclo sincrono, catena infinita di Promise, allocazioni eccessive e richieste oltre budget falliscono. Un’esecuzione successiva torna a restituire `42`. |
| Log | La prova espone messaggi limitati e riga di errore. Nell’esecuzione ordinaria i log e i messaggi contenenti dati dello script restano privati. |
| Builder npm | Nel registro HTTPS isolato la libreria richiede una dipendenza transitiva con versione `^1.0.0`. La prima risoluzione sceglie `1.0.0`. Dopo la pubblicazione simulata di `1.1.0`, una nuova risoluzione la vede. Ricostruendo dal lock originale con i metadati disattivati, il container usa ancora `1.0.0` e produce gli stessi 186 byte. |
| Coda e artefatti | Nel test su workerd, un Durable Object SQLite elabora la coda dopo richieste concorrenti duplicate. Un tentativo di sovrascrittura trova `package_artifact_conflict` e conserva l’oggetto R2 preesistente. |
| Artefatto installabile | Il dry-run di Wrangler emette un modulo Wasm separato. Il dry-run dello script reale `amable-cloud/control-plane/scripts/publish-release.mjs` lo registra nel manifest del Core come `wasm`. |

Il limite dell’heap Wasm è 16 MiB per invocazione, con memoria massima fissata all’istanziazione. Si aggiungono uno stack QuickJS da 256 KiB, un budget degli interrupt e 2.048 operazioni asincrone dell’interprete. La scadenza complessiva è 15 secondi. Il runtime accetta al massimo cinque richieste. Ogni test usa dati sintetici. Il riscontro remoto verifica il carico funzionale fisso, mentre le prove di esaurimento sono locali. [Prova su workerd](workerd.test.mjs) · [Test del runner distribuito](runtime.test.mjs) · [Probe remoto a codice fisso](remote-probe.ts)

Il comando di sviluppo del CRM abilita il builder con `--containers`. Sul server di verifica il proxy Docker di Wrangler è partito, ma il collegamento al gateway sul bridge `172.17.0.1` è scaduto. Il test Docker isolato e il test su workerd coprono separatamente quel punto di collegamento. [Configurazione del bridge usato anche per i Corsi](../../docs/courses.md) · [Test di coda, R2 e caricamento](package-builder.test.mjs)

## Riprodurre una build npm

Il builder risolve la versione richiesta una volta per tenant. Salva il `package-lock.json` npm v3 completo in R2 sotto `automation-js/<tenant>/libraries/locks/<sha256>.json`. La chiave `locks/pins/<nome-codificato>@<versione>.sha256` si crea soltanto se assente. Due richieste concorrenti adottano così lo stesso lockfile. Prima di ogni `npm ci`, il coordinatore ne ricalcola il digest, controlla il pacchetto diretto e verifica le sorgenti e le integrità di tutte le dipendenze. Il manifest pubblicato riporta `lockfile_key` e `lockfile_sha256`. [Formato del lockfile npm](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/) · [Comando npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/)

Il test con Docker parte da directory npm vuote, esegue due build con il lock iniziale e confronta i byte. Alla seconda build il registro locale accetta soltanto i tarball bloccati e l’audit. Il test esegue anche una risoluzione distinta per controllare che il registro proponga effettivamente la nuova versione transitiva. Richiede Docker, Node, npm e OpenSSL. Dalla radice del progetto:

```sh
docker buildx build --platform linux/amd64 --load -t amable-automation-packages:local containers/automation-packages
node containers/automation-packages/test/verify-lock-image.mjs
```

Nella prova del 24 dicembre 2026 le due build hanno prodotto lo stesso SHA-256 `86a1447e158528b95e5d98a55d4aa42ff4d1b16f5444ab5e2d1845f527d6872d`. Il container ha eseguito npm con rete Docker `none` e con il solo registro HTTPS di prova sul loopback. La licenza Unicode ha conservato il proprio testo anche quando la richiesta HTTP ha diviso un carattere tra due chunk. [Prova Docker ripetibile](../../containers/automation-packages/test/verify-lock-image.mjs) · [Test del pin e delle scritture concorrenti](../../apps/core/test/automation/package-builder.test.ts)

## Dimensione e costi

La build verificata contiene 63.950 byte di JavaScript del figlio e 503.134 byte di Wasm. Il digest stampato da `npm test` cambia se cambia uno dei due. Per l’addebito, Cloudflare distingue codice, identificatore del Dynamic Worker e giorno di utilizzo. Serve Workers Paid. Oltre le quote incluse, il listino indica 0,002 USD per Worker univoco al giorno, 0,30 USD per milione di richieste e 0,02 USD per milione di millisecondi CPU. L’uso effettivo è visibile in Workers & Pages nell’account dell’installazione. [Listino Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/pricing/) · [Stima completa con R2 e Containers](../10-costi-cloudflare.md)
