# fattureincloud

App facoltativa AmableData, categoria Commercio. La versione 0.1.0 gestisce collegamento e configurazione. Il checkout, gli incassi e i documenti dei clienti restano invariati. L'app non crea fatture o note di credito e non trasmette allo SdI.

[Guida online](https://amabledata.com/docs/apps/fattureincloud)

## Installazione

Il [manifest](manifest.json) segue il [modello delle app ufficiali](../../../docs/apps/README.md). Il CRM installa un Worker e un database D1 sul Cloudflare dell'installazione e apre la schermata `app.settings` tramite una sessione firmata. L'app è gratuita. Restano applicabili i limiti e i costi dei piani Cloudflare e Fatture in Cloud del titolare.

In **Impostazioni → App** aggiornare il catalogo, cercare **fattureincloud** e scegliere **Installa**. Il CRM verifica il pacchetto tramite il catalogo firmato [amable-apps](https://github.com/Ratne/amable-apps). Il dominio `deployed-app.invalid` nel sorgente viene sostituito durante l'installazione. Non inserirlo come indirizzo di un'app privata.

## Collegamento

1. Per il proprio account, usare il Client ID di un’applicazione autorizzata nella sezione Sviluppatore di Fatture in Cloud. Se manca, [registrare l’integrazione](https://developers.fattureincloud.it/docs/basics/create-an-app/) e verificare che l’utente sia autorizzato a usarla. Il nome nel Marketplace non è un Client ID.
2. In Fatture in Cloud aprire **Impostazioni → Applicazioni collegate → Collega una nuova applicazione** e seguire la [guida al token manuale](https://developers.fattureincloud.it/docs/authentication/manual-authentication/). Non inserire mai il Client Secret nel CRM.
3. Nelle impostazioni dell'app incollare il token e premere **Verifica token**. Selezionare esplicitamente l'azienda e premere **Collega azienda**. La verifica da sola non salva il token.
4. In **Pagamenti e incassi** scegliere metodo, conto e codice di pagamento elettronico per ogni mezzo utilizzato. In **IVA e paesi** associare i tipi IVA aziendali. In **Documenti e SdI** scegliere il modello. **Salva impostazioni** salva tutte le schede. Si possono lasciare interi metodi da configurare.
5. Per la stessa azienda è possibile verificare e sostituire il token mantenendo le associazioni. Per cambiare azienda confermare **Disconnetti**, che rimuove token e impostazioni dal CRM. Revocare il token anche presso il fornitore se non deve più essere utilizzato.

Le chiamate alla [API v2](https://developers.fattureincloud.it/api-reference/) sono solo GET su `/user/companies`, `/c/{id}/company/info` e `/c/{id}/issued_documents/info?type=invoice`. Un salvataggio rilegge gli elenchi e rifiuta riferimenti inesistenti. In caso di conflitto tra due amministratori riaprire la schermata. Una verifica fallita lascia invariata la configurazione precedente.

La tabella dei 27 paesi UE è un riferimento statico tratto da [Your Europe](https://europa.eu/youreurope/business/finance-and-tax/vat/vat-rules-rates/index_en.htm) del 13/07/2026. Si associano le aliquote ordinarie e due casi a zero. La simulazione mantiene il lordo di 122 €. Verificare con il commercialista natura, applicabilità, eccezioni territoriali e aggiornamenti. VIES e le regole per i privati extra UE restano da integrare.

## Privacy

Solo proprietari e amministratori possono gestire il collegamento. Il manifest non richiede accesso a contatti, ordini o pagamenti. Il CRM conserva per installazione un unico dato segreto cifrato, `connection`, con token, azienda, impostazioni e revisione. Il Worker usa il token esclusivamente verso il dominio API del fornitore. Il browser riceve solo i campi necessari delle aziende e dei cataloghi. Nessun token salvato viene rimandato al browser.

D1 conserva i dati tecnici di installazione dell'SDK, il limite di frequenza e il registro delle richieste di modifica con identificativi installazione, utente e azienda, azione e data. Il registro descrive il tentativo autorizzato, senza token o risposte integrali. La disconnessione lascia il registro tecnico.

## Verifiche locali

Dalla radice del monorepo, dopo l'installazione delle dipendenze del workspace, eseguire i controlli offline.

```sh
pnpm --filter @amable/example-app-fattureincloud typecheck
pnpm --filter @amable/example-app-fattureincloud test
pnpm exec vitest run apps/core/test/apps/deployments.test.ts -t fattureincloud
pnpm --filter @amable/example-app-fattureincloud bundle
```

I test usano il kit dell'SDK e risposte ridotte dalla [specifica OpenAPI](https://github.com/fattureincloud/openapi-fattureincloud/blob/master/openapi.yaml), con dati sintetici. Il test nel CRM simula Cloudflare e Fatture in Cloud. Controlla il catalogo firmato, il consenso, l'apertura della schermata e il salvataggio cifrato.

Per una verifica autorizzata su azienda dedicata, lo script facoltativo `record-fixtures` legge `FIC_TOKEN` e `FIC_COMPANY_ID` dall'ambiente. Esegue le tre letture reali e scrive proiezioni anonime in `.wrangler/fixtures/`. Esaminarle prima di aggiornare gli esempi di test. Non eseguirlo in CI.
