# Come è stato realizzato

Il piano resta come punto di partenza. Qui c'è quello che nel codice è diverso, e perché. Il riferimento aggiornato per chi sviluppa è [docs/videos.md](../docs/videos.md).

## Dati e pipeline

| Piano | Realizzato | Perché |
|---|---|---|
| Coda `video-events` con DLQ | Coda `events-rollup` già esistente, 4 tentativi, errore segnalato se un messaggio si perde | Nessuna nuova risorsa da creare su ogni installazione |
| Email cifrata nella coda | L'identità si risolve subito, in coda va solo l'id del contatto | Nessun dato personale in transito |
| Rilascio in due passi per `kind` | Un solo rilascio | Serve solo a chi torna a una versione precedente: lì i video ancora in coda andrebbero ricaricati, i corsi continuano |
| Azione `/replace` | Si usano le stesse rotte di upload, import e link firmato su un video già pronto | Meno API, stesso risultato: l'embed non cambia, la versione vecchia resta 48 ore |
| Fotogramma scelto con un job nel container | Il fotogramma si cattura nel browser dell'admin e si salva nella libreria media | Nessuna attesa e nessun costo |
| Sottotitoli come file su R2 | Testo WebVTT nel database, SRT convertito | Un'ora di parlato pesa circa 100 KB |
| Id `ve_…` | 21 caratteri casuali senza prefisso | Stesso formato degli altri id casuali |
| Firma con durata 15 minuti | 4 ore, rinnovata dal player 5 minuti prima | Una pausa lunga non interrompe il video |

## Player ed embed

- `/video.js` pesa 82 KB, il motore HLS (372 KB) si scarica solo quando il video parte.
- La variante iframe è `/vd/<workspace>/<id>`. L'immagine del video ha un indirizzo fisso, `/vd/<workspace>/<id>/poster.jpg`.
- CTA, momenti e contenuti della pagina seguono anche l'anteprima silenziosa. Statistiche, automazioni e percentuali partono dal primo ascolto con audio.
- Una CTA per posizione. Saltando in avanti compare solo quella del secondo scelto.
- Chi preferisce meno animazioni vede l'immagine ferma e decide quando partire.
- Un solo video con audio alla volta. Le copie nascoste (popup chiusi) non caricano e non contano.
- Chi sta scrivendo in un modulo o ha il checkout aperto non viene interrotto: fine della finestra, countdown e cambio scheda aspettano.
- Nelle landing del builder gli script dentro una CTA HTML non partono (policy della pagina), salvo widget HTML o codice head nella stessa pagina.
- Se il video manca, il sito non è ammesso o il browser non riesce a mostrarlo, i contenuti con `data-amable-show-at` compaiono comunque: la pagina non resta senza pulsante.

## Identità

Il parametro `avk` non esiste. Il CRM aggiungeva già un token firmato (`_amb_c`) ai link delle email: il player legge quello. Restano il visitatore che il tracker ha collegato con un link email, un modulo o una prenotazione, e il modulo inviato dal player. Un indirizzo solo dichiarato al tracker (`identify`, `?email=`) resta dichiarato anche per i video. `em` e `email` nell'URL sono dichiarati: finiscono in cronologia con “Identità non verificata” e non avviano automazioni, salvo scelta del workspace. Una dichiarazione non blocca il fatto verificato dello stesso giorno.

## MCP

Nessuno strumento con nome dedicato ai video: il server è al limite di 128 strumenti che alcuni client accettano. Gli agenti usano `search_operations` e `call_operation`, con la guida `amable://reference/videos`.

## Ancora da provare sul campo

- Autoplay su un iPhone vero.
- Pagamento completo di una CTA prodotto con le chiavi di prova.
- Percentuale di richieste servite dalla cache e costi R2 con traffico reale.
- Il pilota di 7 giorni previsto in [11-rilascio.md](11-rilascio.md).
