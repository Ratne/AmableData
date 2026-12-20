# Venditori e Task

**Implementazione locale completata il 20/12/2026** in base alle decisioni confermate e al piano approvato. Le schermate reali, le API, le migrazioni e i test sono nel worktree CrmForMe. Il mockup resta consultabile come riferimento visivo.

**Un venditore per contatto. Ogni opportunità aperta ha un prossimo passo.**

[Apri con 8 task](mockup.html) · [Apri senza task](mockup.html#responsabile) · [Piano di sviluppo](tasks/plan.md) · [27 attività verificabili](tasks/todo.md)

Il prototipo si apre nel browser anche offline. Dati fittizi, nessuna richiesta al CRM. Ricaricando si ricomincia da capo. Le viste di venditore e responsabile sono commutabili per la dimostrazione.

[![Popup I miei task all’apertura del CRM](anteprime/popup.png)](mockup.html)

[Popup su telefono](anteprime/popup-mobile.png) · [Oggi dopo la chiusura](anteprime/oggi.png)

Il mockup riprende la grafica delle pagine «Attività e calendario» e «Opportunità» del CRM avviato in locale. Sono stati mantenuti il logo, la barra laterale da 220 px, la tipografia, le schede, i pulsanti e lo stile delle finestre. Il menu è ridotto secondo il ruolo. «Vista responsabile» e «Vista venditore» servono solo per provare i due profili.

## Prova in cinque minuti

| Percorso                                         | Cosa osservare                                                                                                                                                                                                                                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Apertura → I miei task**                       | Marco vede otto task aperti, anche quello di domani e quello senza scadenza. Seleziona «Confermare incontro» per aprire il secondo task di Irene. In Pipeline rimane in evidenza il preventivo di oggi. «Apri il primo task» porta a Davide, in ritardo. |
| **Vai al CRM → Pipeline → Agenda**               | Il popup resta chiuso. L’icona con il totale in alto riapre il riepilogo a richiesta. Ricaricando la pagina si riapre in automatico. Passa a «Vista responsabile» e ricarica. Laura non ha task personali e accede direttamente ad Assegnazioni.         |
| **Oggi → Elena Riva → Chiama**                   | Simula apertura telefono, scegli Nessuna risposta, modifica il prossimo task e salva. Il tentativo compare in cronologia e il richiamo in Prossimi. Puoi selezionare un file fittizio, ne viene mostrato solo il nome.                                   |
| **Elena → Email**                                | Scrivi e guarda l’anteprima. Simula l’invio, poi «Simula risposta email». La replica compare nella conversazione. Prova anche SMS e WhatsApp. Su Luca è mostrato il caso fuori finestra con modello.                                                     |
| **Coda del gruppo → Prendi in carico**           | La richiesta #101 rivela il nome di Marta solo alla presa. La ritrovi nei tuoi contatti e in Oggi.                                                                                                                                                       |
| **Agenda → Luca Greco → Simula esito di Giulia** | Giulia tiene l’appuntamento e riferisce l’esito a Marco. Marco mantiene il contatto.                                                                                                                                                                     |
| **Pipeline → Elena → Nuovo → Vinta**             | La chiusura commerciale è distinta dall’incasso. «Simula acconto di 200 €» mostra il momento in cui Elena diventa cliente.                                                                                                                               |
| **Vista responsabile → Assegnazioni**            | Simula due ingressi, prova «Altro prodotto», metti un venditore in pausa e osserva il prossimo turno. Passa a Manuale oppure Presa in carico. Per prendere la richiesta torna alla vista venditore.                                                      |
| **Regole task → Nessuna risposta**               | Modifica la proposta della pipeline Consulenza. Torna nella vista venditore, scegli una chiamata e prova l’esito. Il venditore può ancora cambiare il testo e l’ora.                                                                                     |
| **Analisi → Dettaglio per venditore**            | Esamina la settimana campione. Le 120 chiamate e i 60 lead hanno denominatori diversi. I 12 primi pagamenti corrispondono al 20% delle persone chiamate.                                                                                                 |

### Anteprime

[Oggi su desktop](anteprime/oggi.png) · [Oggi su telefono](anteprime/oggi-mobile.png) · [Scheda mobile](anteprime/scheda-mobile.png) · [Esito mobile](anteprime/esito-mobile.png) · [Email](anteprime/email.png) · [Pipeline](anteprime/pipeline.png) · [Assegnazioni](anteprime/assegnazioni.png) · [Analisi](anteprime/analisi.png)

## Decisioni confermate insieme il 19/12/2026

| Decisione                                            | Conseguenza                                                                                                             |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Venditore unico per contatto                         | Un interesse diverso può aprire una seconda opportunità. Tutte le aperte seguono lo stesso venditore.                   |
| Appuntamento con un altro host                       | L’host svolge l’incontro e riferisce l’esito al venditore, senza trasferire il contatto.                                |
| Cliente al primo pagamento confermato, anche acconto | Date distinte per prima chiamata, vittoria, conversione e saldo.                                                        |
| Solo telefono personale ed esito manuale             | Nessuna telefonia integrata. Orario e durata dichiarati, caricamento audio facoltativo.                                 |
| Email dal CRM e relative risposte nella scheda       | Composizione con anteprima e acquisizione automatica delle repliche, senza sincronizzare l’intera casella.              |
| Round robin, scelta manuale e coda del gruppo        | Chi prende per primo la richiesta ottiene il contatto. Dati personali visibili solo dopo la presa.                      |
| Regole per pipeline modificabili nell’esecuzione     | L’esito propone il seguito. Il venditore può adattarlo al cliente.                                                      |
| Vista dedicata nello stesso CRM                      | Venditore sui propri contatti, responsabile sul gruppo, admin sul workspace.                                            |
| Popup personale a ogni nuova apertura del CRM        | Si apre solo per chi ha task aperti, inclusi futuri e senza scadenza. Mai in automatico durante la navigazione interna. |

## Documenti

1. [Flusso di vendita](01-flusso-vendite.md) · Giornata di Elena, assegnazioni, doppioni, calendari, esiti, scadenze e casi limite.
2. [Conversazioni e registrazioni](02-conversazioni.md) · Telefono, file privati, SMS, WhatsApp, editor, email in ingresso con Cloudflare, prove e costi.
3. [Analisi](03-analisi.md) · Definizione delle metriche, formule, finestre temporali ed esempio numerico.
4. [Architettura](04-architettura.md) · Implementazione, permessi, dati, transazioni, API consegnate e confronto con Aries.
5. [Piano](tasks/plan.md) e [attività](tasks/todo.md) · Sequenza delle consegne, dipendenze e controlli.

## Stato operativo

Le nove decisioni confermate sopra sono applicate nel codice. Il workspace vendite resta disattivato finché un admin non configura gruppi e impostazioni. La pubblicazione usa il canale release del control plane; la distribuzione alle singole installazioni resta un passaggio separato. Email Routing, SMS/WhatsApp e policy audio richiedono le configurazioni per installazione.

Per attivare i canali reali su un’installazione servono le configurazioni già documentate in [Comunicazioni](02-conversazioni.md): app SMS/WhatsApp collegate, configurazione esistente di invio email, `SALES_REPLY_DOMAIN` e regola Cloudflare Email Routing verso il Worker. Le registrazioni chiamata restano disattivate finché l’admin abilita la policy e la retention del workspace. Queste sono operazioni per installazione, non passaggi di sviluppo locale.

La ricezione automatica delle risposte email è pronta nel Worker e verificata con messaggi MIME sintetici; l’effettivo recapito da Cloudflare non è verificato senza dominio e regola di routing autorizzati. Le chiamate restano manuali dal telefono del venditore, come deciso.

Il mockup illustra le interazioni principali con una pipeline e due giorni di agenda. I report usano una settimana campione fissa. Il dimostratore presenta i dati in memoria, compresi quelli fittizi inizialmente nascosti. Simula i ruoli, un secondo interesse, gli esiti e la consegna dei messaggi. Non esegue telefonate né invia comunicazioni reali; le relative logiche prodotto sono state implementate e provate separatamente nel CRM locale.

[Verifica automatica del mockup](verifica.py) con Playwright e Chromium a 1440, 1024, 900, 390 e 320 pixel. Gli stessi percorsi sono stati provati anche su WebKit e Firefox in un contenitore locale. Controlla l’apertura con e senza task, la chiusura e la navigazione, la selezione puntuale, la riapertura, i percorsi principali descritti sopra, l’assenza di richieste esterne, gli errori browser e la larghezza della pagina. Le verifiche del prodotto sono riepilogate nel [piano](tasks/plan.md).
