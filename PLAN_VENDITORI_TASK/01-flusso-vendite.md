# Dal lead alla vendita

Specifica funzionale, aggiornata il 20/12/2026. Le decisioni approvate sono nell’[indice](README.md); orari, nomi delle fasi e intervalli sono parametri iniziali configurabili.

## Una giornata di lavoro

| Ora locale       | Cosa accade                                                                                    | Cosa vede il venditore                                                                       | Cosa si misura                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Lun 14/12, 14:58 | Elena Riva chiede il programma dal form. Il CRM trova o crea il contatto.                      | Ancora niente finché manca l’assegnazione.                                                   | Origine, ingresso e istante di ricezione                                                        |
| 15:00            | La regola del form apre l’opportunità in Nuovo. Il gruppo Consulenza assegna il turno a Marco. | In Oggi compare «Prima chiamata», scadenza 16:00.                                            | 2 minuti di attesa per l’assegnazione                                                           |
| 15:42            | Elena scrive su WhatsApp.                                                                      | La domanda appare accanto al task. Marco vede il contesto prima di telefonare.               | Ingresso del messaggio, distinto dal lavoro del venditore                                       |
| 16:00            | Marco usa il suo telefono e conferma poi l’orario del tentativo.                               | Può annotare l’esito e allegare la registrazione.                                            | 60 minuti dall’assegnazione, 62 dall’ingresso                                                   |
| 16:00:20         | Elena risponde, chiede il preventivo. Fine alle 16:08:40.                                      | Marco sceglie «Interessata» e programma l’invio per le 16:20.                                | Marco dichiara 8 minuti e 20 secondi di conversazione dal registro del telefono. Attesa esclusa |
| 16:18            | Marco invia la proposta e pianifica un richiamo.                                               | Bozza, anteprima, stato invio, poi «Richiamare martedì alle 10:00».                          | Un invio, nessuna telefonata aggiuntiva                                                         |
| 17:05            | Elena risponde all’email.                                                                      | Conversazione da leggere. Il richiamo resta visibile finché Marco lo conferma o lo modifica. | Ora della risposta di Elena, da cui misurare la replica di Marco                                |
| Mar 15/12, 10:15 | Elena accetta. Marco segna Vinta e collega l’ordine.                                           | Opportunità chiusa, incasso ancora da verificare.                                            | 19 h 17 min dall’ingresso alla vittoria                                                         |
| 11:00            | Acconto confermato di 200 € su 1.200 €.                                                        | Cliente · Residuo 1.000 €.                                                                   | 20 h 02 min dall’ingresso al primo pagamento                                                    |

Se Elena non risponde al primo tentativo, il task si conclude con «Nessuna risposta». Il sistema propone una seconda chiamata, conserva il primo esito e continua a misurare il tempo al primo contatto riuscito.

## Oggetti e responsabilità

- **Contatto**. La persona già nel CRM, con recapiti, consensi, preferenze, un solo venditore assegnato e cronologia. «Lead» indica un interesse commerciale ricevuto. Un cliente può tornare per un altro prodotto.
- **Opportunità**. Una specifica trattativa. Ha pipeline, fase, valore atteso in una valuta, venditore ereditato dal contatto, origine, data di ingresso e prossima azione. Si sposta e si chiude singolarmente. La riassegnazione avviene solo tramite il contatto.
- **Task**. Un lavoro concreto con esecutore, scadenza ed esito. Può essere delegato senza trasferire l’opportunità. Il delegato vede solo il contesto necessario. Una delega a un altro venditore è circoscritta all’appuntamento e ai suoi preparativi.
- **Appuntamento**. Occupa tempo nel calendario dell’host. Il task di preparazione o di richiamo è separato. L’appuntamento compare una volta in agenda.
- **Interazione**. Un fatto avvenuto, per esempio una telefonata o un messaggio. Può concludere un task. Una chiamata è un tentativo dichiarato dal venditore con un solo esito corrente.
- **Ordine e pagamento**. L’ordine riguarda la parte economica. L’incasso viene dai movimenti del modulo esistente. Nessun movimento di denaro premendo Vinta.

