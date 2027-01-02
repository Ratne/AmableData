# Decisioni

## 2026-12-20 - Perimetro Venditori e Task

- **Contesto:** evitare più responsabili sulla stessa persona e mantenere una regola chiara fra lead, opportunità, appuntamenti, comunicazioni e report.
- **Scelta:** un venditore mantiene il contatto e tutte le sue opportunità aperte. Un host diverso svolge l’appuntamento e riferisce l’esito al titolare. Il cliente nasce al primo pagamento positivo confermato, anche un acconto; la data di vittoria commerciale resta distinta.
- **Alternative scartate:** assegnare venditori diversi allo stesso contatto in base al prodotto; trasferire il contatto all’host dell’appuntamento; definire cliente alla sola chiusura commerciale.
- **Conseguenze:** chiamate, opportunità, vittorie e pagamenti conservano le proprie date e attribuzioni. I report non inferiscono che una chiamata abbia causato un acquisto.

## 2026-12-20 - Attività e comunicazioni del venditore

- **Contesto:** rendere verificabile il lavoro senza richiedere un sistema di telefonia o sincronizzare intere caselle email.
- **Scelta:** il CRM apre il telefono del venditore e registra l’esito manuale e la durata dichiarata. SMS e WhatsApp passano dalle app già collegate. Email inviate dal CRM; le risposte arrivano automaticamente nella scheda.
- **Alternative scartate:** misurare risposta e durata dal solo link `tel:`; acquisire tutte le email personali del venditore.
- **Conseguenze:** la durata è dichiarata, non misurata dalla telefonia. Le risposte email richiedono dominio e routing per installazione; gli allegati email in ingresso non sono conservati.

## 2026-12-20 - Ingresso, coda e permessi

- **Contesto:** distribuire i lead ai venditori senza esporre dati personali prima della presa.
- **Scelta:** round robin, assegnazione manuale e coda anonima. Nella coda vince la prima presa atomica. Solo i gruppi attivi in modalità coda sono visibili e prendibili dai venditori; i contatti in attesa di assegnazione manuale restano nel perimetro di assegnazione workspace. Il venditore vede i propri contatti, il responsabile il proprio gruppo, l’admin il workspace.
- **Alternative scartate:** rendere visibili i dati personali a tutti i membri della coda prima dell’assegnazione; permettere una coda che assegna in modo non atomico.
- **Conseguenze:** ogni lettura e scrittura ricontrolla ruolo, membership e titolarità. Cambiare modalità a un gruppo applica la nuova modalità anche alle richieste ancora in attesa. Le opportunità dello stesso contatto restano con un solo venditore.

## 2026-12-20 - Prossimo task e apertura del CRM

- **Contesto:** garantire che un venditore sappia cosa fare senza interrompere ogni navigazione.
- **Scelta:** regole configurabili per pipeline propongono il prossimo task dopo l’esito; il venditore può modificarlo. Il riepilogo si apre a ogni nuovo accesso al CRM solo se esiste almeno un task aperto, inclusi futuri e senza scadenza. La navigazione interna non lo riapre.
- **Alternative scartate:** popup incondizionato; mostrare soltanto task in scadenza oggi; riaprire a ogni cambio pagina.
- **Conseguenze:** il riepilogo è personale, paginato e riapribile manualmente; l’assenza di task personali non è sostituita da task di gruppo.

## 2026-12-20 - Analisi V1 e configurazione operativa

- **Contesto:** distinguere subito le metriche basate su eventi verificabili dai dati che richiedono una configurazione esterna o un’estensione analitica.
- **Scelta:** la V1 espone tentativi/risposte/durate dichiarate, latenza assegnazione-prima chiamata, coorte prima chiamata, conversione al primo pagamento, nuovi clienti, tempo medio ingresso-pagamento e dettaglio/export chiamate.
- **Alternative scartate:** stimare metriche da dati mancanti o presentare come disponibili report di task, appuntamenti, messaggi, valore/rimborsi, permanenza pipeline, mediana/P90 e relativi drill-down.
- **Conseguenze:** le estensioni restano definite in `PLAN_VENDITORI_TASK/03-analisi.md`, ma non fanno parte dei report V1; le configurazioni reali di email, app di messaggistica e audio sono per installazione.

## 2026-12-20 - Integrità di assegnazione, registrazioni e privacy

- **Contesto:** trasferimenti, retry concorrenti e cancellazione dei dati devono mantenere coerenti contatto, opportunità, task, registrazioni e riferimenti di prenotazione.
- **Scelta:** quando il workspace vendite è attivo, cambiare proprietario passa dal trasferimento vendite; le opportunità aperte seguono il contatto e quelle ripristinate riprendono il titolare corrente. Il replay singolo e in lotto usa chiavi di dominio e ricontrolla gruppo e titolarità correnti, senza riprodurre una risposta HTTP memorizzata. Ogni upload audio usa un tentativo atomico e una nuova chiave R2 al retry. L’erasure elimina i metadati personali anche da booking collegati e campi di prossima azione.
- **Conseguenze:** i task dell’host restano all’host durante il trasferimento, le task delegate non vengono riassegnate per errore e un upload vecchio non può sostituire un retry più recente. Primo pagamento e deduplica restano coerenti anche dopo merge e workspace vendite disattivato. Le regole di seguito sono di workspace e sono configurate dall’admin; responsabile e venditore lavorano sul proprio perimetro.

## 2026-12-24 · Output e riprese JavaScript

