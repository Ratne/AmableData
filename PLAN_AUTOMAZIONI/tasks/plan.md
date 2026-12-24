# Ordine di implementazione

Il piano integrale è nel [documento principale](../README.md). Lo stato per singola attività è nella [checklist T01–T44](todo.md).

| Fase | Dipendenza | Verifica del risultato |
|---|---|---|
| A · Fattibilità | Binding Dynamic Workers e pacchetti QuickJS | Prova sul runtime reale, isolamento tra contatti, limiti e confronto dei consumi |
| B · Interfaccia | Percorsi e scelte di prodotto | [Mockup desktop e mobile](../mockup/index.html), prova delle interazioni con dati fittizi |
| C · Risultati | Contratto del grafo e stato Engine | Ramo indipendente, timer, replay e Decisioni sui dati |
| D · HTTP | Risultati e policy del tenant | Destinazione autorizzata, revoca, esito incerto, recupero e migrazione |
| E · Sandbox e npm | A, C e D | Esecuzione vincolata alle risorse approvate e alla versione pubblicata |
| F · Esperienza nel CRM | B, C, D e E | Prova, pubblicazione e uso dell’output dalle UI normali |
| G · Distribuzione | Verifiche di tutte le fasi | CI, installatore, release, collaudo autorizzato e guida aggiornata |

Il sito marketing presenta già i Corsi. L’aggiornamento della guida sulle automazioni dipende dal comportamento verificato in produzione.
