# Piano di implementazione

**Stato del 20/12/2026** · Le nove fasi verticali T01–T27 sono implementate nel CRM e verificate in locale. Le decisioni approvate sono nell’[indice](../README.md); prove e punti di configurazione rimasti sono riportati nella [lista di lavoro](todo.md).

## Percorso consegnato

Un responsabile configura tre venditori. Un form di prova crea una sola opportunità e una prima telefonata nella giornata del venditore scelto. Un altro venditore non vede il lead nemmeno cercandolo per telefono. Quando apre il CRM, il venditore assegnato trova la telefonata nel popup «I miei task». Chi non ha task accede direttamente al CRM. La navigazione interna lascia chiuso il riepilogo. Il venditore apre il task, registra l’esito dal dispositivo e programma il seguito. Un secondo prodotto mantiene la stessa persona al comando. L’intero percorso è riproducibile con dati sintetici.

Il percorso è coperto da test di dominio/API e da una prova browser sulle schermate venditore. I dati sintetici verificano anche la conversione sul primo pagamento e la ricostruzione delle metriche della settimana campione.

## Ordine di lavoro

| Tappa                     | Cosa si può provare alla fine                                                                      | Dipendenza principale                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A · Perimetri, T01–03     | Venditore con menu ridotto, propri contatti e storico controllato                                  | Revisione mockup e inventario dei titolari esistenti               |
| B · Ingresso, T04–06      | Form, pipeline, primo task e rotazione fra membri reali di test                                    | Venditore unico e gruppi                                           |
| C · Giornata, T07–09      | Popup personale all’apertura, Oggi, chiamata manuale, regole per esito, ritardi e ripianificazione | Task collegato alla vendita                                        |
| D · Distribuzione, T10–12 | Coda anonima, competizione fra sessioni, trasferimenti e lotti                                     | Autorizzazioni e servizio di assegnazione                          |
| E · Calendario, T13–15    | Prenotazione, riprogrammazione, annullamento e resoconto dell’host                                 | Contatto unico e scadenze                                          |
| F · Risultati, T16–18     | Chiusura, acconto e primi report riconciliati                                                      | Eventi storici dalla prima tappa                                   |
| G · Comunicazioni, T19–21 | SMS e WhatsApp dalle app, note e registrazioni private                                             | Filtri sui dati e chiamate manuali                                 |
| H · Email, T22–24         | Editor, invio sicuro, risposte nella scheda e gestione scarti                                      | MIME sintetici e provider locale; recapito reale per installazione |
| I · Verifica, T25–27      | Report completi, archivio, restore e percorso integrato pronto per valutazione                     | Tutte le tappe precedenti                                          |

La prova tecnica delle risposte email può essere anticipata dopo A usando solo messaggi locali. Non deve bloccare la distribuzione dei lead. Anche G può proseguire dopo C. Evitare modifiche simultanee non coordinate a migrazioni tenant, matrice permessi, contratto eventi e registrazione delle operazioni.

## Verifiche trasversali per ogni tappa

- Lavoro locale con dati fittizi, orologio controllato, invii disattivati e provider console. Aggiungere prima un test che riproduca il caso richiesto. Per concorrenza e visibilità usare almeno due sessioni e due tenant, con permessi reali e accesso diretto alle API.
- Ogni funzione arriva con schema additivo dove necessario, operazione atomica, autorizzazioni, interfaccia traducibile integrata nella shell, test, esempi e documentazione. Riusare il tema per utente, dialog, stati di attesa, errori accessibili, scorciatoie da tastiera e messaggi di esito del progetto.
- Verificare TypeScript, Prettier sui file coinvolti, Vitest mirato, build e comportamento effettivo prima della revisione indipendente. A ogni punto di controllo verificare anche la regressione delle funzionalità CRM esistenti. A fine sviluppo suite completa, verifica nomi e dipendenze inutilizzate, smoke locale e test browser. Registrare separatamente i problemi preesistenti.
- Confrontare desktop e mobile con «Attività e calendario» e «Opportunità» del CRM locale. Verificare logo, barra laterale, titoli, schede, tabelle, pulsanti e dialog nelle due modalità di tema.
- Misurare in particolare navigazione mobile, browser indietro dopo apertura telefono, bozza al ritorno, oscuramento dati dopo riassegnazione, filtri prima dei conteggi, duplicati e interruzione tra salvataggio e lavoro asincrono. La demo simula questi percorsi solo dove indicato nell’[indice](../README.md).
- Nessun deploy implicito. Prima di eventuali operazioni reali servono autorizzazione, identificazione dell’installazione, snapshot coerente del tenant, piano di ripristino provato e controlli sul perimetro dei dati. Non riattivare invii pendenti o allargare accessi durante il ripristino.

## Parametri iniziali adottati

| Proposta                                                                        | Motivo e rischio                                                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Prima chiamata entro 60 minuti lavorativi, avviso al responsabile alla scadenza | Dà un riferimento misurabile. Verificare turni e fasce reali per ogni gruppo.                                                 |
| Un contatto senza venditore che prenota va all’host principale, se idoneo       | Evita due assegnazioni. L’appuntamento di un contatto già seguito resta dell’host con resoconto al venditore.                 |
| Un’unica trattativa aperta per interesse e pipeline in ingresso automatico      | Previene duplicazioni. L’operatore deve poter distinguere due richieste legittime dello stesso prodotto.                      |
| Conversione telefonica a 30 giorni con viste 7 e 14                             | Confronti omogenei. Confermare la durata tipica del ciclo di vendita.                                                         |
| Audio disattivato finché manca una policy approvata                             | Servono autorizzazioni, scadenze, destinatari e limiti di spazio propri dell’organizzazione.                                  |
| PostShiba in uscita e Cloudflare in ricezione                                   | Salvaguarda gli invii esistenti. Prima di attivare verificare suffisso, mittente, dominio, quote e gestione dei casi ambigui. |

Le impostazioni modificabili per workspace sono accessibili nell’interfaccia admin. Email in ingresso, app SMS/WhatsApp e registrazioni richiedono le configurazioni indicate in [Comunicazioni](../02-conversazioni.md); non sono state applicate a un’installazione remota.

## Verifica finale locale

- Suite completa Vitest: 465 file, 4.533 test superati.
- Typecheck workspace: 27 progetti superati.
- Build: web, core Worker ed edge Worker superati.
- Smoke browser locale Chromium: popup task, navigazione interna, elenco e scheda vendite, cambio fase, avvio/scarto chiamata con secondi mantenuti, impostazioni e analisi. Desktop 1440 px e telefono 375 px senza errori browser.
- `check:names`: 2.645 file controllati, nessun nome vietato.
- Prettier sui file modificati e nuovi supportati: superato. `check:dead` segnala 32 export e 9 tipi inutilizzati già presenti in moduli estranei a Venditori e Task.
- Al termine della verifica locale non erano stati eseguiti deploy, migrazioni remote, invii a clienti o modifiche DNS; il rilascio del codice e la distribuzione alle installazioni seguono la pipeline indicata nell’[indice](../README.md).
