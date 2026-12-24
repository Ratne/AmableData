# Dati e risorse esposti allo script

Il motore chiama il CRM con un attore di sistema. Un’installazione può servire più tenant. I segreti e i binding amministrativi appartengono al Core. Il controllo dei campi accessibili si applica al salvataggio, alla prova e alla pubblicazione. [Porte del motore](../apps/core/src/automation/ports.ts) · [Ambiente Core](../apps/core/src/env.ts)

Nel Dynamic Worker impostare `globalOutbound: null` e passare al guest esclusivamente dati serializzati. Applicare separatamente il limite CPU di piattaforma, il budget di interrupt dell’interprete, il limite dei job asincroni, il limite memoria, la scadenza complessiva e i tetti delle risposte. Su Workers l’orologio può avanzare soltanto in corrispondenza di operazioni I/O, quindi il limite di tempo da solo non interrompe un calcolo continuo. [Egress](https://developers.cloudflare.com/dynamic-workers/usage/egress-control/) · [Limiti](https://developers.cloudflare.com/dynamic-workers/usage/limits/) · [Timer](https://developers.cloudflare.com/workers/runtime-apis/performance/)

Gli audit registrano attore, risorsa, versione, stato e durata. Le eccezioni utente possono contenere dati personali e i template possono incorporare input. Applicare la redazione prima di registrare o trasmettere il messaggio. [Destinazioni degli errori](../apps/core/src/platform/telemetry/config.ts)

[Indice del progetto](README.md)


Il gateway interroga il resolver pubblico di Cloudflare per i record A e AAAA prima dell’invio. Le destinazioni approvate usano HTTPS e il gateway blocca i redirect. [Risoluzione DNS su HTTPS](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/)
