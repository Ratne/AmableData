# Verifica dell’implementazione locale

Le attività T01–T27 sono implementate nel CRM. La revisione indipendente è chiusa; la pubblicazione passa dalla pipeline release del control plane. La distribuzione alle singole installazioni è separata. Recapito email, app di messaggistica e policy audio restano configurazioni per installazione.

## A · Accesso dedicato

- [x] **T01 · Inventario in sola lettura**. Dopo revisione del piano. In `core/crm/contacts.ts`, `core/crm/deals.ts` e `core/crm/merge.ts` elencare titolari incoerenti, membri inattivi e opportunità senza contatto. Prova con quattro casi noti, stesso risultato a ogni esecuzione e zero scritture.
- [x] **T02 · Perimetro venditore**. Dopo T01. In `packages/core/src/permissions.ts`, `core/crm/context.ts`, `core/crm/api/core.ts` e ricerca, applicare il perimetro del chiamante. Prova con A, B e altro tenant. Solo A vede il suo contatto, anche con ID esplicito, ricerca, conteggio o chiave delegata. Negare le superfici non ancora convertite.
- [x] **T03 · Contatti assegnati**. Dopo T02. In `web/navigation.ts` e `web/features/crm/` introdurre vista ridotta, lista e scheda. Due opportunità della stessa persona danno una riga, con totale e ricerca coerenti. Prova su telefono e desktop.
- [x] **Controllo A**. Nessuna fuga via schede, selettori, report, archivio, allegati o strumenti esterni. Profili precedenti invariati dove il modulo è spento.

## B · Ingresso e rotazione

- [x] **T04 · Gruppi**. Dopo T02. Migrazione tenant, operazioni CRM e configurazione in `web/features/crm/`. Aggiungere, ordinare e sospendere membri, delimitare i responsabili. Provare utente estraneo, membro duplicato e assenza di idonei.
- [x] **T05 · Avvia vendita**. Dopo T03–04. In `core/crm/ops.ts`, `contacts.ts`, `deals.ts` e `automation-assignment.ts` assegnare alla creazione manuale e generare il primo task. Prova A/B/C, replay, nuovo prodotto, errore tra selezione e scrittura. Nessun turno perso e un solo venditore.
- [x] **T06 · Ingresso automatico**. Dopo T05. Collegare `packages/api-types/src/automation/graph.ts`, `core/automation/steps.ts` e l’editor alla regola. Prova mediante evento reale di un form locale e successivo tag. Attesi un contatto, una trattativa e un task correlato. Ripetere dopo scadenza della ricevuta HTTP.
- [x] **Controllo B**. Due sorgenti sullo stesso gruppo condividono la rotazione. Due ingressi simultanei dello stesso contatto non divergono. Una regola invalida produce un’eccezione visibile.

## C · Giornata del venditore

