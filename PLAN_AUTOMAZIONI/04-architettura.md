# Componenti e confini di esecuzione

Il Durable Object Engine possiede le posizioni del grafo, le scadenze e gli avanzamenti. Il passo deve acquisire input, versione pubblicata e autorizzazioni prima di consegnare al runtime soltanto i valori selezionati. Ogni arco genera una nuova posizione. [Motore](../apps/core/src/automation/engine.ts) · [Persistenza](../apps/core/src/automation/migrations.ts)

Il progetto prevede un Dynamic Worker con identità stabile per tenant e versione del runner. Quel Worker riceve il sorgente e i bundle come dati e crea una nuova istanza QuickJS WebAssembly a ogni esecuzione. Il solo accesso applicativo concesso al guest è la chiamata HTTP controllata dal server. [API Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/api-reference/) · [QuickJS](https://github.com/justjake/quickjs-emscripten)

Dopo la verifica dello schema, risultato, marcatore di completamento e avanzamento devono essere coerenti anche a seguito di un riavvio. Il simulator del grafo resta predittivo. La prova esplicita del passo usa il runtime isolato con un insieme di risposte HTTP definite dall’utente.

[Indice del progetto](README.md)
