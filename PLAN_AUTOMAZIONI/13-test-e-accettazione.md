# Prove di accettazione

| Percorso | Evidenza attesa |
|---|---|
| Editor → Prova → Decisione | Lo stesso output tipizzato determina il ramo nella prova e nell’esecuzione reale |
| Bozze, rinomina e versioni | Una rinomina conserva i riferimenti. Una versione attiva conserva il bundle approvato |
| Rami, attesa lunga e cancellazione | Output indipendenti; recupero dopo attesa oltre 7 giorni; eliminazione effettiva dei dati |
| Revoca e riconciliazione | Nessuna chiamata ulteriore dopo revoca. Scrittura incerta mantenuta sospesa anche dopo ripubblicazione |
| Prova di isolamento reale | Nessun residuo tra contatti, limiti per CPU/memoria/Promise verificati sul runtime effettivo |
| Installazione npm | Lockfile e digest riproducibili, errore comprensibile per un pacchetto incompatibile |
| Ruoli | Marketing pubblica e prova ma non modifica credenziali, limiti o catalogo amministrativo |

Il test del mockup esercita interazioni e layout su 1440×900 e 375×812. Il test del prototipo verifica il runtime secondo il suo resoconto dedicato. L’evidenza di produzione deve includere anche normale endpoint autenticato, installazione Cloudflare di prova e osservabilità del rilascio. [Test mockup](mockup/verifica.py) · [Resoconto del prototipo](prototipo/README.md)

Nel frontend, Vitest controlla i passi precedenti raggiungibili, i risultati facoltativi sulle diramazioni, la chiusura del contesto al nuovo Goal, le copie di Sequenze e la conservazione dei filtri misti. Il test Chromium apre le pagine del CRM compilato, cambia le impostazioni, aggiunge destinazione e pacchetto, apre CodeMirror e segue la risposta di prova fino alla simulazione. Usa risposte API e una sessione di modifica fittizie. [Test del grafo](../apps/web/test/automations/javascript-data.test.ts) · [Test del frontend](../apps/web/test/automations/javascript-browser.py)

[Indice del progetto](README.md)


## Collaudo eseguito il 24/12/2026

Il test [e2e-local.mjs](prototipo/e2e-local.mjs) usa un’installazione locale con login e TOTP, prepara una destinazione, verifica la risposta simulata e il suo Content-Type, pubblica il grafo e iscrive un contatto di prova. Il valore 42 attraversa una Decisione e diventa il punteggio del contatto. Chromium apre con la sessione reale le impostazioni e l’editor su desktop e verifica la vista mobile. Lo [smoke dell’editor](../apps/web/test/automations/javascript-browser.py) copre anche completamento del codice, copia della chiave di riconciliazione e salvataggio dei rami.

La suite del CRM ha superato 4.704 test in 480 file. Il prototipo esegue altre 18 prove su isolamento, timeout, librerie e workerd. Le regressioni sul gateway coprono anche finestra di idempotenza scaduta, credenziale ruotata, errore DNS intermedio e annullamento mentre il destinatario sta rispondendo. La [prova Docker](../containers/automation-packages/test/verify-lock-image.mjs) verifica due build a partire dallo stesso lockfile npm.

La preview remota Cloudflare esegue il runner di produzione con risposte HTTP simulate. Le prove di scrittura usano servizi di collaudo con esiti controllati.
