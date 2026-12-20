# Chiamate, registrazioni e conversazioni

## Stato implementazione locale

- La scheda vendite riusa il pannello Conversazioni del CRM. Canali SMS e WhatsApp compaiono solo quando l’app corrispondente è installata e non sospesa; permessi e ownership sono ricontrollati dal server.
- «Chiama» apre il telefono del venditore e registra l’intenzione. L’esito e la durata sono inseriti a mano; il report usa soltanto durata dichiarata.
- Le registrazioni vengono caricate in R2 privato con controllo del contenuto e streaming, fino a 25 MiB. L’upload è spento per impostazione iniziale e richiede policy workspace; la conservazione è configurabile (30 giorni iniziali).
- L’editor email usa l’identità di invio configurata nel CRM, salva bozza versionata per venditore e contatto, invia dalla coda già esistente e mostra risposte nella scheda. Le risposte aggiornano la lista ogni 15 secondi.
- L’indirizzo `Reply-To` ha forma `crm.{tenantId}.{token32}@{SALES_REPLY_DOMAIN}`. Il token esadecimale deriva da 16 byte casuali (128 bit); con un tenant ULID da 26 caratteri il local-part è di 63 caratteri. Il Worker accetta messaggi fino a 5 MiB, verifica l’autenticazione Cloudflare e l’indirizzo del mittente già presente nel contatto, salva la risposta nel TenantDb e deduplica il messaggio. Alias o mittenti non verificati vengono rifiutati.
- Nessun invio, numero, upload o DNS reale è stato usato nella verifica locale. La regola Cloudflare Email Routing e il dominio sono configurazioni per installazione.

## Il lavoro sulla scheda

La parte alta mostra contatto, recapito scelto, stato di contattabilità, opportunità attiva e prossima azione. Sotto ci sono cronologia, conversazioni e task svolti. Ogni evento riporta canale, direzione, data e ora locali, autore, esito ed eventuale opportunità. Una nota interna resta distinguibile in testo e icona, senza comando di invio. Prima di spedire mostrare sempre destinatario, mittente e canale.

| Azione          | Quando è disponibile                                                                                | Se manca qualcosa                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Chiama          | Telefono valido, accesso al contatto e contatto consentito                                          | Indicare il motivo, proporre correzione solo a chi ha il permesso                                                            |
| SMS / WhatsApp  | Canale dell’app attiva, mittente valido, permesso, destinatario e condizioni del canale soddisfatti | App assente, azione nascosta. App disconnessa, storico leggibile se permesso e invio sospeso. Più linee, selettore esplicito |
| Email           | Identità verificata e canale in uscita configurato, indirizzo idoneo e permessi                     | Conservare la bozza, indicare blocco, soppressione o destinatario cambiato                                                   |
| Allega chiamata | Chiamata esistente, policy attiva e diritto di caricamento                                          | Il task si salva anche senza file. L’eventuale errore riguarda solo l’allegato                                               |

Sul telefono tornare alla stessa scheda al rientro dal dialer. Su desktop mantenere la lista visibile. Impaginazione all’indietro a richiesta per la cronologia, posizione stabile all’arrivo di un nuovo evento. Il venditore vede i propri thread recenti anche dalla coda delle risposte da leggere. L’host in delega non accede all’intera corrispondenza.

## Telefonata dal dispositivo del venditore

Decisione confermata. Niente centralino, provider voce, ascolto dal browser o registrazione automatica.

1. «Chiama» registra solo l’intenzione e apre `tel:` sul dispositivo. Se manca un’app compatibile, mostrare il numero copiabile e «Registra esito». È possibile registrare anche una chiamata fatta direttamente dal telefono.
2. Al ritorno, «Com’è andata?» propone l’ora di apertura, modificabile. Chiedere data e ora effettive, esito, eventuale durata di conversazione in minuti e secondi, nota, registrazione facoltativa e prossimo passo. Distinguere ora dichiarata, ora di salvataggio e autore. Un’intenzione abbandonata è recuperabile e scartabile. Nessun conteggio, esito o chiusura del task al clic.
3. «Salva esito» valida i riferimenti e registra un solo tentativo. Se il task è una telefonata, lo conclude e crea o aggiorna il seguito confermato in un’unica transazione. Una chiamata libera non conclude per errore un task «Invia email». Mostrare prima l’eventuale impegno già esistente. Correzione con motivo e storico, senza contare una seconda chiamata.
4. Un esito tecnico come «Nessuna risposta» non accetta durata di conversazione. Una risposta con durata ignota mantiene valore nullo. Per la durata usare il registro del telefono come riferimento dichiarato. Il tempo passato nella pagina e la lunghezza del file possono includere tempi morti. Tenerli fuori dal calcolo.
5. Se l’ora è futura bloccare. Se precede l’assegnazione o ricade in un altro periodo di titolarità, mostrare l’incongruenza e chiedere verifica al responsabile. Tenere traccia delle registrazioni retrodatate e non conteggiare ritardi negativi. Una chiamata iniziata prima di una riassegnazione non restituisce accesso al vecchio titolare. Il responsabile può riconciliare il tentativo sospeso.