**Decisione del 19/12/2026. Un solo venditore per contatto.** Se Elena chiede due prodotti, Marco segue entrambe le opportunità anche se sono su pipeline diverse. Ogni ritorno, anche dopo una vendita, conserva Marco. Il gruppo di destinazione non può prendere il contatto già assegnato. Se Marco è in pausa resta titolare. Se è disabilitato o non può accedere alla nuova pipeline, il responsabile risolve il conflitto prima di procedere. Mai un secondo venditore automatico.

**Delega confermata.** Giulia può ospitare la consulenza di Elena. Vede i dati essenziali di quell’incontro, registra esito e nota, Marco li riceve nella cronologia e nella sua coda. La prestazione è di Giulia, la relazione commerciale resta di Marco.

**Cliente dal primo pagamento confermato**, anche un acconto. Salvare separatamente Vinta, data del primo incasso, saldo e rimborsi. Una seconda opportunità pagata vale un’altra vendita, senza un secondo nuovo cliente.

## Configurazione del responsabile

1. Crea un gruppo, per esempio Consulenza. Aggiunge membri attivi del workspace, ne imposta l’ordine e indica chi può prendere nuovi lead, chi può coordinare e chi è in pausa. Un coordinatore partecipa al giro solo se abilitato come venditore.
2. Sceglie una pipeline esistente o ne crea una. Esempio «Nuovo → In contatto → Proposta → Vinta / Persa». Ogni fase ha il tipo esistente aperta, vinta o persa. Collegare le regole agli ID stabili, anche dopo una rinomina.
3. Per ogni ingresso indica sorgente e condizioni, pipeline, fase iniziale, interesse/prodotto, gruppo o venditore, riconoscimento dell’interesse sui rientri, primo task, termine e calendario operativo. Anteprima con una persona fittizia, gruppo disponibile, turno stimato, scadenza e motivo. Pubblicazione versionata e tracciata.
4. L’amministratore definisce per pipeline gli esiti disponibili, l’eventuale passaggio di fase e il seguito suggerito a livello workspace. Il venditore può modificare la proposta e la scadenza per il singolo caso. La regola generale resta invariata. L’amministratore imposta quando notificare un ritardo e a chi.
5. Abilita le app e le identità di invio ammesse. Verifica permessi effettivi con «Vista venditore» prima di attivare il gruppo.

## Come entra un lead

| Ingresso                | Comportamento proposto                                                                                | Protezione                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Form, tag o automazione | Dopo il salvataggio del contatto, azione unica «Avvia vendita» con riferimento stabile alla sorgente. | Ripetere la consegna restituisce la stessa operazione. Evitare in parallelo i vecchi step separati per la stessa regola. |
| Contatto selezionato    | «Aggiungi alla pipeline», fase, interesse, venditore o gruppo, primo task.                            | Mostrare le opportunità aperte prima della conferma.                                                                     |
| Selezione o filtro      | Anteprima per venditore, già assegnati esclusi di default, conflitti, numero da distribuire e motivo. | Fotografia degli ID e versioni, conferma esplicita, avanzamento a lotti, esito per riga e ripresa.                       |
| Prenotazione interna    | Collegare il contatto, l’appuntamento e l’host già scelto.                                            | Identità della prenotazione e revisione. Nessun secondo sorteggio.                                                       |
| Import o integrazione   | Riutilizzare l’ingresso con sorgente, ID esterno stabile e regola autorizzata.                        | Nessun avvio retroattivo per tutta la rubrica. Righe senza identità sufficiente in verifica.                             |

