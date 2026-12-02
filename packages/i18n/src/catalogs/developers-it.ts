import type { DevelopersMessageKey } from './developers-en';

/** Italian strings of API keys, webhooks, API reference and domain wizard — must cover every key of developers-en. */
export const developersIt: Readonly<Record<DevelopersMessageKey, string>> = {
  'nav.apiDocs': 'Riferimento API',
  'dev.noAccess': 'Non hai accesso a questa pagina.',
  'dev.done': 'Fatto',
  'dev.close': 'Chiudi',
  'dev.never': 'Mai',
  'dev.stepUp.title': 'Conferma la tua identità',
  'dev.stepUp.body': 'Questa azione richiede di nuovo il secondo fattore.',

  'dev.apiKeys.title': 'Chiavi API',
  'dev.apiKeys.intro':
    "Le chiavi API autenticano le integrazioni sulla REST API con un header Bearer. Una chiave funziona solo entro i suoi permessi e il ruolo attuale di chi l'ha creata; è salvata come hash e mostrata una sola volta.",
  'dev.apiKeys.new': 'Nuova chiave API',
  'dev.apiKeys.create': 'Crea chiave',
  'dev.apiKeys.listTitle': 'Chiavi',
  'dev.apiKeys.empty': 'Nessuna chiave API.',
  'dev.apiKeys.name': 'Nome',
  'dev.apiKeys.namePlaceholder': 'es. Sincronizzazione sito',
  'dev.apiKeys.key': 'Chiave',
  'dev.apiKeys.scopes': 'Permessi',
  'dev.apiKeys.scopeCount': '{count} permessi',
  'dev.apiKeys.created': 'Creata',
  'dev.apiKeys.lastUsed': 'Ultimo uso',
  'dev.apiKeys.revoke': 'Revoca',
  'dev.apiKeys.revoked': 'Chiave API revocata',
  'dev.apiKeys.revokedPill': 'Revocata',
  'dev.apiKeys.confirmRevoke':
    'Revocare "{name}"? Le integrazioni che la usano smettono subito di funzionare.',
  'dev.apiKeys.preset.read': 'Solo lettura',
  'dev.apiKeys.preset.full': 'Tutto ciò che il mio ruolo consente',
  'dev.apiKeys.preset.custom': 'Personalizzati',
  'dev.apiKeys.scopeHint': 'Puoi concedere solo permessi che hai anche tu.',
  'dev.apiKeys.createdTitle': 'Chiave "{name}" creata',
  'dev.apiKeys.createdHint': 'Copiala adesso: non verrà più mostrata.',

  'dev.webhooks.title': 'Webhook',
  'dev.webhooks.intro':
    'I webhook inviano un evento JSON firmato al tuo endpoint ogni volta che succede qualcosa nello spazio di lavoro. Le consegne fallite vengono ritentate con backoff per circa un giorno; un endpoint che fallisce di continuo viene disattivato in automatico.',
  'dev.webhooks.new': 'Aggiungi endpoint',
  'dev.webhooks.create': 'Aggiungi endpoint',
  'dev.webhooks.empty': 'Nessun endpoint.',
  'dev.webhooks.url': "URL dell'endpoint",
  'dev.webhooks.description': 'Descrizione',
  'dev.webhooks.events': 'Eventi',
  'dev.webhooks.allEvents': 'Tutti gli eventi',
  'dev.webhooks.secret': 'Segreto di firma',
  'dev.webhooks.createdTitle': 'Endpoint aggiunto — segreto di firma',
  'dev.webhooks.newSecret': 'Nuovo segreto di firma',
  'dev.webhooks.secretHint':
    "Salvalo nel ricevitore per verificare l'header Amable-Signature. Non verrà più mostrato.",
  'dev.webhooks.endpoint.active': 'Attivo',
  'dev.webhooks.endpoint.disabled': 'Disattivato',
  'dev.webhooks.autoDisabled':
    'Disattivato in automatico dopo {count} tentativi falliti di fila. Correggi il ricevitore e riattivalo.',
  'dev.webhooks.sendTest': 'Invia test',
  'dev.webhooks.testSent': 'Consegna di test inviata',
  'dev.webhooks.rotate': 'Ruota segreto',
  'dev.webhooks.enable': 'Attiva',
  'dev.webhooks.disable': 'Disattiva',
  'dev.webhooks.deleted': 'Endpoint eliminato',
  'dev.webhooks.confirmDelete': 'Eliminare questo endpoint e il suo registro consegne?',
  'dev.webhooks.lastSuccess': 'Ultimo successo: {at}',
  'dev.webhooks.log': 'Registro consegne',
  'dev.webhooks.filterAll': 'Tutte',
  'dev.webhooks.noDeliveries': 'Nessuna consegna.',
  'dev.webhooks.when': 'Quando',
  'dev.webhooks.event': 'Evento',
  'dev.webhooks.result': 'Esito',
  'dev.webhooks.attemptsCol': 'Tentativi',
  'dev.webhooks.attempts': '{count} tentativi',
  'dev.webhooks.details': 'Dettagli',
  'dev.webhooks.nextAttempt': 'Prossimo tentativo {at}',
  'dev.webhooks.payload': 'Corpo',
  'dev.webhooks.response': 'Risposta',
  'dev.webhooks.replay': 'Reinvia',
  'dev.webhooks.replayed': 'Consegna reinviata',
  'dev.webhooks.status.pending': 'In attesa',
  'dev.webhooks.status.retrying': 'In riprova',
  'dev.webhooks.status.succeeded': 'Consegnata',
  'dev.webhooks.status.failed': 'Fallita',
  'dev.webhooks.verifyTitle': 'Verifica delle firme',
  'dev.webhooks.verifyBody':
    'Ogni richiesta porta Amable-Signature: t=<secondi unix>,v1=<HMAC-SHA256 esadecimale di "<t>.<corpo grezzo>">. Rifiuta le richieste più vecchie di 5 minuti e usa Amable-Event-Id per ignorare i duplicati.',

  'dev.docs.title': 'Riferimento API',
  'dev.docs.open': 'Riferimento API',
  'dev.docs.search': 'Cerca endpoint',
  'dev.docs.overview': 'Panoramica',
  'dev.docs.parameters': 'Parametri',
  'dev.docs.body': 'Corpo della richiesta',
  'dev.docs.responses': 'Risposte',
  'dev.docs.required': 'obbligatorio',
  'dev.docs.variant': 'Variante {n}',
  'dev.docs.noResults': 'Nessun endpoint corrisponde.',
  'dev.docs.more': 'Scegli una sezione a sinistra per vedere gli altri {count} endpoint.',
  'dev.docs.download': 'Documento OpenAPI 3.1:',

  'dev.domains.title': 'Domini',
  'dev.domains.connect': 'Collega un dominio',
  'dev.domains.automation.cloudflare':
    'Le modifiche DNS vengono applicate in automatico sulla tua zona Cloudflare.',
  'dev.domains.automation.fake':
    'Sviluppo locale: le modifiche DNS vanno su una zona simulata (nessuna rete).',
  'dev.domains.automation.manual':
    'Nessun token API Cloudflare configurato: crea i record qui sotto dal tuo provider DNS.',
  'dev.domains.edgeHost': 'Hostname edge: {host}.',
  'dev.domains.kind.sending': 'Dominio di invio',
  'dev.domains.kind.tracking': 'Dominio di tracciamento',
  'dev.domains.kind.app': 'Sito landing e prenotazioni',
  'dev.domains.kindHelp.sending':
    'Necessario prima di inviare qualsiasi email marketing (SPF, DKIM, DMARC).',
  'dev.domains.kindHelp.tracking':
    'Il tuo hostname per i link tracciati di click/aperture e per il tracker web.',
  'dev.domains.kind.shortlink': 'Short link',
  'dev.domains.kindHelp.app':
    'Landing page e pagine di prenotazione sul tuo hostname, o su alcuni percorsi del tuo sito.',
  'dev.domains.kindHelp.shortlink':
    'Hostname dedicato ai link brevi (go.example.com/promo) con QR code e statistiche dei click.',
  'dev.domains.hostname': 'Hostname',
  'dev.domains.paths': 'Percorsi (facoltativi)',
  'dev.domains.pathsHelp':
    "Lascia vuoto per servire l'intero hostname. Con dei percorsi (es. /offerte) solo quei percorsi del sito esistente vanno al worker edge, più /m/* (media), /b/* (prenotazioni) e /health.",
  'dev.domains.add': 'Aggiungi',
  'dev.domains.added': 'Dominio aggiunto',
  'dev.domains.www': 'Voglio anche il www',
  'dev.domains.addWww': 'Aggiungi www',
  'dev.domains.wwwAdded': 'www aggiunto e DNS creati: ora verificalo',
  'dev.domains.wwwAddedManual': 'www aggiunto: crea i record DNS indicati, poi verificalo',
  'dev.domains.wwwFailed':
    '{host} non è stato collegato: riprova da "Aggiungi www" sul dominio',
  'dev.domains.hostnameTaken':
    'Questo hostname è già collegato per una funzione non compatibile, oppure da un altro workspace',
  'dev.domains.empty': 'Nessun dominio collegato.',
  'dev.domains.apply': 'Crea su Cloudflare',
  'dev.domains.reapply': 'Applica di nuovo',
  'dev.domains.dnsChanged.title': 'Aggiorna i DNS di questo dominio',
  'dev.domains.dnsChanged.body':
    "L'invio delle tue email è passato a una nuova infrastruttura, quindi i record DNS di questo dominio sono cambiati (dal {at}). Finché non li pubblichi la consegna delle email può peggiorare.",
  'dev.domains.dnsChanged.stepAuto':
    '1. Premi "{button}": i record qui sotto vengono scritti sulla tua zona Cloudflare.',
  'dev.domains.dnsChanged.stepManual':
    '1. Dal pannello del tuo provider DNS sostituisci i record di questo dominio con quelli qui sotto.',
  'dev.domains.dnsChanged.stepVerify':
    '2. Premi "{button}". Le modifiche DNS possono richiedere qualche minuto: se non riesce, riprova più tardi.',
  'dev.domains.dnsChanged.pill': 'DNS da aggiornare',
  'dev.domains.dnsChanged.bannerTitle': 'Aggiornamento DNS richiesto',
  'dev.domains.dnsChanged.bannerBody':
    "Domini di invio da aggiornare: {count}. Servono nuovi record DNS dopo un cambio dell'infrastruttura email. Segui i passaggi su ogni dominio evidenziato.",
  'dev.domains.dnsApplied': 'Modifiche DNS applicate',
  'dev.domains.verify': 'Verifica',
  'dev.domains.removed': 'Dominio rimosso',
  'dev.domains.confirmRemove': 'Scollegare {host}?',
  'dev.domains.status.pending': 'Non verificato',
  'dev.domains.status.verified': 'Verificato',
  'dev.domains.status.failed': 'Verifica fallita',
  'dev.domains.step.added': 'Aggiunto',
  'dev.domains.step.dns': 'DNS su Cloudflare',
  'dev.domains.step.dnsManual': 'Record DNS creati',
  'dev.domains.step.verified': 'Verificato',
  'dev.domains.help.sending':
    "Crea questi record sulla zona, poi verifica. L'invio resta bloccato finché il dominio non è verificato.",
  'dev.domains.help.tracking':
    "Punta l'hostname al worker edge (CNAME, o dominio personalizzato Workers se automatico), poi verifica.",
  'dev.domains.help.app':
    "Punta l'hostname al worker edge; le landing pubblicate rispondono sul loro percorso.",
  'dev.domains.help.shortlink':
    "Punta l'hostname al worker edge (CNAME, o dominio personalizzato Workers se automatico), poi verifica: ogni percorso risponde con i tuoi short link. Scollegandolo i suoi link vengono eliminati.",
  'dev.domains.help.paths':
    'Queste Workers Routes mandano i percorsi indicati del tuo sito al worker edge.',
  'dev.domains.type': 'Tipo',
  'dev.domains.name': 'Nome',
  'dev.domains.value': 'Valore',
  'dev.domains.routes': 'Workers Routes',
  'dev.domains.zone': 'Zona: {zone}',
  'dev.domains.checked': 'Ultimo controllo: {at}',
  'dev.domains.lastError': 'Ultimo errore: {error}',

  'dev.sending.blockedTitle': "L'invio email è bloccato",
  'dev.sending.blockedBody':
    'Collega e verifica un dominio di invio prima che broadcast ed email delle automazioni possano partire.',
  'dev.sending.overrideTitle': 'Nessun dominio di invio verificato (consentito in sviluppo locale)',
  'dev.sending.overrideBody':
    "In produzione l'invio resta bloccato finché un dominio di invio non è verificato.",
  'dev.sending.connect': 'Configura un dominio di invio',
  'dev.sending.updateDns': 'Aggiorna i DNS dei domini',
};