### Registrazioni private

- Caricare subito o da una voce «Chiamata» già salvata. Indicare il contatto, la trattativa e l’ora prima della conferma. Se l’utente parte dal file, chiedere di scegliere o creare la chiamata. Evitare allegati orfani. Saltare l’audio resta possibile.
- Attivazione per workspace solo dopo verifica di finalità, regole sull’informativa, trattamento di clienti e personale, accessi e durata di conservazione da parte del titolare del trattamento. Non presumere che il numero di telefono autorizzi registrazione, marketing o condivisione. Registrare attestazione o riferimento alla base ammessa secondo configurazione. In assenza di policy disabilitare il caricamento.
- Proposta per la prima prova locale, MP3, M4A audio e WAV, massimo 25 MB per file configurabile. Verificare realmente i contenuti sul server, contenitore e tracce ammesse, dimensione effettiva, file troncati e quote. Limitare frequenza e spazio. Quarantena privata, scansione ove prevista, pubblicazione interna solo dopo esito positivo. Nessun nome utente nella chiave R2.
- Stato `pending → ready` oppure `failed → retry` sullo stesso allegato. Upload in streaming, chiave opaca per tenant e chiamata, conferma idempotente, verifica digest per evitare doppioni sulla stessa chiamata. Eliminare caricamenti incompleti con pulizia periodica. Se la chiamata va in archivio durante l’upload, impedire il collegamento.
- Lettura autenticata attraverso il backend con nuovo controllo del perimetro per ogni richiesta, anche `Range`. Player, durata del file separata, caricatore, data e azione di archiviazione. Scaricamento con permesso distinto. Nessun link pubblico, URL R2, file in CSV o contenuto nei log. Audit di ascolto, download, rimozione e ripristino.
- Cestino ripristinabile per 30 giorni salvo termine di conservazione più corto o cancellazione dovuta. Scadenza assoluta applicata anche a versioni, copie temporanee e ripristini. L’eliminazione del file non elimina il fatto commerciale lecito. Cancellazione della persona e anonimizzazione da coordinare con tutto il CRM.

## SMS e WhatsApp attraverso le app

Riusare [Conversazioni](../packages/api-types/src/conversations/index.ts), [elenco canali](../apps/core/src/conversations/service.ts) e [contratto delle app](../packages/core/src/apps/manifest.ts). [Kapso](../examples/apps/kapso/README.md) è l’esempio WhatsApp nel repository. L’SMS richiede un’app compatibile installata. Non assumere un fornitore già attivo.

- Lo stesso canale e indirizzo condividono la conversazione. Collegare i messaggi all’opportunità quando il contesto è certo, lasciarli sul contatto in caso di dubbio. Un indirizzo condiviso tra più persone richiede riconciliazione autorizzata. Evitare di esporre uno storico al contatto sbagliato.
- Nuovo messaggio o risposta mediante il flusso esistente. Rispettare finestra, modello approvato, lingua e parametri dell’app. Fuori finestra niente testo libero. Se il modello non è disponibile mostrare il motivo. Per SMS mostrare segmenti e costo solo con regole tariffarie affidabili dell’app.
- Ricontrollare condizioni, consensi, numero, destinatario e permessi lato server prima dell’invio. Un blocco prevale anche dopo la scrittura della bozza. Mai ripiegare automaticamente su un altro canale.
- Mostrare in coda, inviato, consegnato, letto o fallito secondo quanto conferma il canale. Eventi duplicati o fuori ordine non ripetono il messaggio. Per esito incerto riconciliare con la chiave originale prima di consentire un altro invio. Un inbound crea un solo avviso al titolare attuale. Le letture sono per utente, da estendere se lo stato corrente è condiviso.

## Email dal CRM con risposte nella scheda

**Decisione confermata.** L’editor compone email individuali. In scheda arrivano automaticamente le risposte a quelle email. Restano fuori sincronizzazione della casella personale, messaggi nuovi indirizzati al venditore, campagne e risposte automatiche generate dal sistema.

