# Chi può agire

| Azione | Owner e Admin | Marketing |
|---|---|---|
| Redigere il codice, eseguire una prova e pubblicare | Sì | Sì |
| Usare pacchetti e destinazioni autorizzati | Sì | Sì |
| Installare pacchetti, gestire credenziali, revocare e impostare limiti | Sì | Sola lettura delle risorse disponibili |

L’accesso ordinario alle automazioni passa dalle capacità del tenant. Le operazioni privilegiate del runtime richiedono un’identità e una sessione verificate sul server. L’applicazione delle regole riguarda anche copie, aggiornamenti concorrenti e versioni sospese che possono riprendere durante una pubblicazione. [Matrice ruoli](../packages/core/src/permissions.ts) · [Route](../apps/core/src/automation/api/routes.ts)

[Indice del progetto](README.md)
