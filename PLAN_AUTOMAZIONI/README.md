# PLAN_AUTOMAZIONI · JavaScript nelle automazioni

## Materiale di progetto

[Apri il mockup interattivo](mockup/index.html) · [Anteprima desktop](anteprime/editor-desktop.png) · [Anteprima mobile](anteprime/editor-mobile.png) · [Checklist delle milestone](tasks/todo.md)

Il mockup usa dati fittizi. Le sezioni seguenti documentano il progetto concordato. La disponibilità di una funzione in produzione richiede la verifica del rilascio.

- [Scelte rispetto a Code by Zapier](01-analisi-zapier.md)
- [Percorsi da provare nel mockup](02-esperienza-utente.md)
- [Esempi e risultati attesi](03-esempi-javascript.md)
- [Componenti e confini di esecuzione](04-architettura.md)
- [Dati e risorse esposti allo script](05-sicurezza.md)
- [Procedura per una libreria npm](06-librerie-npm.md)
- [Come autorizzare una chiamata esterna](07-destinazioni-http.md)
- [Trasferimento degli output](08-input-output-condizioni.md)
- [Chi può agire](09-permessi.md)
- [Stima per un’installazione](10-costi-cloudflare.md)
- [Passaggio alle destinazioni autorizzate](11-migrazione.md)
- [Contratti da verificare con lo sviluppo](12-api-e-dati.md)
- [Prove di accettazione](13-test-e-accettazione.md)
- [Controlli di rilascio e ripristino](14-rilascio.md)

## 1. Visione del prodotto

Voglio introdurre nelle automazioni di AmableData un nuovo passo chiamato **Esegui JavaScript**, ispirato a Code by Zapier e integrato direttamente nell'editor esistente.

L'obiettivo è permettere a chi utilizza il CRM di costruire praticamente qualsiasi trasformazione dei dati o integrazione personalizzata, senza dover sviluppare un'applicazione esterna.

Il tutto viene eseguito nell'account Cloudflare del cliente.

### Cosa potrà fare

| Funzionalità | Disponibilità |
|---|---|
| Scrivere JavaScript direttamente nell'automazione | ✅ |
| Utilizzare i dati del contatto | ✅ |
| Utilizzare i dati dell'evento che ha avviato l'automazione | ✅ |
| Utilizzare i risultati dei passi precedenti | ✅ |
| Installare librerie npm autorizzate dall'admin | ✅ |
| Chiamare API esterne con `fetch` | ✅ |
| Utilizzare credenziali senza inserirle nel codice | ✅ |
| Restituire stringhe, numeri, booleani, oggetti e liste | ✅ |
| Utilizzare i risultati nelle Decisioni | ✅ |
| Utilizzare i risultati nelle email e nelle azioni successive | ✅ |
| Provare il codice prima di pubblicarlo | ✅ |
| Visualizzare errori, risultato e log di prova | ✅ |
| Accedere direttamente al database del CRM | ❌ |
| Accedere ai segreti Cloudflare dell'installazione | ❌ |
| Eseguire codice senza limiti di risorse | ❌ |

### Esempio di automazione completa

```text
              Compilazione form
                      │
                      ▼
            Esegui JavaScript
            Normalizza il telefono
                      │
                      ▼
             Richiesta HTTP
            Verifica il numero
                      │
                      ▼
            Esegui JavaScript
            Calcola la priorità
                      │
                      ▼
                 Decisione
                ╱    │    ╲
               ╱     │     ╲
            Alta   Media   Bassa
              │      │       │
           Assegna  Email   Aggiungi
          venditore          tag
```

Ogni passo può utilizzare i risultati prodotti dai passi precedenti, anche dopo un'attesa di giorni o settimane.

---

## 2. Cosa offre Zapier e cosa riprendiamo

Ho analizzato entrambe le guide che mi hai mandato, insieme alla documentazione sulle librerie esterne.

Zapier utilizza Node.js 22 in un ambiente isolato. Permette di configurare gli input, eseguire JavaScript asincrono, effettuare richieste HTTP, restituire risultati e installare pacchetti npm sui piani a pagamento.

| Funzionalità | Zapier | AmableData proposta |
|---|---|---|
| Variabile `inputData` | Sì | Sì |
| `return` e `output` | Sì | Sì |
| `async/await` | Sì | Sì |
| `fetch` | Sì | Destinazioni autorizzate |
| `console.log` | Sì | Sì, durante le prove |
| Librerie npm | Sì | Catalogo e installazione admin |
| Test nell'editor | Sì | Sì |
| Output nelle condizioni | Sì | Sì |
| Array che moltiplicano le esecuzioni | Sì | No, per scelta |
| Ambiente di esecuzione | Node.js | JavaScript isolato su Cloudflare |
| Controllo dell'infrastruttura | Zapier | Cliente |

