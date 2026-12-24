# Percorsi da provare nel mockup

Aprire [il mockup](mockup/index.html) su desktop o telefono. I dati sono fittizi e durano fino alla chiusura o al ricaricamento della pagina. Il browser riproduce quattro esempi predefiniti. Una modifica libera al sorgente genera l’invito a ripristinare l’esempio per proseguire con la prova.

1. Aprire **Calcola priorità**, premere **Prova codice** e osservare il risultato booleano `assegnaVenditore`.
2. In **Modifica dati** impostare l’importo a 100. Ripetere la prova e aprire **Decisione**. Il ramo passa da **Priorità** ad **Altrimenti**.
3. In **Input** aggiungere una riga associata a un valore HTTP precedente. In **Output** modificare il tipo di un campo e verificare come reagisce la prova.
4. Selezionare **Verifica email** e riprodurre HTTP 200 e 503. Passare ad **Admin**, revocare la destinazione autorizzata e riprovare il passo.
5. Selezionare **Orario di Roma** e confrontare gli istanti UTC ai due lati del cambio d’ora. In **Calcola sconto** provare una versione di libreria approvata.

Sul telefono il selettore **Vista** dà accesso a Sequenza, Decisione e Impostazioni. Il dialogo si chiude con il pulsante, con Annulla o con Esc. [Desktop](anteprime/editor-desktop.png) · [Mobile](anteprime/editor-mobile.png) · [Decisione](anteprime/decisione.png) · [Destinazioni](anteprime/destinazioni-admin.png)

## Percorso nel CRM

Nella lista **Automazioni**, **Automazioni JavaScript** apre impostazioni, destinazioni, librerie, inventario HTTP e operazioni da verificare. Nell’editor aprire una Sequenza e scegliere **JavaScript** fra le azioni di flusso. Il passo propone un esempio per l’ora di Roma. L’autocompletamento propone gli alias dopo `inputData.` e le librerie selezionate dopo `require("`.

**Prova** accetta un istante con fuso orario e risposte HTTP simulate. Dopo una prova riuscita si possono dichiarare le uscite dal risultato. Con un contatto selezionato, **Simula il percorso con questo risultato** mostra i nodi e i rami percorsi. Le schermate seguenti provengono dal frontend compilato, con dati API di prova. [Editor](anteprime/crm-editor.png) · [Librerie per installazione](anteprime/crm-librerie.png) · [Risultato su telefono](anteprime/crm-prova-mobile.png)

[Indice del progetto](README.md)
