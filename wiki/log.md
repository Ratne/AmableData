# Registro del progetto

## 2026-12-20 - Implementazione locale Venditori e Task

- **Cosa:** implementati T01–T27 nel CRM: ingressi e assegnazioni, vista venditore, task e popup, chiamate manuali, prenotazioni con host delegato, conversione al primo pagamento, email e risposte, audio privato, analisi e configurazione per ruolo.
- **Perché:** realizzare il processo di vendita definito con l’utente mantenendo un solo titolare per contatto e permessi coerenti per venditore, responsabile e admin.
- **File:** `PLAN_VENDITORI_TASK/`, `apps/core/src/crm/sales*`, `apps/core/src/email/sales-replies.ts`, `apps/web/src/features/crm/`, `packages/api-types/src/crm/sales-workspace.ts`, migrazioni tenant `0048`–`0065`, `wiki/`.
- **Verifica:** `pnpm test` 465 file/4.533 test; `pnpm typecheck` 27 progetti; `pnpm build` web/core/edge; `pnpm check:names` 2.645 file; Prettier sui file supportati modificati e nuovi; `git diff --check`; browser smoke Chromium su popup, navigazione, contatto, cambio fase, telefonata manuale, impostazioni e analisi, desktop 1440 px e mobile 375 px senza errori.
- **Revisione:** corretti in red-green replay HTTP singolo e in lotto dopo rimozione del responsabile. Le route usano le chiavi di dominio e ricontrollano lo scope; la revisione indipendente conferma l’evidenza senza rilievi Critical o Important. Aggiornate le note OpenAPI sull’eccezione e i conteggi finali.
- **Aperto:** `check:dead` segnala 32 export e 9 tipi inutilizzati in moduli preesistenti fuori dal codice sales. Email Routing Cloudflare, canali SMS/WhatsApp e policy audio richiedono configurazione per installazione. Nessun deploy, migrazione remota, invio reale o cambio DNS eseguito.