- [x] **T07 · Popup personale, Oggi e Prossimi**. Dopo T06. Estendere lo schema di lettura task, `core/crm/calendar.ts`, `core/crm/api/sales.ts`, `web/routes/tenant.tsx` e `web/features/crm/pages/tasks.tsx`. Applicare le [regole di apertura](../04-architettura.md#apertura-del-crm-e-riepilogo-personale). Verificare scaduti, oggi, solo futuri, solo senza scadenza, due task della stessa persona, task senza contatto, delega, appuntamento e 201 task. Ordine, totale, visibilità e task aperto devono corrispondere anche alla seconda pagina.
- [x] **T08 · Esito manuale**. Dopo T07. In `core/crm/` e scheda contatto collegare apertura telefono, recupero intenzione e registrazione univoca. Aprire e annullare vale zero. Due conferme dello stesso tentativo valgono uno. Nota e durata ignota conservate.
- [x] **T09 · Regole di seguito**. Dopo T08. Configurare in `web/features/crm/pages/pipelines-settings.tsx` e applicare in `core/crm/calendar.ts` e pianificatore tenant. Provare proposta modificata, venerdì 17:45, festività, cambio d’ora, avviso revocato e registrazione in ritardo. Nessun task duplicato.
- [x] **Controllo C**. Provare due utenti e due workspace. Zero task personali significa zero popup anche se il gruppo ha lavoro. Con almeno un task verificare un’unica apertura automatica, chiusura senza modifiche, nessuna ricomparsa con navigazione interna, ripresa del focus, nuova assegnazione o risposta tardiva. Provare riapertura manuale, nuova scheda, ricarica e nuovo accesso. Eseguire il caso 15:00 → 16:00 dalla scheda fino al richiamo del giorno successivo. Verificare audit, calendario e conteggio tentativi.

## D · Gruppo e trasferimenti

- [x] **T10 · Presa in carico**. Dopo T05 e T07. In `core/crm/ops.ts`, `core/crm/api/sales.ts` e vista gruppo restituire richieste anonime. Due sessioni prendono lo stesso ticket, una sola riesce. Verificare la risposta HTTP prima e dopo anche per la perdente.
- [x] **T11 · Cambio venditore**. Dopo T10. Centralizzare in `core/crm/contacts.ts`, `deals.ts` e `calendar.ts`. Test con due pipeline, invio pendente, delega e storico. Le aperte passano insieme o nessuna, la vecchia sessione perde i dettagli.
- [x] **T12 · Selezione filtrata**. Dopo T11. In `web/features/crm/pages/sales.tsx` e `core/crm/sales-transfers.ts` aggiungere simulazione, conferma e registro del lotto. Prova con più di 100 contatti, un conflitto fra anteprima e conferma e ripresa dopo ricarica. Il browser conserva in sessione l’ID del lotto e l’avanzamento dei blocchi; ogni blocco è idempotente lato TenantDb. Retry HTTP singolo e in lotto verificati dopo la rimozione del responsabile: nessuna risposta memorizzata aggira il controllo corrente del gruppo.
- [x] **Controllo D**. Ripetere le verifiche di accesso per tutti i percorsi che cambiano titolare. Disabilitare un membro e verificare la lista di intervento del responsabile.

## E · Prenotazioni interne

- [x] **T13 · Collegamento**. Dopo T09 e T11. In `core/booking/bookings.ts`, `effects.ts` e azione di ingresso collegare booking e opportunità. Form prima e dopo prenotazione producono un solo appuntamento e nessuna seconda rotazione.
- [x] **T14 · Cambio e annullamento**. Dopo T13. In `core/booking/` e `core/crm/calendar.ts` riconciliare promemoria, incarichi e scadenze. Prova riprogrammazione con nuovo host, evento vecchio in ritardo, cancellazione duplicata e richiamo manuale mantenuto.
- [x] **T15 · Esito all’assegnatario**. Dopo T14. In `web/features/booking/` e `core/booking/api/` mostrare scheda minima e registrare esito. Giulia vede il solo appuntamento, Marco riceve un resoconto, nuovo tentativo di salvataggio senza duplicati.
- [x] **Controllo E**. Host collettivo, venditore disabilitato, ripristino e assegnazione concorrente alla prenotazione. Nessuna variazione indebita delle disponibilità o degli invii.

## F · Chiusura e primo incasso

- [x] **T16 · Fasi e chiusura**. Dopo T09 e T11. In `core/crm/deals.ts` e `web/features/crm/pages/deals.tsx` registrare intervalli e chiusure, inclusa riapertura motivata. Provare trascinamento, menu e modifica del tipo fase senza false vittorie.
- [x] **T17 · Primo pagamento**. Dopo T16. In `core/commerce/payments.ts`, `orders.ts` e `core/crm/` collegare ordini e rilevare il primo movimento. Test fallito, 200 € di acconto, 1.000 € di saldo, replay e rimborso su ordine di 1.200 €. Un solo nuovo cliente, netto corretto.
- [x] **T18 · Attività e conversioni**. Dopo T08 e T17. In `core/reports/catalog.ts`, `core/crm/report-queries.ts` e report web ricostruire il campione della [settimana](../03-analisi.md) da eventi sintetici. Verificare 120 tentativi, 68 risposte, 64 durate, 375 secondi e 12/60 clienti.
- [x] **Controllo F**. Confrontare con movimenti originali, conversioni senza vittoria, più valute e cambio venditore a metà ciclo. Nessun dato di un altro gruppo.

## G · Conversazioni e audio

- [x] **T19 · Cronologia**. Dopo T08 e T11. In `core/crm/contact-tabs.ts`, `core/conversations/ops.ts` e scheda contatto unire eventi e note con ordinamento stabile. Prova di arrivo messaggio durante scrittura, due operatori e contenuto non autorizzato.
- [x] **T20 · App**. Dopo T19. In `core/conversations/service.ts` e `web/features/conversations/` esporre solo canali attivi. Prova simulata con app mancante, due numeri, WhatsApp fuori finestra, SMS e stato ripetuto. Nessuna chiamata a provider reali.
- [x] **T21 · Registrazioni**. Dopo T08 e T11. In `core/crm/` applicare il modello di streaming di `core/forms/files.ts` con validatori audio dedicati. Provare allegato valido, contenuto contraffatto, interruzione, retry, lettura parziale non autorizzata, archivio e scadenza. Ogni tentativo ha una chiave atomica e un oggetto R2 distinto; un retry non può sovrascrivere l’audio di un tentativo concorrente. La telefonata resta salva.
- [x] **Controllo G**. Cambiare venditore con scheda aperta, verificare revoca di cronologia e audio. Nessun file pubblico o nei log.

## H · Email individuali

- [x] **T22 · Prova di instradamento**. Dopo T02. Provare localmente MIME sintetici e contratto PostShiba in `core/email/`. Conservare casi per alias, riferimenti, mittente errato e duplicati. Prova esterna solo con autorizzazione e indirizzi test prima di attivare il servizio.
- [x] **T23 · Editor e invio**. Dopo T19 e T22 locale. In `web/features/email/` e `core/email/single.ts` aggiungere composizione, bozza e Reply-To, rispettando la pipeline. Prova con provider console, doppio clic, soppressione, cambio recapito e blocco invii.
- [x] **T24 · Risposta nella scheda**. Dopo T23. Worker email, coda e thread in `core/email/`. Riprodurre risposta valida, alias scaduto, inoltro sospetto, contenuto HTML pericoloso, messaggio lungo e ritentativo. Una voce leggibile al titolare corretto; mittenti e alias ambigui vengono rifiutati senza quarantena recuperabile.
- [ ] **Controllo H · Configurazione per installazione**. Da completare quando esiste un dominio di test autorizzato: verificare l’intero tragitto Cloudflare, risposta dopo riassegnazione e spegnimento senza perdita di posta. L’implementazione e i test MIME sintetici locali sono completati; non sono stati cambiati DNS o regole reali.

## I · Verifica complessiva

- [x] **T25 · Dettaglio ed export**. Dopo T15, T18, T20 e T24. In `core/reports/` aggregare perimetri e coorti, dettaglio filtrato ed export. Test con 100.000 contatti e chiamate sintetici, pagina intermedia esatta e revoca della membership mentre il CSV sta trasmettendo.
- [x] **T26 · Ciclo dati**. Dopo T21 e T24. In `core/crm/merge.ts` e `apps/core/src/apps/tenant-ops.ts` verificare fusione fra titolari discordanti, cancellazione, restore senza invii, pulizia dei riferimenti personali di booking e opportunità, recupero/archiviazione degli audio e ricalcolo dei primi pagamenti.
- [x] **T27 · Prova completa**. Dopo T25–26. Eseguire le verifiche del [piano](plan.md), confrontando contatto, lavoro giornaliero, cronologia e report. Gli ingressi sales sono transazionali e non hanno job sospesi da riprendere: test coprono ingresso, replay idempotente, coda e presa atomica. Il test browser percorre popup, navigazione, contatto, fase, chiamata, impostazioni e analisi.
- [x] **Controllo finale**. Revisione indipendente senza rilievi Critical o Important; corretti anche i rilievi documentali minori. Pubblicazione e configurazioni reali restano separate.
