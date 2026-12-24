# Esempi e risultati attesi

### Orario di Roma

```js
const { hour, minute } = time.now('Europe/Rome');
return { ora: hour, minuti: minute, aperto: hour >= 9 && hour < 18 };
```

Fissare l’istante della prova a `2026-03-29T01:00:00Z`. Il risultato atteso è `{"ora":3,"minuti":0,"aperto":false}`. A `2026-03-29T00:59:00Z` il risultato atteso è 01:59. Il fuso usa la zona IANA per includere i cambi d’ora. [Orologio del motore](../apps/core/src/automation/time.ts)

### Importo con versione npm approvata

```js
const Decimal = require('decimal.js');
return { totale: new Decimal(inputData.importo).times('0.8').toFixed(2) };
```

Con `importo` uguale a 750 la proprietà `totale` è il testo `600.00`. Pubblicare la versione della libreria insieme al passo. [Libreria decimal.js](https://github.com/MikeMcl/decimal.js)

### Risposta di un servizio

```js
const r = await fetch('https://crm.example.invalid/verifica', {
  method: 'POST',
  body: JSON.stringify({ email: inputData.email })
});
if (!r.ok) throw new Error('Verifica non riuscita');
const esito = await r.json();
return { valida: esito.valida, motivi: esito.motivi };
```

Nella prova usare la risposta fittizia `{"valida":true,"motivi":["Indirizzo valido"]}`. Il dominio `.invalid` è riservato agli esempi. La Decisione usa il valore booleano di `valida` e può verificare un elemento della lista `motivi`.

[Indice del progetto](README.md)
