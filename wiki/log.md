# Registro del progetto

## 2026-12-20 - Implementazione locale Venditori e Task

- **Cosa:** implementati T01–T27 nel CRM: ingressi e assegnazioni, vista venditore, task e popup, chiamate manuali, prenotazioni con host delegato, conversione al primo pagamento, email e risposte, audio privato, analisi e configurazione per ruolo.
- **Perché:** realizzare il processo di vendita definito con l’utente mantenendo un solo titolare per contatto e permessi coerenti per venditore, responsabile e admin.
- **File:** `PLAN_VENDITORI_TASK/`, `apps/core/src/crm/sales*`, `apps/core/src/email/sales-replies.ts`, `apps/web/src/features/crm/`, `packages/api-types/src/crm/sales-workspace.ts`, migrazioni tenant `0048`–`0065`, `wiki/`.
- **Verifica:** `pnpm test` 465 file/4.533 test; `pnpm typecheck` 27 progetti; `pnpm build` web/core/edge; `pnpm check:names` 2.645 file; Prettier sui file supportati modificati e nuovi; `git diff --check`; browser smoke Chromium su popup, navigazione, contatto, cambio fase, telefonata manuale, impostazioni e analisi, desktop 1440 px e mobile 375 px senza errori.
- **Revisione:** corretti in red-green replay HTTP singolo e in lotto dopo rimozione del responsabile. Le route usano le chiavi di dominio e ricontrollano lo scope; la revisione indipendente conferma l’evidenza senza rilievi Critical o Important. Aggiornate le note OpenAPI sull’eccezione e i conteggi finali.
- **Aperto:** `check:dead` segnala 32 export e 9 tipi inutilizzati in moduli preesistenti fuori dal codice sales. Email Routing Cloudflare, canali SMS/WhatsApp e policy audio richiedono configurazione per installazione. Nessun deploy, migrazione remota, invio reale o cambio DNS eseguito.

## 2026-12-24 · Dati dei passi JavaScript

Il motore mantiene gli input e gli output dichiarati nella posizione del contatto, cifrati con la chiave dell’installazione. I rami ereditano i dati fino a un nuovo Goal e le email in coda ricevono gli alias richiesti per il rendering. La simulazione accetta un risultato di prova per il singolo produttore. Le prove in SQLite coprono otto giorni di attesa, condizioni miste, cancellazione concorrente, riconciliazione e passaggio HTTP → email. [Motore](../apps/core/src/automation/engine.ts) · [Test](../apps/core/test/automation/javascript-data.test.ts) · [Guida API](../docs/automation-javascript.md)

## 2026-12-24 · JavaScript nelle automazioni

Aggiunti l’editor, il catalogo npm per installazione, il gateway condiviso con le Richieste HTTP e la riconciliazione degli invii. La revisione ha portato a una chiave stabile attraverso i rami ricreati dal ripristino, al controllo finale della finestra del provider e alla conservazione del lockfile npm completo. Il percorso login, prova, pubblicazione, Decisione e scrittura del punteggio ha restituito 42 sul CRM locale. La preview Cloudflare ha verificato l’RPC e il cambio dell’ora di Roma. Il rilascio comprende anche installer e guida pubblica.

[Piano e checklist](../PLAN_AUTOMAZIONI/tasks/todo.md) · [Collaudo](../PLAN_AUTOMAZIONI/13-test-e-accettazione.md) · [Rilascio](../PLAN_AUTOMAZIONI/14-rilascio.md)

## 2026-12-30 · Checkout: posti, condizioni, finestre di vendita, partecipanti

- **Cosa:** campi legati all’opzione e alla quantità (`show_for`), minimo, massimo e passo per opzione, prezzi a scaglioni, capienza per prodotto con posto riservato durante il pagamento, apertura e chiusura vendite per checkout e per opzione, dati per ogni partecipante (ordine, email, CSV), email di conferma, riepilogo sulla thank you page, link di prova per le bozze con le chiavi Stripe di test, stato di Fatture in Cloud via API. Due blocchi nuovi nelle landing: “Posti rimasti” e “Riepilogo acquisto”.
- **Perché:** vendere eventi a posti limitati senza controlli aggirabili dal browser.
- **Compatibilità:** ogni opzione nasce spenta. Nei checkout già online cambia solo la descrizione vuota di un articolo, che resta vuota, e il selettore della quantità, che mostra prezzo × quantità.
- **File:** `apps/core/src/checkout/{seats,holds,intent-facts,participants,details,confirmation,test-mode}.ts`, `packages/checkout/src/rules.ts`, `packages/checkout/src/widget/`, `packages/builder/src/widgets.ts`, `apps/web/src/features/commerce/`, migrazione tenant `0072_checkout_seats`.
- **Limiti:** la capienza conta gli acquisti singoli, non gli abbonamenti. La prova copre prezzi, campi, pagamento e pagina finale, non offerte, email e automazioni.