L’output dichiarato appartiene alla posizione che lo ha prodotto. Una biforcazione copia quel contesto, un nuovo Goal lo ricrea e una cancellazione lo elimina. Il motore congela gli input utilizzati da ogni esecuzione e il corpo di una richiesta HTTP già preparata. Una scrittura incerta resta sospesa dopo la ripubblicazione, così il controllo sul ricevente precede ogni eventuale reinvio. [Contratto delle automazioni](../docs/automation-javascript.md)

## 2026-12-24 · Rete e pacchetti degli script

Ogni workspace parte con JavaScript disattivato. L’admin autorizza metodo, URL e parametri, può associare una credenziale al destinatario e sceglie la versione esatta di ogni pacchetto npm. I pacchetti vengono costruiti da un container privo di rete diretta, verificati in QuickJS e conservati in R2 con lockfile e digest. La VM dispone dei soli dati mappati e del gateway autorizzato.

Una scrittura dall’esito incerto conserva la propria chiave nei tentativi successivi. La scadenza della garanzia del destinatario, la modifica della credenziale e il riavvolgimento dello stato sono motivi di riconciliazione. L’admin confronta la chiave con il registro del destinatario e decide l’esito verificato. [Protocollo HTTP](../PLAN_AUTOMAZIONI/07-destinazioni-http.md)

## 2026-12-30 · Posti e regole di acquisto nel checkout

- **Conteggio derivato.** I posti venduti sono la somma delle quantità negli ordini validi, quelli riservati vengono dalle sessioni con riserva attiva. Il controllo e la riserva stanno nella stessa transazione del Durable Object del workspace: nessun contatore separato da riallineare.
- **Riserva da “Paga”.** Dura 30 minuti, modificabile. Prima di liberare il posto il pagamento viene annullato su Stripe; se Stripe non risponde il posto resta riservato e si riprova.
- **Rimborsi e bonifici.** Il rimborso totale libera sempre i posti. Con il parziale si liberano a mano (predefinito) o in proporzione all’importo. Il bonifico tiene il posto fino all’annullamento (predefinito) o per un numero di giorni scelto.
- **Regole condivise.** Widget e server usano le stesse funzioni di `packages/checkout/src/rules.ts`; il server ricalcola tutto e rifiuta con 422. Le condizioni nuove stanno in `show_for`, non in operatori nuovi di `visible_if`, così una versione precedente le ignora invece di scartare il checkout.
- **Prova isolata.** Il link di prova usa solo le chiavi Stripe di test e non crea contatti, ordini o eventi nel CRM.

## 2026-12-31 · Un dominio di primo livello porta sempre il suo `www`

- **Regola.** `example.com` collegato per una funzione web (short link, sito, portale, tracking) comprende `www.example.com`, nella stessa riga e nella stessa scheda. Per un sito collegato solo su alcuni percorsi resta una scelta (spunta e pulsante “Aggiungi www”): il resto dell’hostname è del cliente e sul `www` può esserci un altro sito.
- **Stesso contenuto.** Gli short link rispondono su entrambi, con gli stessi link e un solo contatore. Il sito risponde su entrambi senza redirect, come deciso il 4 dicembre. Il portale fa eccezione: il `www` rimanda al dominio, perché il cookie della sessione vive su un solo indirizzo.
- **Un `www` occupato non si tocca.** Se ha già un record DNS o un altro Worker, il dominio funziona lo stesso e la scheda dice che cosa c’è sul `www`. Se il workspace gli dà una funzione propria, vince quella.
- **Appartenenza.** Un altro workspace non può collegare il `www` di un dominio già collegato. L’hostname dell’installazione non viene mai preso.

## 2027-01-02 · Video negli agenti e nelle automazioni

- **Nessun tool MCP dedicato ai video.** Il limite di 128 tool e i nomi già pubblicati restano: gli agenti usano `search_operations` e `call_operation`, con la guida `amable://reference/videos`. L'alternativa (sette tool video al posto di sette esistenti) aspetta una scelta dell'utente.
- **Percentuale obbligatoria** nel trigger “percentuale vista”; video, momenti e CTA vuoti valgono “qualsiasi”.
- **Solo identità verificate** avviano automazioni e webhook; quelle dichiarate restano nella cronologia, segnate come tali.

## 2027-01-02 · Video: dati, conteggi e pubblicazione

- **Entità separata, motore condiviso.** I video hanno tabelle proprie; upload, importazione ed elaborazione sono quelli dei corsi, distinti da `kind`. I due moduli dividono gli stessi posti di elaborazione.
- **Il codice embed non cambia mai.** Sostituire il file è un nuovo upload sullo stesso video. Chi guarda la versione vecchia ha 48 ore per finire.
- **Conta solo l’ascolto con audio.** L’anteprima silenziosa non è una riproduzione e non avvia automazioni. Pulsanti, contenuti della pagina e script la seguono comunque.
- **Nessun conteggio per evento.** Le visioni diventano totali per video e giorno, con tetti fissi, perché arrivano da un indirizzo pubblico. Passano dalla coda `events-rollup` già esistente, senza email né IP.
- **Domini consentiti.** Chi li imposta riceve file con firma valida 4 ore. È un limite all’uso su altri siti, non una protezione dalla copia. Le landing del workspace sono sempre ammesse, sui suoi domini e su `/p/<slug>`.
- **HTML libero dietro un permesso.** Le CTA in HTML richiedono `videos:html`, mai compreso in `videos:write`.
