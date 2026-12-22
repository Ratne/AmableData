# fattureincloud

App facoltativa AmableData, categoria Commercio. La versione **0.2.0** implementa l’emissione di una fattura per ogni incasso positivo, le note di credito dopo rimborsi riusciti, VIES, IVA configurabile e copie PDF private nell’ordine. Richiede CRM **2026.12.33 o successivo**; l’invio automatico allo SdI parte disattivato.

[Guida online](https://amabledata.com/docs/apps/fattureincloud)

## Funzioni

- Ogni incasso positivo riuscito genera una fattura del suo importo, compresi incassi parziali, rinnovi e offerte separate. Un ordine gratuito o un pagamento da 0 € non genera fattura.
- Per carta e PayPal usa la data dell’incasso convertita nel fuso dell’emittente, configurabile nelle impostazioni (predefinito `Europe/Rome`). Per il bonifico conserva il giorno indicato dall’operatore.
- Il prezzo pagato resta invariato: il documento estrae l’IVA inclusa secondo la regola configurata. Il CRM legge da Fatture in Cloud i tipi IVA, le valute supportate, i metodi, i conti e i modelli disponibili.
- Per aziende e professionisti UE esegue il controllo VIES. Se il servizio non è raggiungibile, l’incasso resta registrato e la fattura rimane sospesa fino a una verifica riuscita. Non emette un documento con IVA presunta.
- Un ordine fatturato può contenere righe con una sola aliquota IVA prodotto. Se il carrello contiene aliquote diverse, il checkout si ferma prima dell’incasso; il Worker sospende anche ordini importati o creati da altri flussi che non rispettano il vincolo.
- Un rimborso riuscito genera note di credito per gli incassi interessati. Un rimborso che attraversa più pagamenti genera una nota per ogni fattura coinvolta.
- I documenti ufficiali restano in Fatture in Cloud. Il CRM scarica e conserva nell’ordine una copia privata del PDF; l’XML non viene copiato. Le note di credito riportano il numero completo della fattura originaria, compresa l’eventuale numerazione aggiuntiva.
- L’invio allo SdI è separato dalla creazione ed è configurabile. Parte disattivato. Prima dell’invio automatico il Worker verifica l’XML; se la verifica fallisce, il documento resta creato e l’invio si ferma.
- Gli esiti incerti di una creazione vengono riconciliati tramite riferimento, data, lordo, valuta e intestatario. Se non è possibile verificare l’esito, l’operatore deve controllare Fatture in Cloud prima di autorizzare un nuovo tentativo.

La regola fiscale per l’estero e i profili dei documenti devono essere approvati dal commercialista prima dell’uso live. Il checkout non incassa finché mancano mapping IVA o metodi di pagamento richiesti; se dopo l’incasso manca una verifica fiscale come VIES, la fattura resta in sospeso. Non è stato fatto un collaudo con un’azienda Fatture in Cloud reale.

## Installazione e collegamento

Il [manifest](manifest.json) segue il [modello delle app ufficiali](../../../docs/apps/README.md). Il CRM installa un Worker e un database D1 sul Cloudflare dell’installazione. L’app è gratuita; si applicano i limiti e i costi dei piani Cloudflare e Fatture in Cloud del titolare.

In **Impostazioni → App** aggiornare il catalogo, cercare **fattureincloud** e installare la versione 0.2.0. Il CRM verifica il pacchetto tramite il catalogo firmato [amable-apps](https://github.com/Ratne/amable-apps). Il dominio `deployed-app.invalid` nel sorgente viene sostituito durante l’installazione. Chi aggiorna dalla 0.1.0 deve approvare il nuovo permesso `orders:read` e salvare di nuovo le impostazioni dell’app.

Per configurare l’account Fatture in Cloud:

1. Usare il Client ID di un’applicazione autorizzata nella sezione Sviluppatore. Se manca, [registrare l’integrazione](https://developers.fattureincloud.it/docs/basics/create-an-app/) e verificare che l’utente sia autorizzato.
2. In Fatture in Cloud aprire **Impostazioni → Applicazioni collegate → Collega una nuova applicazione** e seguire la [guida al token manuale](https://developers.fattureincloud.it/docs/authentication/manual-authentication/). Non inserire mai il Client Secret nel CRM.
3. Nelle impostazioni dell’app incollare il token e premere **Verifica token**. Scegliere l’azienda e premere **Collega azienda**. La verifica da sola non salva il token.
4. In **Pagamenti e incassi** associare a ogni metodo usato nel CRM il metodo e il conto Fatture in Cloud; per i documenti elettronici italiani associare anche il codice di pagamento. In **IVA e paesi** associare i tipi IVA dell’azienda. In **Documenti e SdI** scegliere il modello e, solo se approvato, attivare l’invio automatico.
5. Confermare le regole IVA estere soltanto dopo la verifica con il commercialista. Salvare tutte le schede con **Salva impostazioni**.

La verifica del token e i salvataggi non sostituiscono il controllo dei documenti e dei permessi nell’azienda Fatture in Cloud. Per cambiare azienda, disconnettere prima quella attuale. Revocare il token anche presso Fatture in Cloud se non deve più essere usato.

## Regole fiscali applicate

- I privati italiani richiedono il codice fiscale e usano il codice destinatario `0000000`.
- Aziende e professionisti italiani richiedono partita IVA e PEC oppure codice SdI. Il codice fiscale è facoltativo.
- Privati UE ed extra UE usano l’aliquota del paese di residenza, configurata nell’app.
- Per un’azienda UE il VIES valido seleziona la regola B2B a zero IVA configurata; un esito negativo usa l’aliquota del paese. Un servizio VIES indisponibile sospende la fattura e viene ritentato.
- Aziende e professionisti extra UE usano la regola a zero IVA configurata.
- Per aziende UE il paese della partita IVA può essere diverso dal paese di residenza e viene usato nella richiesta VIES.
- Senza una regola IVA, con valuta non supportata dall’account o con totali Fatture in Cloud diversi dall’incasso, il documento viene sospeso e mostrato nell’ordine per la correzione operativa. Le mappature dei metodi di pagamento selezionabili vengono verificate prima dell’incasso.

Le regole estere sono configurabili, ma aliquote, natura dell’operazione, OSS, territori speciali, bollo e trattamento dei servizi digitali vanno confermati dal commercialista. La [guida online Fatture in Cloud](https://amabledata.com/docs/apps/fattureincloud) riassume il comportamento dell’app; non sostituisce una fonte fiscale aggiornata per paese e prodotto.

## Documenti, rimborsi e recupero errori

La scheda ordine mostra tipo, stato, importo, numero Fatture in Cloud, stato VIES/SdI e problema operativo. Il PDF è scaricato dal CRM con autorizzazione e non è accessibile tramite un URL pubblico.

Gli stati SdI `attempt`, `pending` e `processing` vengono riletti periodicamente. Il comando **Aggiorna stato SdI** nella scheda ordine accoda una lettura manuale; non invia la fattura. La verifica manuale consente di aggiornare anche gli esiti ottenuti da invii eseguiti direttamente in Fatture in Cloud.

Un tentativo normale può essere ripetuto dalla scheda ordine. Se l’esito della creazione remota è incerto e il CRM non trova un documento, l’operatore deve verificare manualmente il soggetto `AMABLE-FIC:…` in Fatture in Cloud e confermare l’assenza prima di autorizzare una nuova creazione. I duplicati remoti richiedono riconciliazione manuale. Un documento già creato non viene ricreato con il retry.

Se una fattura collegata resta sospesa per XML non valido o dati anagrafici non corrispondenti, l’operatore può confermare la correzione dalla scheda ordine. Il Worker ricontrolla paese, data, valuta, imponibile, IVA, lordo, metodo di pagamento e stato elettronico: la conferma non supera differenze fiscali o monetarie. Se il documento remoto è coerente, il CRM aggiorna la copia PDF esistente senza emettere una seconda fattura.

Il rimborso usa il flusso esistente dell’ordine. La registrazione “solo CRM” non può consumare il residuo di un pagamento Stripe: quel rimborso deve passare da Stripe e viene registrato quando il provider ne conferma il successo. I rimborsi manuali restano disponibili per bonifici e altri incassi offline. Le note di credito vengono accodate solo dopo la conferma del rimborso riuscito e riportano il numero e la data della fattura originaria. In Italia il riferimento viene valorizzato anche nei campi elettronici della nota. Se Stripe lascia il rimborso in attesa, il CRM risponde 202 e non registra il rimborso finché un evento finale non conferma il successo. La trasmissione SdI delle note segue l’impostazione di invio automatico dell’app.

## Privacy e sicurezza

Il token è conservato cifrato nell’installazione e non viene rimandato al browser. I dati fiscali e anagrafici inviati al checkout sono cifrati nel CRM con chiavi di contesto tenant e restano separati dai dati marketing. La copia PDF è privata e isolata per installazione. La cancellazione privacy apre una generazione dedicata, marca i PDF e blocca nuove prenotazioni. Elimina prima da R2 le copie registrate e le chiavi prenotate, poi fa un secondo passaggio di raccolta e rimozione mentre la barriera è ancora attiva. Solo dopo completa nella stessa operazione tenant la cancellazione dei dati identificativi e chiude la generazione; se un’eliminazione R2 fallisce, i dati CRM restano disponibili per ritentare. Il CRM cancella i dati Fatture in Cloud insieme al contatto; il callback privacy richiesto dal manifest restituisce conferma senza riaprire la cancellazione. I documenti fiscali emessi restano nell’archivio Fatture in Cloud secondo gli obblighi applicabili. Una fattura creata durante l’erasure resta senza copia PDF: il registro conserva un marcatore interno non scaricabile richiesto dal vincolo DB, mentre la scheda ordine mostra il PDF come rimosso. Prima di scrivere il PDF, l’API crea un lock R2 con nonce casuale e senza contenuto fiscale, verifica di nuovo la lease e la generazione privacy nel tenant e scrive i byte solo se l’ETag di quella generazione del lock è ancora presente. Se l’erasure rimuove il lock durante l’upload, anche una sua ricreazione produce un ETag diverso e la scrittura condizionale fallisce; l’API ricontrolla lo stato e non associa né conserva il PDF. Le richieste di cancellazione superate non possono chiudere una generazione più recente; i documenti creati dopo la chiusura possono caricare una nuova copia PDF.

Il Worker interroga l’installazione attiva e prende in carico un solo lavoro alla volta con una lease. L’ID remoto, il risultato VIES, la regola IVA usata, il PDF e lo stato dell’invio vengono registrati nel ledger CRM. Creazione e rimborsi sono idempotenti; un timeout non provoca una seconda emissione automatica.

## Verifiche locali

Dalla radice del monorepo, dopo l’installazione delle dipendenze:

```sh
pnpm --filter @amable/app-core typecheck
pnpm --filter @amable/db typecheck
pnpm --filter @amable/api-types typecheck
pnpm --filter @amable/app-web typecheck
pnpm --filter @amable/i18n typecheck
pnpm --filter @amable/example-app-fattureincloud typecheck
pnpm --filter @amable/example-app-fattureincloud test
pnpm exec vitest run apps/core/test/apps/deployments.test.ts -t fattureincloud
pnpm --filter @amable/example-app-fattureincloud bundle
```

I test dell’app usano dati sintetici e risposte simulate, senza scrivere documenti reali. Il test nel CRM controlla installazione e persistenza cifrata. Non eseguire il worker collegato a un’azienda reale durante i test automatici.

La suite automatizzata usa dati sintetici e risposte simulate; non è stata fatta una prova con un account Fatture in Cloud reale e non è stata inviata alcuna fattura o trasmissione SdI reale. Prima dell’uso live, il commercialista deve approvare aliquote, natura IVA, OSS, territori speciali, bollo e trattamento dei servizi digitali, soprattutto per l’estero. Verificare anche i mapping di pagamenti, IVA e conti nell’azienda di destinazione; mantenere lo SdI automatico disattivato finché non è stato collaudato il flusso.