La compatibilità con gli esempi JavaScript di Zapier sarà un obiettivo esplicito. Non prometteremo compatibilità completa con Node.js e con tutti i pacchetti npm.

**Fonti:** [Esempi JavaScript di Zapier](https://help.zapier.com/hc/en-us/articles/8496197098253-JavaScript-code-examples-in-Classic-Zaps), [Utilizzo di JavaScript](https://help.zapier.com/hc/en-us/articles/8496310939021-Use-JavaScript-code-in-Classic-Zaps), [Pacchetti di terze parti](https://help.zapier.com/hc/en-us/articles/43800622540045-Use-third-party-packages-in-Code-steps).

---

## 3. Come sarà l'editor

Il nuovo passo sarà disponibile dentro **Sequenza**, insieme a Richiesta HTTP, Imposta valore campo, Aggiungi nota e alle altre azioni esistenti.

Cliccandoci si aprirà un editor ampio, con possibilità di espansione a schermo intero.

### Struttura dell'interfaccia

```text
┌──────────────────────────────────────────────────────────┐
│  Esegui JavaScript                             □    ✕    │
│  Calcola priorità del contatto                           │
├──────────────────────────────────────────────────────────┤
│                                                          │
│  Input                                                   │
│                                                          │
│  email       Contatto → Email                       ✕    │
│  importo     Ordine → Totale                        ✕    │
│  paese       Contatto → Paese                       ✕    │
│                                                          │
│  + Aggiungi input                                        │
│                                                          │
│  Librerie     decimal.js        + Aggiungi libreria      │
│                                                          │
│  JavaScript                     Esempi     Espandi       │
│  ┌────────────────────────────────────────────────────┐  │
│  │  1  const importo = Number(inputData.importo);     │  │
│  │  2                                                 │  │
│  │  3  return {                                       │  │
│  │  4    priorita: importo > 500 ? 'Alta' : 'Media',  │  │
│  │  5    vip: importo > 1000                          │  │
│  │  6  };                                             │  │
│  └────────────────────────────────────────────────────┘  │
│                                                          │
│  ▶ Prova codice                                          │
│                                                          │
│  Risultato       Console       Richieste HTTP            │
│  ┌────────────────────────────────────────────────────┐  │
│  │  ✓ Eseguito                                        │  │
│  │                                                    │  │
│  │  priorita     Testo         Alta                   │  │
│  │  vip          Booleano      true                   │  │
│  └────────────────────────────────────────────────────┘  │
│                                                          │
│                                    Annulla    Salva      │
└──────────────────────────────────────────────────────────┘
```

### Editor di codice

Utilizzerei **CodeMirror 6**, caricato soltanto quando viene aperto il passo JavaScript.

- Evidenziazione della sintassi.
- Numeri di riga.
- Autocompletamento degli input configurati.
- Suggerimenti per librerie e funzioni disponibili.
- Errori evidenziati sulla riga interessata.
- Ricerca, indentazione, annulla e ripristina.
- Tema chiaro e scuro.
- Espansione a schermo intero.
- Layout dedicato per smartphone.

L'editor sarà ospitato localmente nell'applicazione, senza CDN.

### Input

Ogni input avrà un nome scelto dall'utente e un valore proveniente da una delle seguenti fonti.

- Valore fisso.
- Campo del contatto.
- Campo personalizzato.
- Dati disponibili del trigger.
- Risultato di una Richiesta HTTP.
- Risultato di un passo JavaScript precedente.
- Data e ora dell'esecuzione.

Lo script riceverà esclusivamente i valori configurati, mantenendo i relativi tipi.

### Prova codice

L'utente potrà inserire dati di esempio oppure utilizzare i campi autorizzati di un contatto selezionato.

La prova mostrerà risultato, tipi dei campi, durata, errori, console e richieste previste.

Le chiamate esterne saranno simulate tramite risposte di esempio. Nessuna scrittura reale durante la prova.

Prima dello sviluppo dell'interfaccia verrà preparato un mockup HTML interattivo desktop e mobile, coerente con la grafica attuale del CRM, da sottoporre alla tua valutazione.

---

## 4. Esempi di utilizzo

### 4.1 Ora attuale di Roma

Per quello che mi hai chiesto **non serve installare nessuna libreria**.

JavaScript dispone di `Intl.DateTimeFormat` e il CRM utilizza già queste funzionalità in `apps/core/src/automation/time.ts`.

Nel nuovo ambiente esporremo una funzione dedicata, basata sull'implementazione nativa del Worker.

```javascript
const roma = time.now("Europe/Rome");

return {
  ora: roma.hour,
  minuti: roma.minute,
  data: roma.date,
  giornoSettimana: roma.weekday,
  aperto: roma.hour >= 9 && roma.hour < 18
};
```

Risultato di esempio:

```json
{
  "ora": 15,
  "minuti": 30,
  "data": "2026-12-24",
  "giornoSettimana": 4,
  "aperto": true
}
```

Successivamente nella Decisione potrai selezionare:

```text
Calcola orario → aperto → È vero
```

Ho verificato anche il cambio dell'ora di Roma con l'implementazione nativa di JavaScript.

| Data UTC | Ora di Roma |
|---|---|
| 29/03/2026 00:59 | 01:59 |
| 29/03/2026 01:00 | 03:00 |
| 25/10/2026 00:59 | 02:59 |
| 25/10/2026 01:00 | 02:00 |

La libreria che probabilmente avevi in mente è **Luxon**. È utile soprattutto per calcoli più complessi sulle date. La sua compatibilità completa con l'ambiente isolato andrà verificata prima di inserirla nel catalogo.

### 4.2 Normalizzazione del numero di telefono

```javascript
const telefono = inputData.telefono
  .replace(/[\s()-]/g, "");

return {
  telefono,
  italiano: telefono.startsWith("+39")
};
```

Il risultato può essere utilizzato in Imposta valore campo oppure in una Decisione.

### 4.3 Calcolo della priorità di un contatto

```javascript
let punti = 0;

if (inputData.importo > 500) punti += 30;
if (inputData.paese === "IT") punti += 10;
if (inputData.cliente) punti += 40;

return {
  punti,
  priorita: punti >= 50 ? "Alta" : "Normale",
  assegnaVenditore: punti >= 50
};
```

### 4.4 Chiamata a un servizio esterno

```javascript
const response = await fetch(
  "https://api.example.com/verifica",
  {
    method: "POST",
    body: JSON.stringify({
      email: inputData.email
    })
  }
);

if (!response.ok) {
  throw new Error("Verifica non riuscita");
}

const risultato = await response.json();

return {
  valida: risultato.valid,
  punteggio: risultato.score
};
```

Le credenziali vengono aggiunte dal server in base alla destinazione autorizzata. Chi scrive il codice non deve conoscerle.

### 4.5 Utilizzo di una libreria npm

```javascript
const Decimal = require("decimal.js");

const prezzo = new Decimal(inputData.prezzo);
const scontato = prezzo.times("0.80");

return {
  prezzoOriginale: prezzo.toFixed(2),
  prezzoScontato: scontato.toFixed(2)
};
```

`require()` sarà una funzione controllata dell'ambiente JavaScript, limitata alle librerie selezionate e autorizzate.

### 4.6 Elaborazione di una lista

```javascript
const prodotti = inputData.prodotti;

return {
  quantita: prodotti.length,
  nomi: prodotti.map(p => p.nome),
  primoProdotto: prodotti[0]?.nome ?? null
};
```

Come concordato, una lista rimane un dato. Dieci prodotti non provocheranno automaticamente dieci invii email.

---

## 5. Sicurezza e architettura Cloudflare

### Il rischio riguarda anche AmableData?

**Sì, indirettamente.**

Il fatto che ogni cliente abbia il proprio account Cloudflare riduce molto il rischio per la tua infrastruttura. Tuttavia, eseguire JavaScript direttamente nel Worker principale sarebbe pericoloso.

Ho verificato alcuni aspetti del progetto.

| Punto verificato | Rischio |
|---|---|
| `automation/ports.ts:62` | Il motore opera con privilegi di sistema e può leggere dati sensibili. |
| `env.ts` | Il Worker principale contiene riferimenti a database, storage, segreti e piattaforma. |
| `automation/engine.ts:2023-2034` | I risultati dei passi vengono copiati nei log. |
| `platform/telemetry/config.ts` | Gli errori possono essere inoltrati al control plane. |
| `permissions.ts:171-192` | Marketing può già modificare e pubblicare automazioni. |

Un codice eseguito senza isolamento potrebbe compromettere l'installazione, esporre dati di altri tenant, consumare risorse, utilizzare credenziali oppure provocare chiamate indesiderate.

### Architettura proposta

Utilizzerei **Cloudflare Dynamic Workers con QuickJS in WebAssembly**.

```text
ACCOUNT CLOUDFLARE DEL CLIENTE
│
├── AmableData Core
│   ├── Database
│   ├── Contatti
│   ├── Credenziali
│   └── Motore automazioni
│            │
│            │ Solo input autorizzati
│            ▼
├── Dynamic Worker
│   │
│   └── Ambiente QuickJS dedicato all'esecuzione
│       ├── Codice utente
│       ├── Librerie autorizzate
│       ├── Funzioni di utilità
│       └── Risultato JSON
│            │
│            │ Richiesta autorizzata
│            ▼
├── Gateway HTTP controllato
│   ├── Verifica destinazione
│   ├── Aggiunge credenziali
│   ├── Controlla duplicati
│   └── Applica limiti
│
└── R2 privato
    └── Librerie preparate e versionate
```

Cloudflare ha sviluppato Dynamic Workers proprio per eseguire codice generato dinamicamente in ambienti isolati.

L'aggiunta di QuickJS permette di riutilizzare il Worker esterno creando una macchina JavaScript pulita per ogni esecuzione.

Questo evita che una variabile globale lasciata da uno script possa contenere i dati del contatto precedente.

### Regole inderogabili

- Nessun `eval` o `new Function` del codice utente nel Worker principale.
- Nessun accesso diretto ai binding Cloudflare.
- Nessun accesso diretto a D1, Durable Objects, R2, KV o Queues.
- Nessun accesso alle variabili d'ambiente.
- Rete del Dynamic Worker bloccata con `globalOutbound: null`.
- Nuova istanza WebAssembly e nuovo runtime QuickJS per ogni esecuzione.
- Comunicazione attraverso dati serializzati e un gateway HTTP limitato alla singola esecuzione.
- Nessuna persistenza implicita delle variabili JavaScript.
- Nessun codice utente eseguito nel browser del CRM.

### Limiti iniziali proposti

| Risorsa | Limite iniziale |
|---|---:|
| Codice JavaScript | 64 KB |
| Input complessivo | 128 KB |
| Output per passo | 64 KB |
| Risultati conservati per ramo | 256 KB |
| Memoria dell'interprete QuickJS | 16 MB |
| CPU Dynamic Worker | 250 ms |
| Durata complessiva | 15 secondi |
| Chiamate HTTP per esecuzione | 5 |
| Risposta per chiamata | 256 KB |
| Console di prova | 16 KB |
| Esecuzioni JavaScript simultanee per tenant | 2 iniziali |

Sono valori iniziali di progetto da verificare con prove di carico.

Per fermare cicli infiniti utilizzeremo limiti CPU della piattaforma, contatori di istruzioni e operazioni asincrone dell'interprete. Un semplice controllo con `Date.now()` sarebbe insufficiente su Cloudflare, perché durante il calcolo intensivo il tempo esposto al Worker può rimanere fermo.

**Prima di sviluppare tutta la funzionalità sarà obbligatorio un prototipo tecnico** che dimostri l'isolamento, la compatibilità WebAssembly, il funzionamento delle chiamate asincrone e i consumi reali.

Se il prototipo non supera le verifiche, la funzionalità rimane disattivata. Nessun ripiego sull'esecuzione diretta nel Core.

Fonti tecniche: [Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/), [Isolamento della rete](https://developers.cloudflare.com/dynamic-workers/usage/egress-control/), [Limiti personalizzati](https://developers.cloudflare.com/dynamic-workers/usage/limits/), [QuickJS WebAssembly](https://github.com/justjake/quickjs-emscripten), [Timer su Workers](https://developers.cloudflare.com/workers/runtime-apis/performance/).

---

## 6. Librerie esterne npm

Questa parte secondo me può diventare uno dei punti di forza del prodotto.

### Catalogo iniziale

| Libreria o funzionalità | Utilizzo |
|---|---|
| Date e fusi orari nativi | Ora locale, giorni, orari e conversioni |
| `decimal.js` | Calcoli decimali precisi |
| `libphonenumber-js` | Validazione e normalizzazione dei telefoni |
| `date-fns` | Calcoli sulle date |
| `lodash` | Elaborazione di oggetti e array |
| `papaparse` | Lettura e generazione CSV |
| `validator` | Validazione di email, URL e stringhe |
| `luxon` | Gestione avanzata di date, previa verifica di compatibilità |

Ogni libreria entrerà nel catalogo disponibile soltanto dopo aver superato i test nell'interprete scelto.

### Installazione di nuove librerie

In **Impostazioni → Automazioni → Librerie JavaScript**, l'admin potrà:

1. Inserire il nome di un pacchetto npm.
2. Consultare descrizione, licenza e versioni.
3. Selezionare una versione precisa.
4. Verificare compatibilità, dipendenze e dimensione.
5. Autorizzare l'installazione.
6. Renderla disponibile negli editor JavaScript.

### Preparazione dei pacchetti

Il progetto utilizza già Cloudflare Containers per la transcodifica dei video. Prevediamo un container dedicato alla preparazione dei pacchetti npm, separato da quello video.

Il container viene utilizzato durante l'installazione o l'aggiornamento delle librerie.

- Accesso di rete consentito esclusivamente al registro npm autorizzato.
- Nessuna credenziale CRM disponibile.
- Script di installazione npm disabilitati.
- Esclusione di dipendenze Git, URL arbitrari e filesystem locale.
- Verifica dell'integrità delle dipendenze e dei relativi lockfile.
- Controllo vulnerabilità e licenze.
- Compilazione in un bundle JavaScript compatibile.
- Test del bundle nella stessa sandbox utilizzata dalle automazioni.
- Salvataggio immutabile in R2 privato, separato per tenant.

Il codice delle librerie continuerà a essere trattato come codice non fidato.

Non verranno supportati nella prima versione pacchetti che richiedono processi di sistema, moduli nativi, browser DOM, filesystem o funzionalità Node.js non disponibili.

### Versionamento

Un'automazione pubblicata rimane collegata alla versione precisa delle sue librerie.

Se l'admin aggiorna una libreria, le automazioni già pubblicate continuano a utilizzare la versione precedente finché non vengono aggiornate e ripubblicate.

L'admin potrà revocare immediatamente una versione pericolosa. In questo caso verranno sospesi soltanto i passi che ne dipendono.

Fonti: [Isolamento rete dei Containers](https://developers.cloudflare.com/containers/configuration/outbound-traffic/), [Configurazione npm](https://docs.npmjs.com/cli/v11/commands/npm-ci/), [Integrità dei pacchetti npm](https://docs.npmjs.com/verifying-registry-signatures/).

---

## 7. Chiamate HTTP e credenziali

Come concordato, lo script potrà effettuare sia letture sia scritture.

### Destinazioni autorizzate

Nuova sezione **Impostazioni → Automazioni → Destinazioni HTTP**.

Esempio di configurazione:

| Nome | Destinazione | Metodi | Credenziale |
|---|---|---|---|
| Verifica email | `api.example.com/verifica` | POST | API Key |
| Gestionale | `gestionale.example.com/clienti` | GET, POST | Bearer |
| Disponibilità | `booking.example.com/slots` | GET | Nessuna |

Per ogni destinazione l'admin potrà configurare:

- Dominio HTTPS e percorso autorizzato.
- Parametri variabili ammessi.
- Metodi permessi.
- Credenziali.
- Timeout.
- Limiti di richieste.
- Modalità di gestione dell'idempotenza.
- Stato attivo o disattivato.

Le chiavi saranno cifrate usando la gestione dei segreti esistente e non verranno restituite all'editor.

Il gateway controllerà metodo, URL, percorso, parametri e dimensione delle richieste. Bloccherà indirizzi privati, servizi interni, reindirizzamenti e intestazioni non consentite.

Lo script potrà comunque inviare i dati che riceve alle destinazioni autorizzate. Per questo l'approvazione di una destinazione deve essere considerata anche un'autorizzazione al trasferimento dei dati.

### Applicazione a tutte le automazioni

Attualmente `apps/core/src/automation/steps.ts:478-538` permette di configurare liberamente una Richiesta HTTP, utilizzando il sistema di protezione SSRF già presente.

Estenderemo il nuovo controllo anche ai passi HTTP esistenti.

La transizione sarà guidata.

1. Censimento automatico delle destinazioni utilizzate nelle bozze, nelle versioni pubblicate e nelle versioni sospese.
2. Visualizzazione delle automazioni interessate.
3. Conservazione temporanea dei soli passi pubblicati invariati.
4. Blocco immediato delle nuove destinazioni non autorizzate.
5. Approvazione o sostituzione delle destinazioni da parte dell'admin.
6. Migrazione delle credenziali presenti negli header configurati.
7. Attivazione delle regole definitive.
8. Abilitazione del nuovo passo JavaScript.

Le nuove installazioni partiranno direttamente con le regole definitive.

### Prevenzione dei doppi invii

Ogni chiamata esterna avrà un identificativo stabile legato all'esecuzione, al passo e alla singola operazione.

Il motore registrerà la richiesta prima dell'invio e conserverà l'esito necessario per un eventuale recupero.

| Situazione | Comportamento |
|---|---|
| Richiesta già completata | Riutilizza la risposta registrata |
| Risposta temporaneamente indisponibile | Riprova quando è sicuro farlo |
| Timeout durante una scrittura con idempotenza supportata | Riprova con la stessa chiave, entro le garanzie del servizio |
| Timeout durante una scrittura senza idempotenza | Sospende e richiede verifica |
| Codice modificato durante un'esecuzione | Mantiene la versione pubblicata originaria |
| Ripristino da backup | Blocca gli invii fino alla riconciliazione |

Un servizio esterno che non supporta l'idempotenza non permette di garantire matematicamente un singolo invio dopo una perdita di connessione. In questi casi privilegiamo la sospensione rispetto al rischio di duplicazione.

---

## 8. Output riutilizzabili in tutta l'automazione

Questa è la parte più importante del progetto, perché trasforma il motore attuale in un sistema molto più flessibile.

### Il limite attuale

Ho verificato che oggi:

- Le Decisioni interrogano esclusivamente i campi del contatto.
- La Richiesta HTTP conserva soltanto lo stato HTTP.
- Lo stato del singolo passo viene azzerato durante l'avanzamento.
- Ogni ramo dell'automazione riceve una nuova posizione di esecuzione.
- I registri utilizzati per evitare duplicazioni vengono eliminati dopo sette giorni.

Serve quindi introdurre un sistema dedicato ai risultati dell'automazione.

### Risultati tipizzati

Quando l'utente prova il codice, il CRM rileverà la struttura del risultato.

```json
{
  "priorita": "Alta",
  "punteggio": 85,
  "valido": true,
  "cliente": {
    "nome": "Mario",
    "paese": "IT"
  },
  "prodotti": ["A", "B"]
}
```

L'editor presenterà automaticamente questi campi.

```text
Calcola priorità
 ├── priorita                  Testo
 ├── punteggio                 Numero
 ├── valido                    Booleano
 ├── cliente
 │   ├── nome                  Testo
 │   └── paese                 Testo
 └── prodotti                  Lista
```

L'utente potrà confermare o modificare la struttura degli output prima della pubblicazione, indicando anche i campi facoltativi.

I riferimenti interni utilizzeranno l'ID stabile del passo. Rinominare «Calcola priorità» non romperà le automazioni.

### Utilizzo nelle azioni

| Passo | Utilizzo |
|---|---|
| Esegui JavaScript | Input di un altro script |
| Decisione | Condizioni sui risultati |
| Imposta valore campo | Aggiornamento di un campo CRM |
| Invia email | Oggetto, preheader e contenuto |
| Richiesta HTTP | Valori del corpo JSON |
| Azione di un'app | Parametri compatibili con lo schema dell'app |
| Aggiungi nota | Testo della nota |
| Crea task | Titolo e descrizione disponibili |
| Crea opportunità | Campi testuali compatibili |

I parametri economici, gli identificativi delle risorse, le autorizzazioni e le credenziali continueranno ad avere le proprie regole specifiche. Nessuna sostituzione indiscriminata dei valori.

### Decisioni

Il costruttore delle condizioni esistente verrà esteso con le sorgenti dei risultati.

```text
┌───────────────────────────────────────────────────┐
│ Decisione                                         │
│                                                   │
│  Calcola priorità → punteggio    ≥       70       │
│                         E                         │
│  Verifica email → valida         È vero           │
│                         E                         │
│  Contatto → Paese                È       Italia   │
│                                                   │
│  + Aggiungi condizione                            │
└───────────────────────────────────────────────────┘
```

Supporto per gruppi AND/OR, confronto numerico, testo, booleani, date, presenza dei campi e contenuto delle liste.

Verranno mantenute la priorità dei rami e l'uscita predefinita già esistenti.

### Persistenza e isolamento

I risultati saranno conservati nel Durable Object Engine con migrazioni additive.

Ogni ramo erediterà una copia dei risultati disponibili nel proprio percorso.

- I risultati sopravvivono alle attese e ai riavvii.
- Due rami paralleli non si sovrascrivono.
- Due esecuzioni dello stesso contatto rimangono indipendenti.
- Un nuovo ingresso manuale non recupera risultati precedenti.
- Un nuovo Goal che interrompe il percorso precedente avvia un contesto pulito.
- Un campo potenzialmente assente richiede una verifica di presenza o un valore alternativo.
- I riferimenti impossibili bloccano la pubblicazione.
- Gli output vengono eliminati al termine del loro utilizzo e durante le procedure di cancellazione dei dati.

I valori saranno cifrati e separati dai log di esecuzione. Per le email in coda verranno conservati soltanto i valori effettivamente necessari al rendering.

---

## 9. Permessi e controllo amministrativo

Come concordato, Marketing lavorerà in autonomia utilizzando le risorse autorizzate dagli amministratori.

| Operazione | Owner | Admin | Marketing |
|---|:---:|:---:|:---:|
| Scrivere JavaScript | ✅ | ✅ | ✅ |
| Provare JavaScript | ✅ | ✅ | ✅ |
| Pubblicare l'automazione | ✅ | ✅ | ✅ |
| Utilizzare librerie approvate | ✅ | ✅ | ✅ |
| Installare librerie npm | ✅ | ✅ | ❌ |
| Configurare destinazioni HTTP | ✅ | ✅ | ❌ |
| Gestire credenziali | ✅ | ✅ | ❌ |
| Configurare limiti | ✅ | ✅ | ❌ |
| Revocare una libreria | ✅ | ✅ | ❌ |
| Disattivare JavaScript | ✅ | ✅ | ❌ |

Le verifiche saranno applicate anche lato server, comprese duplicazione, importazione, ripubblicazione e riattivazione delle versioni sospese.

Nella prima versione le chiavi API, le app e gli agenti MCP non riceveranno automaticamente il permesso di pubblicare o provare codice JavaScript.

### Interruttore di emergenza

L'admin potrà disattivare:

- Tutte le esecuzioni JavaScript.
- Una singola libreria.
- Una destinazione HTTP.
- Una specifica automazione.

Le esecuzioni interessate verranno sospese senza perdere la posizione raggiunta.

### Monitoraggio

Nella cronologia saranno disponibili stato, versione del codice, durata, consumo, numero delle richieste e motivo dell'eventuale errore.

Nessun output completo, credenziale, sorgente JavaScript o dato personale verrà inviato alla telemetria di AmableData.

---

## 10. Quanto costa

Il CRM richiede già Workers Paid, come indicato nel `README.md:69`.

Cloudflare applica attualmente questi prezzi ai Dynamic Workers.

| Risorsa | Inclusa mensilmente | Extra |
|---|---:|---:|
| Workers Paid | Piano base | 5 USD/mese |
| Creazioni Dynamic Workers conteggiate giornalmente | 1.000 | 0,002 USD ciascuna |
| Richieste Workers | 10 milioni | 0,30 USD/milione |
| CPU Workers | 30 milioni di ms | 0,02 USD/milione di ms |

### Perché conviene riutilizzare il Worker

Creare un nuovo Dynamic Worker a ogni esecuzione sarebbe semplice, ma avrebbe questi costi aggiuntivi, assumendo disponibile tutta la quota di creazioni inclusa.

| Esecuzioni mensili | Costo delle creazioni |
|---:|---:|
| 1.000 | 0 USD |
| 10.000 | 18 USD |
| 50.000 | 98 USD |
| 100.000 | 198 USD |
| 1.000.000 | 1.998 USD |

Con l'architettura proposta utilizzeremo `WorkerLoader.get()` con identificativo stabile per tenant e versione dell'ambiente di esecuzione.

Il codice utente e le librerie saranno forniti come dati alla macchina JavaScript interna.

Un singolo ambiente stabile utilizzato tutti i giorni genererebbe circa 30 creazioni conteggiate al mese, indipendentemente dal numero di script eseguiti.

### Stima per 50.000 esecuzioni mensili

Assumendo una media di 50 ms CPU per esecuzione:

- 2,5 milioni di millisecondi CPU.
- 50.000 invocazioni base.
- Circa 30 creazioni mensili per ambiente stabile utilizzato quotidianamente.
- Circa 0,065 USD di CPU e invocazioni base se le rispettive quote fossero già esaurite.

A questi importi si aggiungono eventuali consumi del motore, delle comunicazioni RPC, dei Durable Objects, di R2 e della preparazione dei pacchetti.

Il container npm viene avviato durante l'installazione delle librerie. Cloudflare include già nel piano Paid 25 GiB-ora di memoria, 375 minuti vCPU e 200 GB-ora di disco mensili per Containers, condivisi con gli altri utilizzi dell'account.

**Il mio obiettivo è mantenere decine di migliaia di esecuzioni mensili entro le quote già disponibili nella maggior parte delle installazioni.** Dovrà essere dimostrato con benchmark reali.

Fonti: [Prezzi Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/pricing/), [Prezzi Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Prezzi Containers](https://developers.cloudflare.com/containers/platform/pricing/), [Prezzi R2](https://developers.cloudflare.com/r2/pricing/).

---

## 11. Organizzazione della cartella PLAN_AUTOMAZIONI

La documentazione seguirà la struttura già utilizzata per Venditori e Task.

```text
PLAN_AUTOMAZIONI/
├── README.md
├── 01-analisi-zapier.md
├── 02-esperienza-utente.md
├── 03-esempi-javascript.md
├── 04-architettura.md
├── 05-sicurezza.md
├── 06-librerie-npm.md
├── 07-destinazioni-http.md
├── 08-input-output-condizioni.md
├── 09-permessi.md
├── 10-costi-cloudflare.md
├── 11-migrazione.md
├── 12-api-e-dati.md
├── 13-test-e-accettazione.md
├── 14-rilascio.md
├── mockup/
│   └── index.html
├── anteprime/
└── tasks/
    ├── plan.md
    └── todo.md
```

Il documento principale conterrà le decisioni confermate, i collegamenti ai documenti tecnici e gli scenari da provare nel mockup.

---

## 12. Piano di sviluppo

Le sette fasi, da T01 a T44, e i relativi esiti sono raccolti nella [checklist delle milestone](tasks/todo.md). Per ripetere le verifiche di ogni fase si veda il [collaudo](13-test-e-accettazione.md).

---

## 13. Verifiche obbligatorie prima della pubblicazione

| Scenario | Risultato richiesto |
|---|---|
| Ciclo infinito | Interruzione dello script senza bloccare il CRM |
| Consumo eccessivo di memoria | Esecuzione terminata in sicurezza |
| Accesso a un dominio non autorizzato | Richiesta bloccata |
| Destinazione revocata durante un'esecuzione | Nessuna nuova chiamata consentita |
| Libreria incompatibile | Installazione rifiutata con motivo comprensibile |
| Due contatti contemporanei | Completo isolamento dei dati |
| Due rami paralleli | Risultati indipendenti |
| Attesa superiore a sette giorni | Output ancora disponibile |
| Modifica di uno script pubblicato | Esecuzioni precedenti preservate |
| Risposta HTTP persa dopo una scrittura | Nessun nuovo invio automatico non sicuro |
| Ripristino del database | Verifica degli effetti esterni prima della ripresa |
| Eliminazione di un contatto | Rimozione dei relativi dati di esecuzione |
| Disattivazione di JavaScript | Posizioni conservate e recuperabili |
| Automazioni precedenti senza JavaScript | Nessuna regressione funzionale |

Saranno inclusi test Vitest, typecheck, build, verifiche dei limiti Cloudflare, prove Playwright desktop e mobile, test di carico e revisione indipendente.

Il rollback manterrà una versione del motore capace di leggere i nuovi grafi. Ho verificato che il parser attuale può interpretare un grafo sconosciuto come vuoto, quindi un semplice ritorno a una vecchia release sarebbe rischioso.

---

## 14. Decisioni confermate

| Decisione | Scelta |
|---|---|
| Volume previsto | Decine di migliaia di esecuzioni mensili |
| Linguaggio | JavaScript |
| Infrastruttura | Cloudflare del cliente |
| Chiamate esterne | `fetch` verso destinazioni autorizzate |
| Operazioni esterne | Letture e scritture |
| Librerie | Catalogo e pacchetti npm scelti dall'admin |
| Marketing | Scrittura e pubblicazione autonoma |
| Liste | Dati senza moltiplicazione automatica delle azioni |
| Destinazioni autorizzate | Tutte le Richieste HTTP delle automazioni |
| Automazioni precedenti | Transizione guidata |
| Output | Riutilizzabili nei passi successivi e nelle Decisioni |
| Ambiente di esecuzione | Dynamic Workers con una VM QuickJS separata per ogni prova ed esecuzione |

### Valutazione finale

Il passo **Esegui JavaScript** riceve campi selezionati, restituisce JSON e rende i risultati disponibili alle azioni e alle Decisioni successive. L’admin autorizza gli endpoint e le versioni npm che Marketing può usare.

Sul CRM locale una pubblicazione reale ha scritto il punteggio 42 su un contatto di prova attraverso una Decisione basata sull’output. Su Cloudflare lo stesso runtime ha completato la prova asincrona con un gateway simulato e ha calcolato l’ora di Roma al cambio dell’ora. Una ricostruzione Docker ha prodotto gli stessi byte dopo la pubblicazione simulata di una dipendenza transitiva più recente.

[Milestone T01–T44](tasks/todo.md) · [Guida d’uso](../docs/automation-javascript.md) · [Verifiche e rilascio](14-rilascio.md)
