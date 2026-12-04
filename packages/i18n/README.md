# @amable/i18n

Message catalogs of the CRM and the texts of the system emails. English is the
source and the fallback; Italian and Spanish are typed on its keys.

`src/locale.ts` is the only list of languages (`LOCALES`). To add one:

1. Add the code to `LOCALES` and its name to `LOCALE_NAMES`. The typecheck then
   lists the dictionaries that miss it.
2. Add `src/catalogs/<area>-<code>.ts` for every area and `<code>.ts`, then load
   it in `src/client.ts` and `src/index.ts`.
3. Rebuild the public widgets: `pnpm --filter @amable/<forms|booking|checkout|esign> run build`.
4. Run `pnpm typecheck && pnpm test`: `apps/web/test/i18n-catalogs.test.ts` checks
   keys, placeholders and sentences left in English.