**Tre controlli prima di aprire.** Prima si deduplica l’evento di origine, anche se cambia il percorso con cui arriva. Poi si applicano le regole CRM di riconoscimento del contatto. Infine si cerca una trattativa aperta per contatto, pipeline e interesse configurato. Una corrispondenza univoca riutilizza la trattativa e conserva assegnazione e prima scadenza. Più corrispondenze, dati discordanti o interesse ambiguo vanno in «Da verificare». Niente fusioni per semplice somiglianza del nome. Un interesse diverso può aprire una trattativa nuova. Una richiesta nuova dopo una chiusura genera un ciclo collegato al precedente con lo stesso venditore, salvo riapertura esplicita motivata.

Se più regole intercettano lo stesso ingresso, applicare la prima per priorità esplicita nel medesimo ambito. Vietare parità ambigue in pubblicazione. Conservare regola, versione e motivo. Sorgente senza regola vendite resta nel normale CRM. Regola attiva ma destinazione invalida va in «Da assegnare» con avviso.

## Chi lo prende

| Caso, in ordine                                         | Decisione                                                                                                                 | Consuma il turno commerciale?  |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Trasferimento esplicito confermato dell’intero contatto | Venditore scelto, con controllo su origine e destinazione                                                                 | No                             |
| Contatto già assegnato, anche per altra trattativa      | Conserva sempre il venditore. L’eventuale host riceve il proprio appuntamento.                                            | No                             |
| Contatto libero, scelta manuale autorizzata             | Venditore scelto se idoneo                                                                                                | No                             |
| Contatto libero da prenotazione                         | Host principale se abilitato alla vendita nel perimetro. Se assente o non idoneo, applica la regola di riserva una volta. | Solo per riserva a rotazione   |
| Regola per venditore fisso                              | Venditore idoneo. In assenza usare la riserva configurata o la coda.                                                      | No, salvo rotazione di riserva |
| Gruppo in rotazione                                     | Prossimo membro idoneo in ordine circolare                                                                                | Sì, al salvataggio             |
| Gruppo con presa in carico                              | Visibile nel gruppo con dati minimi. Il primo a confermare lo prende.                                                     | No                             |
| Nessun idoneo o dati mancanti                           | Coda del responsabile con motivo, età e avviso. Riprovare al rientro o su intervento.                                     | No                             |

**Round robin.** Un cursore per gruppo nel workspace, condiviso fra le fonti che scelgono quel gruppo. Ordine stabile, memorizzare l’ultima posizione servita e un criterio di ripartenza se viene rimossa. Salta sospesi, utenti disabilitati, senza permesso o fuori dai turni configurati. Rientro dal turno successivo senza recuperi. Con A, B, C e B in pausa, quattro ingressi diventano A, C, A, C. Una consegna duplicata, un’anteprima o un errore non avanzano il cursore. Se B rientra dopo C, seguono A e B. Modificare il gruppo non cambia i lead esistenti.

**Presa in carico.** Prima della presa mostrare solo origine, prodotto, età e scadenza. Due venditori premono insieme, uno riceve il lavoro, l’altro aggiorna la lista e legge «Già assegnato». Un gruppo vuoto non lascia sparire il lead. L’attesa decorre dall’ingresso anche quando il tempo personale del venditore non è ancora iniziato.

La vista anonima dei venditori include solo gruppi attivi in modalità «Presa in carico». Le richieste dei gruppi manuali si assegnano dalla scheda del contatto nella vista workspace; se un gruppo cambia modalità, i lead in attesa seguono la modalità corrente e non possono essere presi dalla coda venditori.

**Trasferimento.** Operare sul contatto. Mostrare tutte le opportunità aperte, le pipeline coinvolte e i task ancora aperti. Se il responsabile o il destinatario non ha il perimetro necessario, bloccare e demandare a chi è autorizzato sull’intero contatto. Salvare tutto insieme. Quelli che seguono il titolare passano con le loro scadenze. Quelli delegati e gli appuntamenti mantengono gli esecutori salvo scelta esplicita con controllo disponibilità. Il precedente venditore perde l’accesso derivato, senza perdere il credito storico. Riesaminare bozze e invii non ancora partiti, avvisare il nuovo titolare. Se un membro viene disattivato, rimuoverlo subito dalla rotazione e mettere le sue trattative in revisione. Evitare redistribuzioni invisibili.

