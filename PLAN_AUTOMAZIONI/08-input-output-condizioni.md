# Trasferimento degli output

Gli input possono essere letterali, campi autorizzati del contatto, campi disponibili dell’evento, istante di esecuzione o risultati precedenti. Il riferimento a un output deve identificare il passo e il percorso dei dati. L’etichetta localizzata resta modificabile. L’editor propone i campi dichiarati o rilevati nella prova. [Schema del grafo](../packages/api-types/src/automation/graph.ts)

La copia associata al ramo effettivo sopravvive a timer e riavvio. Dopo un Goal che porta avanti il contatto, un ingresso manuale o un trasferimento che salta il produttore, un consumatore deve gestire l’assenza con un’alternativa esplicita. Un timestamp opzionale mancante e il numero zero devono restare distinti.

Le condizioni possono combinare dati del contatto e del passo. Il primo ramo valido conserva la priorità. Per un ordine da 750 euro pagato, `assegnaVenditore` vale `true`. Per 100 euro si segue **Altrimenti**. Le azioni in coda devono ricevere una copia minima dei valori necessari al rendering. [Decisione](../apps/web/src/features/automations/components/decision-panel.tsx) · [Rendering delle email](../apps/core/src/email/pipeline.ts)

[Indice del progetto](README.md)
