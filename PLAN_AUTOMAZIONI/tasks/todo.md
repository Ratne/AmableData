# Attività di sviluppo

### Fase A · Fattibilità tecnica

- [x] **T01** Documentare architettura esistente, punti di integrazione e confronto con Zapier.
- [x] **T02** Realizzare il prototipo Dynamic Worker con QuickJS WebAssembly.
- [x] **T03** Verificare isolamento fra esecuzioni consecutive e concorrenti.
- [x] **T04** Verificare limiti CPU, memoria, Promise, timeout e cicli infiniti.
- [x] **T05** Provare `fetch` tramite gateway RPC controllato.
- [x] **T06** Provare caricamento librerie, dimensione del bundle e costi.

**Criterio di avanzamento:** dimostrare che codice arbitrario e librerie non possono accedere alle risorse del CRM, che i dati non passano fra esecuzioni e che i consumi risultano sostenibili.

### Fase B · Mockup e progettazione UX

- [x] **T07** Mockup interattivo del passo JavaScript.
- [x] **T08** Mockup delle configurazioni input e output.
- [x] **T09** Mockup delle Decisioni con risultati precedenti.
- [x] **T10** Mockup gestione librerie, destinazioni e credenziali.
- [x] **T11** Anteprime desktop e mobile, revisione e approvazione.

### Fase C · Motore dei risultati

- [x] **T12** Estendere gli schemi condivisi e i riferimenti tipizzati.
- [x] **T13** Migrazioni additive per contesti e risultati.
- [x] **T14** Propagazione dei risultati fra passi, sequenze e rami.
- [x] **T15** Gestione attese, riprese, cancellazioni e nuovi ingressi.
- [x] **T16** Validazione dei riferimenti durante la pubblicazione.
- [x] **T17** Estensione delle Decisioni con condizioni miste.

### Fase D · HTTP controllato

- [x] **T18** Gestione amministrativa delle destinazioni autorizzate.
- [x] **T19** Gestione cifrata delle credenziali.
- [x] **T20** Gateway HTTP condiviso fra JavaScript e Richiesta HTTP.
- [x] **T21** Registrazione delle chiamate e prevenzione dei duplicati.
- [x] **T22** Gestione degli esiti incerti e riconciliazione dopo ripristino.
- [x] **T23** Migrazione guidata delle automazioni esistenti.
- [x] **T24** Output JSON e testuale delle Richieste HTTP.

### Fase E · JavaScript e librerie

- [x] **T25** Integrazione definitiva del runtime isolato.
- [x] **T26** Implementazione `inputData`, `return`, `output`, console e funzioni temporali.
- [x] **T27** Installazione npm tramite container dedicato.
- [x] **T28** Versionamento, integrità e conservazione dei bundle.
- [x] **T29** Catalogo, revoca librerie e verifica compatibilità.
- [x] **T30** Quote, limiti, sospensioni e interruttore di emergenza.

### Fase F · Interfaccia e integrazioni

- [x] **T31** Editor CodeMirror integrato nella Sequenza.
- [x] **T32** Selettore degli input e autocompletamento.
- [x] **T33** Prova codice con dati e risposte simulate.
- [x] **T34** Rilevamento e configurazione degli output.
- [x] **T35** Integrazione dei risultati nelle azioni CRM.
- [x] **T36** Integrazione dei risultati nelle email e nelle azioni delle app.
- [x] **T37** Aggiornamento del simulatore e della cronologia.
- [x] **T38** Traduzioni italiano, inglese e spagnolo.

### Fase G · Distribuzione e verifiche

- [x] **T39** Aggiornamento configurazioni Wrangler, sviluppo locale e self-hosting.
- [x] **T40** Aggiornamento installer e manifest del repository `amable-cloud`.
- [x] **T41** Aggiornamento API, OpenAPI, MCP, documentazione ed esempi.
- [x] **T42** Test di sicurezza, regressione, carico e compatibilità.
- [x] **T43** Revisione indipendente e correzione dei problemi rilevati.
- [x] **T44** Preparazione del rilascio, monitoraggio e procedura di rollback.

Le prove ripetibili sono raccolte nel [collaudo](../13-test-e-accettazione.md), nelle [misure su Cloudflare](../10-costi-cloudflare.md) e nel [resoconto della sandbox](../prototipo/README.md). La pubblicazione e le verifiche sui canali seguono la [procedura di rilascio](../14-rilascio.md).

---