## Prenotazioni e calendario

| Evento                       | Effetto operativo                                                                                                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nuova prenotazione abilitata | Usare l’appuntamento già creato da Booking. Se il contatto è già seguito, l’host differente riferisce l’esito al venditore, anche in caso di assenza. Collegare l’opportunità. Esempio, task «Preparare consulenza» 15 minuti prima all’host. Se manca tempo, scadenza immediata. |
| Form seguito da prenotazione | Se è lo stesso interesse, collegare all’opportunità aperta. Sostituire il primo contatto automatico ancora intatto con la preparazione se la regola lo prevede. Conservare i richiami concordati, segnalare eventuali conflitti.                                                  |
| Prenotazione seguita da form | Stessa opportunità, aggiornare provenienze e risposte. Nessun nuovo turno o task di primo contatto.                                                                                                                                                                               |
| Cambio di orario o host      | Ricalcolare solo i task automatici aperti relativi alla prenotazione. Aggiornare delega e promemoria. Nessuna riscrittura del passato o cambio tacito di titolare.                                                                                                                |
| Evento collettivo            | Un responsabile principale, altri partecipanti nel calendario. Un solo task di preparazione, salvo delega deliberata.                                                                                                                                                             |
| Cancellazione                | Annullare la preparazione futura e relativi avvisi. Proporre «Riprenotare» al titolare se la vendita è aperta. Una seconda cancellazione non crea copie. Il titolare riceve l’avviso anche quando non è l’host.                                                                   |
| Incontro concluso            | L’host registra «Svolto», «Assente» o «Da riprogrammare». L’ora trascorsa da sola non certifica la presenza. Se nessuno registra l’esito compare «Esito mancante».                                                                                                                |

## Lavoro quotidiano

### Popup «I miei task»

All’apertura del CRM chi ha almeno un task da fare vede il [riepilogo personale](anteprime/popup.png). Chi non ne ha entra subito nella pagina richiesta. Anche responsabile e admin vedono qui soltanto i task assegnati a loro. La vista del gruppo rimane separata.

- **Quando compare**. Una volta per ogni apertura. Per la proposta considero nuove aperture un nuovo accesso, una nuova scheda del browser e la ricarica completa. Dopo la chiusura, cambiare pagina, tornare indietro, riattivare la scheda o ricevere un nuovo task aggiorna al massimo il contatore. Nessuna riapertura automatica fino al prossimo ingresso.
- **Quali task**. Tutti quelli aperti dell’utente nel workspace, inclusi quelli senza contatto, futuri e senza scadenza. Prima gli scaduti, poi quelli di oggi, i futuri e infine quelli senza scadenza. A parità di data e ora, prima la priorità più alta e poi l’identificativo. Il riepilogo è indipendente dai filtri della pagina. Un appuntamento compare se ha un task assegnato alla persona. La prenotazione da sola resta in Agenda.
- **Cosa si può fare**. Ogni riga apre il task esatto con il suo contesto. Due task di Irene danno due righe. «Apri il primo task» seleziona il primo nell’ordine indicato. L’apertura, la X, Esc e «Vai al CRM» lasciano invariati stato e scadenza. Il pulsante «Riepilogo task» in alto consente di riaprire volontariamente la lista aggiornata.
- **Visibilità**. Se Giulia ha il task «Riferisci a Marco», lo vede solo Giulia anche se il titolare del contatto è Marco. Una richiesta in coda, un task di un collega, un task completato, annullato o archiviato non contribuiscono al totale. Sul [telefono](anteprime/popup-mobile.png) la lista scorre mantenendo i comandi accessibili.

### Pagine del venditore

**Oggi** aggrega scaduti, azioni odierne e appuntamenti in ordine di scadenza, poi priorità e ID. Indicatori separati per arretrati, prossimi appuntamenti, risposte da leggere e trattative senza seguito. «Prossimi» mostra il futuro. «Senza scadenza» raccoglie i task privi di data. I filtri per persona, fase, origine e tipo restano al ritorno dalla scheda. Un clic apre il contatto mantenendo il posto in lista.