### Editor

L’editor usa il primo indirizzo email del contatto e l’identità mittente già configurata nel CRM. Il venditore compone oggetto e corpo con `AmableEditor`, vede l’anteprima e riceve lo stato del salvataggio automatico. La bozza è isolata per venditore e contatto; il backend usa una versione per rilevare modifiche concorrenti. Il server applica il flusso email individuale esistente e costruisce l’header `Reply-To` per quella richiesta.

La sezione sottostante mostra email inviate e repliche ricevute. Non sincronizza la casella del venditore, non importa messaggi nuovi diretti alla casella e non allega i file di una risposta. Quando il parser rileva allegati, la scheda mostra solo il relativo indicatore. Le query delle risposte aggiornano ogni 15 secondi senza sostituire il contenuto della bozza.

### Instradamento implementato

1. **Uscita esistente.** [Invio singolo](../apps/core/src/email/single.ts) mette il messaggio nella coda CRM esistente, con controlli e provider correnti. Per la richiesta sales aggiunge un `Reply-To` imprevedibile e `request_id` stabile ai retry.
2. **Indirizzo dinamico.** L’indirizzo è `crm.{tenantId}.{token32}@{domain}`. Il token ha 128 bit casuali; nel TenantDb viene conservata la sua impronta SHA-256 e la riga scade secondo il servizio. Il dominio deve avere una regola Email Routing che consegni questi destinatari al Worker.
3. **Ingresso Cloudflare.** Configurare una regola Email Routing sul dominio scelto verso il Worker core. Il Worker riceve il destinatario dell’envelope, verifica il dominio configurato e applica il formato del destinatario; non modifica gli MX in autonomia. La scelta del dominio e della regola non è stata applicata a una zona reale.
4. **Ricezione e correlazione.** [Il Worker](../apps/core/src/email/sales-replies.ts) applica limiti MIME e di dimensione, verifica `Authentication-Results` Cloudflare, sender esatto presente nel contatto e alias non scaduto. Inoltra solo il testo normalizzato e i metadati ammessi al TenantDb. Corpo HTML e immagini remote non vengono renderizzati nella scheda.
5. **Deduplica e visualizzazione.** Un `Message-ID` ripetuto con stesso contenuto viene ignorato. Se il Message-ID manca viene usata l’impronta MIME. Gli allegati sono segnalati ma non salvati; sender errati e alias scaduti vengono rifiutati, senza quarantena recuperabile.

### Prova di fattibilità e costi

- Prima prova locale con MIME sintetici e provider console. Successiva prova **solo autorizzata** su zona di test e indirizzi di test. Controllare Reply-To effettivo, conservazione del suffisso sul sottodominio, risposte da due client, duplicati, alias senza suffisso, ritardo, cambio titolare e nessuna modifica agli MX della posta corrente. Se la configurazione non permette la regola, bloccare l’attivazione della ricezione e valutare un dominio separato o un gateway inbound già disponibile.
- [Limiti Email Service](https://developers.cloudflare.com/email-service/platform/limits/) Cloudflare ammette messaggi più grandi, ma il parser CRM applica un limite prudenziale di 5 MiB. Allegati oltre tale limite o messaggi incompatibili vengono rifiutati.
- [Email Routing](https://developers.cloudflare.com/email-service/platform/pricing/) include la ricezione illimitata, restano consumo Workers, code e storage. [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) parte da 5 USD/mese per account, eventualmente già attivo. L’invio rimane nel contratto e nelle quote PostShiba attuali, da verificare per installazione. Solo se si scegliesse in futuro Cloudflare Email Sending per destinatari esterni, il piano Paid comprende 3.000 invii mensili e poi 0,35 USD/1.000, con limiti giornalieri. Nessun cambio proposto al provider in uso.
- [R2 Standard](https://developers.cloudflare.com/r2/pricing/) ha 10 GB-mese inclusi a livello account. Con 1.000 audio da 5 MB al mese per tre mesi a regime si conservano circa 15 GB. Su 5 GB eccedenti a 0,015 USD/GB-mese sono circa 0,08 USD al mese di solo spazio. Alla tariffa annunciata di 0,0185 USD dal 2027, circa 0,09 USD. Aggiungere operazioni, altre copie ed eventuale scansione. Telefonia sul piano del venditore. Canoni e messaggi SMS/WhatsApp dipendono da app, paese e piano effettivi. Nessuna risorsa attivata.
