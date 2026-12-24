# Contratti da verificare con lo sviluppo

| Operazione | Dati e controllo |
|---|---|
| Lettura del catalogo | Stato del runtime, versioni autorizzate, destinazioni e stato della configurazione |
| Prova esplicita | Passo in bozza, input selezionati, istante fissato, risposte HTTP di esempio. Esito JSON, errori e log limitati |
| Scrittura amministrativa | Sessione verificata, controllo della revisione, gestione cifrata del segreto |
| Salvataggio e pubblicazione | Riferimenti stabili, tipi attesi, risorse revocabili e policy del tenant |
| Avanzamento | Output per posizione e versione, audit minimo e registri delle operazioni esterne |

Riutilizzare i contratti condivisi del CRM e mantenere compatibili i grafi storici. Documentare le route e le risposte implementate nell’OpenAPI effettivamente generato e correre almeno una prova passando dal normale client autenticato. [Contratti automazioni](../packages/api-types/src/automation/api.ts) · [Client dell’editor](../apps/web/src/features/automations/api/client.ts) · [Riferimento MCP](../apps/core/src/mcp/reference/automations.ts)

[Indice del progetto](README.md)
