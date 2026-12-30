# Changelog

## 0.2.1

- Corregge l'errore 502 durante la verifica del token su Cloudflare Workers.
- Mantiene disponibili le valute a tre lettere, incluso EUR, anche quando il catalogo contiene codici brevi come SR.
- Blocca i reindirizzamenti delle chiamate a Fatture in Cloud, VIES e PDF. Se la creazione o l'invio allo SdI restituisce un reindirizzamento, l'esito resta da verificare.

## 0.2.0

- Emette una fattura per ogni incasso positivo e non emette documenti per importi a zero.
- Gestisce regole IVA configurabili, verifica VIES, note di credito dopo rimborsi riusciti e copie PDF private nell'ordine.
- Consente l'invio automatico allo SdI, disattivato inizialmente, senza bloccarlo se la copia PDF non è disponibile.
- Richiede amabledata 2026.12.33 o successivo e il consenso alla lettura degli ordini.

## 0.1.0

- Prima versione per il Marketplace AmableData con Worker e D1.
- Collegamento tramite token manuale, scelta dell'azienda, sostituzione e disconnessione.
- Configurazione di metodi, conti di incasso, IVA e modello in italiano, inglese e spagnolo.
- Nessuna emissione o trasmissione di documenti.
