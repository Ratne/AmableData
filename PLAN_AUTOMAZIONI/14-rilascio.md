# Controlli di rilascio e ripristino

Preparare il Worker e l’installatore insieme. Configurazioni di sviluppo, pulsante di deploy e self-hosting devono dichiarare gli stessi binding necessari. La preparazione dei pacchetti richiede anche il container dedicato e i permessi appropriati. Un’installazione priva dei prerequisiti deve mostrare lo stato del modulo all’admin. [Configurazione Core](../apps/core/wrangler.jsonc) · [Self-host](../deploy/self-host/core.wrangler.jsonc)

Dopo test e review, verificare gli artefatti della release e ridistribuire su un’installazione autorizzata. Provare calcolo locale, dipendenza npm autorizzata, chiamata simulata e Decisione. Per una chiamata reale utilizzare soltanto un endpoint di collaudo controllato. Monitorare esiti, tempi, sospensioni e risorse consumate.

Per fermare la funzionalità disabilitare il runtime mantenendo un lettore compatibile con i grafi salvati. Verificare il comportamento di `parseGraph` prima di valutare un downgrade. Pubblicare la guida d’uso soltanto per le funzioni verificate sull’installazione distribuita. [Persistenza del grafo](../apps/core/src/automation/store.ts) · [Workflow di release](../.github/workflows/release.yml)

## Pubblicazione sui canali

1. Conservare una copia privata del control plane e un riferimento Git alla versione precedente. Pubblicare l’immagine verificata `docker.io/ratne/amable-automation-packages:1.0.0` e controllarne il digest.
2. Allineare il riferimento `amable` dell’installatore al commit del prodotto. Verificare che la CI del prodotto crei la release e che il workflow dell’installatore completi deploy, health check e pubblicazione degli artefatti Core, Edge e Web.
3. Controllare nel control plane il tag dei canali `dev`, `canary` e `stable`. Su ogni installazione l’admin può passare alla versione distribuita con **Ridistribuisci**, verificare i permessi Cloudflare e attivare JavaScript nelle impostazioni delle automazioni.
4. Controllare su un contatto di prova che la cronologia mostri l’output dello script e il ramo scelto dalla Decisione. In caso di esito incerto di una scrittura, verificare l’esito presso il destinatario prima di autorizzare un nuovo invio.

[Guida pubblica](https://amabledata.com/docs/marketing/javascript-steps) · [Indice del progetto](README.md)
