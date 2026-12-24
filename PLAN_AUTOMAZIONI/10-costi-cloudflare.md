# Stima per un’installazione

Su Workers Paid, Dynamic Workers conta le identità uniche usate ogni giorno. Le prime 1.000 creazioni mensili sono incluse. Ogni creazione oltre la quota costa 0,002 USD. Anche richieste e CPU concorrono alle quote Workers. Un runner stabile usato ogni giorno per un tenant e una versione pesa circa 30 creazioni in un mese di 30 giorni. [Prezzi Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/pricing/) · [Prezzi Workers](https://developers.cloudflare.com/workers/platform/pricing/)

Per 50.000 esecuzioni a 50 ms CPU ciascuna, il runner consuma 2,5 milioni di ms. Esaurite le quote, i soli importi base ipotizzati sono 0,05 USD CPU e 0,015 USD richieste. Aggiungere chiamate RPC, invocazioni del Core, storage, Durable Objects, traffico e build npm in base all’uso. I 50 ms sono un’ipotesi di calcolo. [Prezzi R2](https://developers.cloudflare.com/r2/pricing/) · [Prezzi Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Prezzi Containers](https://developers.cloudflare.com/containers/platform/pricing/)

## Misura del 24/12/2026

Preview remota Cloudflare con lo stesso Dynamic Worker e QuickJS usati dal prodotto. Per ogni scenario il client ha fatto 10 richieste consecutive e ha verificato il risultato di ciascuna. La prima richiesta è riportata a parte. I percentili sulle altre 9 misurano il tempo di risposta completo, inclusi rete e proxy locale di Wrangler.

| Scenario | Risultato | Prima richiesta | p50 | p95 |
|---|---|---:|---:|---:|
| Somma da un input | 42 | 168,2 ms | 26,4 ms | 30,4 ms |
| Somma decimale con il bundle npm decimal.js 10.6.0 | 0,3 | 57,3 ms | 48,6 ms | 53,5 ms |
| Una richiesta RPC con risposta simulata | 42 | 32,2 ms | 28,3 ms | 31,6 ms |

Il campione contiene 30 risposte valide. La CPU fatturata e il costo effettivo si leggono nelle metriche dell’account Cloudflare del cliente. Il gateway aggiunge ricerche DNS per indirizzi IPv4 e IPv6 e conserva in R2 una ricevuta anonima per ogni tentativo di scrittura. [Prezzi Dynamic Workers e metriche account](https://developers.cloudflare.com/dynamic-workers/pricing/) · [Prezzi per operazione R2](https://developers.cloudflare.com/r2/pricing/)

[Indice del progetto](README.md)
