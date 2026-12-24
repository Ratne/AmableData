# Come autorizzare una chiamata esterna

L’admin associa a ciascuna destinazione un URL HTTPS, metodi, parametri ammessi, limiti e una eventuale credenziale. Gli autori possono richiamare una delle destinazioni approvate dal passo, anche per leggere e scrivere. Il server inietta la credenziale appena prima dell’invio. [Client HTTP condiviso](../packages/auth/src/security/ssrf.ts)

Per ogni operazione, controllare destinazione e stato della posizione subito prima dell’invio. Applicare allowlist e limiti anche alla risposta. Le prove nell’editor usano risposte simulate legate a metodo e URL.

| Evento | Comportamento richiesto |
|---|---|
| Due tentativi simultanei con la stessa operazione | Uno solo acquisisce la richiesta |
| Risposta già registrata | Riutilizzare la risposta compatibile con la stessa richiesta |
| Esito incerto con garanzia di idempotenza | Riprovare entro la finestra del provider con la stessa chiave |
| Esito incerto senza garanzia | Sospendere la posizione fino a riconciliazione verificata |
| Ripristino del motore | Riesaminare gli effetti esterni prima di riprendere |

[Indice del progetto](README.md)