**Contatti assegnati** mostra una riga per persona con le sole opportunità visibili, ultima interazione e prossimo impegno. Un contatto con due offerte non vale due persone. Se più opportunità sono aperte, scegliere il contesto prima di registrare una chiamata o iniziare un messaggio.

**Pipeline** conserva elenco e colonne. Ogni scheda mostra persona, valore, titolare, tempo in fase e prossimo passo. Spostamento anche da menu e tastiera. Il cambio di fase non riassegna il contatto. La stessa convalida su trascinamento, scheda, API e automazioni. Una fase terminale richiede il flusso di chiusura. Una rinomina o una modifica del tipo di fase con opportunità attive richiede anteprima e riconciliazione, senza generare vendite fittizie.

### Esiti e seguito

| Esito                       | Task attuale                                                         | Seguito proposto                                                                                                           | Effetto sulla trattativa                         |
| --------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Nessuna risposta / occupato | Concluso come tentativo                                              | Secondo tentativo nella prossima fascia ammessa, poi il giorno lavorativo seguente. Dopo il limite configurato, revisione. | Resta aperta                                     |
| Richiamare                  | Concluso con nota                                                    | Data e ora concordate obbligatorie, avviso se sovrapposto                                                                  | Mantiene la fase se non cambia la qualificazione |
| Interessata/o               | Concluso con conversazione                                           | Preparare proposta o appuntamento                                                                                          | Avanza a In contatto se applicabile              |
| Proposta inviata            | Concluso dopo riscontro dell’invio o dichiarazione esterna esplicita | Verifica alla data scelta                                                                                                  | Avanza a Proposta                                |
| Numero errato               | Concluso senza contatto                                              | Verifica recapito, sospensione dei tentativi sul numero errato                                                             | Nessuna perdita automatica                       |
| Non ricontattare            | Concluso, registra richiesta e ambito                                | Bloccare azioni incompatibili e avvisare chi gestisce i consensi                                                           | L’esito commerciale resta separato               |
| Non interessato             | Concluso con motivo                                                  | Chiedere conferma di Persa                                                                                                 | Chiusura solo alla conferma                      |
| Accetta                     | Concluso con nota                                                    | Conferma Vinta, importo, valuta, eventuale ordine                                                                          | Vittoria commerciale, stato pagamento separato   |

Ogni opportunità aperta gestita ha un prossimo task, un appuntamento futuro, un’attesa con data di riesame o un’eccezione visibile. Esempio «Aspetto il contratto fino a venerdì». Nessun rinvio senza data. Distinguere ripianificazione prima del tentativo da nuovo task dopo il tentativo. Conservare prima scadenza, modifiche, motivi e autore. Completare un task generico non incrementa il numero di chiamate.

Scadenze su fuso del gruppo e calendario lavorativo, con festività, orari del contatto se noti e trattamento esplicito di ora legale e orari ambigui. Esempio lun–ven 09:00–18:00, obiettivo 60 minuti lavorativi. Un’assegnazione di venerdì alle 17:45 scade lunedì alle 09:45 senza festività. Mostrare anche il tempo reale. Avvisi interni alla presa, prima della scadenza e al superamento della soglia. Un solo avviso per versione e soglia, annullato se superato dagli eventi. Al responsabile la coda in ritardo, senza riassegnazione automatica di default.

### Chiusura e riapertura

Alla chiusura mostrare gli impegni residui. Arrestare la sequenza commerciale collegata, annullare i task automatici rimasti senza contarli come completati, gestire esplicitamente quelli manuali e gli appuntamenti già comunicati. Nessuna cancellazione esterna silenziosa. Una riapertura motivata riparte con un prossimo passo e un nuovo intervallo di fase, mantenendo le date precedenti. Una correzione errata rettifica il report con traccia dell’autore. Un acquisto successivo diverso ha una propria opportunità.
