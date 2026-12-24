# Passaggio alle destinazioni autorizzate

1. Inventariare URL, metodi, riferimenti ai segreti e versioni ancora eseguibili. Mostrare al proprietario quali automazioni usano ciascuna destinazione.
2. Conservare durante la transizione i soli passi pubblicati invariati. Nuove bozze e modifiche sono soggette alla nuova autorizzazione.
3. Migrare gli header sensibili in configurazioni cifrate, controllare i percorsi e registrare la decisione dell’admin.
4. Dopo l’approvazione delle destinazioni, applicare le regole a tutti i passi HTTP. L’abilitazione del codice richiede il completamento della transizione.
5. Verificare che un aggiornamento concorrente o una versione storica riattivata non eluda l’approvazione.

Un backup può ripristinare Engine e D1 a un istante precedente all’esecuzione di una scrittura esterna. Il registro delle operazioni e la riconciliazione post ripristino devono tenere conto anche di questa situazione. [Ripristino temporale](../apps/core/src/platform/restore.ts) · [Runner HTTP esistente](../apps/core/src/automation/steps.ts)

[Indice del progetto](README.md)