## 2026-12-31 · Checkout: Link, “Interno, scala”, pulsante di pagamento

- **Cosa:** con i metodi scelti a mano e senza Link, il Payment Element riceve `wallets.link: "never"` (`elementWallets` in `packages/checkout/src/payment-methods.ts`). Nuovo `contact.address_line2` (`hidden` | `optional`, predefinito `optional`) nell’editor, nel modulo, nella configurazione pubblica e nella validazione del server. Pulsante di pagamento e “Continua” a tutta larghezza, nota sui posti sotto e centrata.
- **Perché:** Stripe aggiunge il riquadro di Link anche quando l’unico metodo è la carta, e il pulsante divideva la riga con la nota.
- **Compatibilità:** nessun dato da modificare. Un checkout o una configurazione senza `address_line2` mostra il campo come prima. La classe `ac-actions` esiste solo nel checkout: i moduli non cambiano.
- **Limite:** con Stripe Managed Payments (pagina ospitata da Stripe) non viene inviato nulla su Link. Lì Link è il venditore ufficiale e Stripe non lascia scegliere i metodi.
- **Verifica:** Payment Element vero in modalità di test, prima e dopo, a 320, 390 e 1100 px. Test in `payment-methods.test.ts`, `checkout.test.ts`, `checkout-seats.test.ts`.

## 2026-12-31 · Short link: importazione da CSV

- **Cosa:** “Importa link” nella pagina degli short link: file CSV di un altro servizio, dominio e cartella, colonne riconosciute dal nome (it/en/es) e correggibili, controllo di tutte le righe prima di scrivere, esito scaricabile. API `POST /shortlinks/import` (`shortlinks:write`, massimo 5000 righe, `dry_run`), operazione `shortlinks.import`.
- **Perché:** spostare i redirect da un altro servizio senza ricrearli uno a uno.
- **Regole:** una riga sbagliata non ferma le altre. Una key già usata sul dominio non viene mai sovrascritta, quindi ripetere l’importazione non fa danni. I click del file diventano il totale di partenza. Gli UTM restano nell’URL di destinazione. Vanno bene anche i domini ancora da verificare, così i link sono pronti prima di spostare l’hostname.
- **Limiti:** niente key con `/`. Il CRM risponde sempre 302, anche se il file indica 301 o 307. Click unici, storico per giorno, scadenze e cartelle del vecchio servizio non vengono importati.
- **File:** `apps/core/src/shortlinks/{ops,api}.ts`, `packages/api-types/src/shortlinks/index.ts`, `apps/web/src/features/shortlinks/{lib/import.ts,components/import-dialog.tsx}`.

## 2026-12-31 · Domini: il `www` è compreso

- **Cosa:** chi collega un dominio di primo livello ottiene anche il `www`: record o aggancio Cloudflare, verifica e stato nella stessa scheda, campo `www` nell’API `/domains`.
- **Perché:** per gli short link il `www` non c’era e dava 404, per i siti andava aggiunto a mano.
- **Compatibilità:** i domini già collegati continuano come prima. Il `www` parte quando si preme di nuovo il pulsante dei DNS e poi “Verifica”. Le coppie dominio e `www` già collegate a mano restano due schede.
- **Escluso:** i siti collegati solo su alcuni percorsi, dove il `www` si aggiunge a mano come prima.
- **Limite:** il riconoscimento copre i registri nazionali comuni (`co.uk`, `com.br`), non tutta la Public Suffix List. Per gli altri il `www` si collega a mano.
- **File:** `apps/core/src/domains/{hosts,service,api}.ts`, `apps/core/src/{shortlinks,public}/gateway.ts`, `apps/edge/src/public/{dedicated,hosts,origin}.ts`, `packages/api-types/src/hostnames.ts`, migrazione d’installazione `0025_domain_www`, `apps/web/src/features/developers/pages/domains.tsx`.
