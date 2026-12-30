import type { Locale } from '@amable/i18n/locale';
import { CHECKOUT_BOOTSTRAP_MESSAGES } from './widget/bootstrap-strings';

/** Visitor-facing strings of the checkout widget, the offer block and the hosted pages. */
export interface CheckoutStrings {
  contactTitle: string;
  billingTitle: string;
  billingPrivate: string;
  billingBusiness: string;
  billingCompany: string;
  billingTaxCode: string;
  billingVatNumber: string;
  billingVatCountry: string;
  billingFiscalId: string;
  billingDelivery: string;
  billingPec: string;
  billingSdi: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  company: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  postalCode: string;
  region: string;
  country: string;
  detailsTitle: string;
  paymentTitle: string;
  summaryTitle: string;
  chooseOne: string;
  chooseAny: string;
  pickAtLeastOne: string;
  quantity: string;
  subtotal: string;
  discount: string;
  tax: string;
  taxIncludedHint: string;
  total: string;
  dueToday: string;
  setupFee: string;
  trial: string;
  then: string;
  every: Record<'day' | 'week' | 'month' | 'year', [string, string]>;
  discountedRenewals: string;
  discountedForever: string;
  promoPlaceholder: string;
  promoApply: string;
  promoRemove: string;
  promoApplied: string;
  pay: string;
  start: string;
  paying: string;
  terms: string;
  termsRequired: string;
  bumpAdd: string;
  success: string;
  orderNumber: string;
  genericError: string;
  networkError: string;
  notFound: string;
  loadError: string;
  loading: string;
  domainNotAllowed: string;
  stripeMissing: string;
  previewNotice: string;
  fixErrors: string;
  paymentFailed: string;
  processing: string;
  offerAccept: string;
  offerDecline: string;
  offerProcessing: string;
  offerExpired: string;
  oneClickNote: string;
  redirecting: string;
  methodCard: string;
  methodBankTransfer: string;
  bankTransferNote: string;
  placeOrder: string;
  bankPending: string;
  bankHolder: string;
  bankIban: string;
  bankBic: string;
  bankName: string;
  bankReference: string;
  bankAmount: string;
  bankEmailNote: string;
  offerBankNote: string;
  redirectNote: string;
  copy: string;
  copied: string;
  summarySubject: string;
  summaryIntro: string;
  summaryOrders: string;
  summaryOutro: string;
  stepContinue: string;
  stepBack: string;
  yes: string;
  quantityLess: string;
  quantityMore: string;
  seatsLeft: string;
  oneSeatLeft: string;
  soldOut: string;
  allSoldOut: string;
  notEnoughSeats: string;
  onSaleFrom: string;
  salesOpenOn: string;
  salesClosed: string;
  holdNote: string;
  testNotice: string;
  participantsTitle: string;
  participantNumber: string;
  purchaseTitle: string;
  purchaseStatus: Record<'paid' | 'pending' | 'processing' | 'cancelled' | 'refunded', string>;
  confirmationSubject: string;
  confirmationIntro: string;
}

const en: CheckoutStrings = {
  contactTitle: 'Your details',
  billingTitle: 'Billing details',
  billingPrivate: 'Private customer',
  billingBusiness: 'Company or professional',
  billingCompany: 'Company or professional name',
  billingTaxCode: 'Tax code',
  billingVatNumber: 'VAT number',
  billingVatCountry: 'Country of VAT number',
  billingFiscalId: 'Business tax ID',
  billingDelivery: 'Electronic invoice recipient',
  billingPec: 'PEC email',
  billingSdi: 'Recipient code',
  email: 'Email',
  firstName: 'First name',
  lastName: 'Last name',
  phone: 'Phone',
  company: 'Company',
  addressLine1: 'Address',
  addressLine2: 'Apartment, suite (optional)',
  city: 'City',
  postalCode: 'Postal code',
  region: 'Province / State',
  country: 'Country',
  detailsTitle: 'Additional information',
  paymentTitle: 'Payment',
  summaryTitle: 'Order summary',
  chooseOne: 'Choose an option',
  chooseAny: 'Choose what to buy',
  pickAtLeastOne: 'Pick at least one item.',
  quantity: 'Qty',
  subtotal: 'Subtotal',
  discount: 'Discount',
  tax: 'Tax',
  taxIncludedHint: 'Prices include VAT where applicable.',
  total: 'Total',
  dueToday: 'Due today',
  setupFee: 'Setup fee',
  trial: '{n}-day free trial',
  then: 'then {amount} {every}',
  every: {
    day: ['every day', 'every {n} days'],
    week: ['every week', 'every {n} weeks'],
    month: ['every month', 'every {n} months'],
    year: ['every year', 'every {n} years'],
  },
  discountedRenewals: '{amount} for the next {n} renewals',
  discountedForever: 'discount applies to every renewal',
  promoPlaceholder: 'Discount code',
  promoApply: 'Apply',
  promoRemove: 'Remove',
  promoApplied: 'Code {code} applied',
  pay: 'Pay {amount}',
  start: 'Start subscription',
  paying: 'Processing…',
  terms: 'I accept the terms and conditions',
  termsRequired: 'Please accept the terms to continue.',
  bumpAdd: 'Yes, add it to my order',
  success: 'Thank you! Your payment was received.',
  orderNumber: 'Order {number}',
  genericError: 'Something went wrong. Please try again.',
  networkError: 'Network error. Please check your connection and try again.',
  notFound: 'This checkout is not available.',
  loadError: 'The checkout could not be loaded.',
  loading: CHECKOUT_BOOTSTRAP_MESSAGES.en.loading,
  domainNotAllowed: 'This checkout cannot be used on this website.',
  stripeMissing: 'Payments are not configured yet.',
  previewNotice: 'Preview — payments are disabled.',
  fixErrors: 'Please check the highlighted fields.',
  paymentFailed: 'The payment did not go through. Please try another method.',
  processing: 'Your payment is being processed. You will receive a confirmation shortly.',
  offerAccept: 'Yes, add it — {amount}',
  offerDecline: 'No thanks',
  offerProcessing: 'Adding to your order…',
  offerExpired: 'This offer is no longer available.',
  oneClickNote: 'Charged to the payment method you just used. No need to enter it again.',
  redirecting: 'Redirecting…',
  methodCard: 'Card',
  methodBankTransfer: 'Bank transfer',
  bankTransferNote:
    'You will get the bank details after placing the order. It is shipped once the transfer arrives.',
  placeOrder: 'Place order — {amount}',
  bankPending: 'Thank you! Your order is placed: complete it with a bank transfer.',
  bankHolder: 'Account holder',
  bankIban: 'IBAN',
  bankBic: 'BIC / SWIFT',
  bankName: 'Bank',
  bankReference: 'Payment reference',
  bankAmount: 'Amount',
  bankEmailNote: 'We also sent these details to your email.',
  offerBankNote: 'Nothing is charged now: it is added to the bank transfer to make.',
  redirectNote: 'You will complete the payment on Stripe.',
  copy: 'Copy',
  copied: 'Copied',
  summarySubject: 'Bank transfer details for order {reference}',
  summaryIntro:
    'Thank you for your order. To complete it, please make a bank transfer with these details.',
  summaryOrders: 'Orders',
  summaryOutro: 'The order is confirmed as soon as the transfer arrives.',
  stepContinue: 'Continue',
  stepBack: '‹ Back to your details',
  yes: 'Yes',
  quantityLess: 'Decrease quantity',
  quantityMore: 'Increase quantity',
  seatsLeft: '{n} seats left',
  oneSeatLeft: '1 seat left',
  soldOut: 'Sold out',
  allSoldOut: 'Everything is sold out',
  notEnoughSeats: 'There are not enough seats left for this quantity.',
  onSaleFrom: 'On sale from {date}',
  salesOpenOn: 'Sales open on {date}',
  salesClosed: 'Sales are closed',
  holdNote:
    'Once you press Pay, the seats are yours for {n} minutes. After that they go back on sale.',
  testNotice:
    'Test mode: nothing is charged and nothing is saved. Pay with card 4242 4242 4242 4242.',
  participantsTitle: 'Participants',
  participantNumber: 'Participant {n}',
  purchaseTitle: 'Your purchase',
  purchaseStatus: {
    paid: 'Payment received',
    pending: 'Waiting for the bank transfer',
    processing: 'Payment in progress',
    cancelled: 'Order cancelled',
    refunded: 'Order refunded',
  },
  confirmationSubject: 'Order {reference} confirmed',
  confirmationIntro: 'Thank you! We received your payment. Here are the details of your purchase.',
};

const it: CheckoutStrings = {
  contactTitle: 'I tuoi dati',
  billingTitle: 'Dati di fatturazione',
  billingPrivate: 'Privato',
  billingBusiness: 'Azienda o professionista',
  billingCompany: 'Ragione sociale o nome del professionista',
  billingTaxCode: 'Codice fiscale',
  billingVatNumber: 'Partita IVA',
  billingVatCountry: 'Paese della partita IVA',
  billingFiscalId: 'Identificativo fiscale aziendale',
  billingDelivery: 'Recapito fattura elettronica',
  billingPec: 'PEC',
  billingSdi: 'Codice destinatario',
  email: 'Email',
  firstName: 'Nome',
  lastName: 'Cognome',
  phone: 'Telefono',
  company: 'Azienda',
  addressLine1: 'Indirizzo',
  addressLine2: 'Interno, scala (facoltativo)',
  city: 'Città',
  postalCode: 'CAP',
  region: 'Provincia',
  country: 'Paese',
  detailsTitle: 'Informazioni aggiuntive',
  paymentTitle: 'Pagamento',
  summaryTitle: 'Riepilogo ordine',
  chooseOne: 'Scegli un’opzione',
  chooseAny: 'Scegli cosa acquistare',
  pickAtLeastOne: 'Seleziona almeno un prodotto.',
  quantity: 'Q.tà',
  subtotal: 'Subtotale',
  discount: 'Sconto',
  tax: 'IVA',
  taxIncludedHint: 'Prezzi IVA inclusa, se applicabile.',
  total: 'Totale',
  dueToday: 'Da pagare oggi',
  setupFee: 'Costo di attivazione',
  trial: 'Prova gratuita di {n} giorni',
  then: 'poi {amount} {every}',
  every: {
    day: ['al giorno', 'ogni {n} giorni'],
    week: ['a settimana', 'ogni {n} settimane'],
    month: ['al mese', 'ogni {n} mesi'],
    year: ['all’anno', 'ogni {n} anni'],
  },
  discountedRenewals: '{amount} per i prossimi {n} rinnovi',
  discountedForever: 'lo sconto vale su ogni rinnovo',
  promoPlaceholder: 'Codice sconto',
  promoApply: 'Applica',
  promoRemove: 'Rimuovi',
  promoApplied: 'Codice {code} applicato',
  pay: 'Paga {amount}',
  start: 'Attiva abbonamento',
  paying: 'Elaborazione…',
  terms: 'Accetto i termini e le condizioni',
  termsRequired: 'Accetta i termini per continuare.',
  bumpAdd: 'Sì, aggiungilo al mio ordine',
  success: 'Grazie! Abbiamo ricevuto il tuo pagamento.',
  orderNumber: 'Ordine {number}',
  genericError: 'Si è verificato un errore. Riprova.',
  networkError: 'Errore di rete. Controlla la connessione e riprova.',
  notFound: 'Questo checkout non è disponibile.',
  loadError: 'Impossibile caricare il checkout.',
  loading: CHECKOUT_BOOTSTRAP_MESSAGES.it.loading,
  domainNotAllowed: 'Questo checkout non può essere usato su questo sito.',
  stripeMissing: 'I pagamenti non sono ancora configurati.',
  previewNotice: 'Anteprima — i pagamenti sono disattivati.',
  fixErrors: 'Controlla i campi evidenziati.',
  paymentFailed: 'Il pagamento non è andato a buon fine. Prova un altro metodo.',
  processing: 'Il pagamento è in elaborazione. Riceverai a breve una conferma.',
  offerAccept: 'Sì, aggiungilo — {amount}',
  offerDecline: 'No, grazie',
  offerProcessing: 'Aggiunta all’ordine…',
  offerExpired: 'Questa offerta non è più disponibile.',
  oneClickNote: 'Addebitato sul metodo di pagamento appena usato, senza reinserirlo.',
  redirecting: 'Reindirizzamento…',
  methodCard: 'Carta',
  methodBankTransfer: 'Bonifico bancario',
  bankTransferNote:
    'Riceverai le coordinate bancarie dopo aver confermato l’ordine. L’ordine viene evaso all’arrivo del bonifico.',
  placeOrder: 'Conferma ordine — {amount}',
  bankPending: 'Grazie! Il tuo ordine è confermato: completalo con un bonifico.',
  bankHolder: 'Intestatario',
  bankIban: 'IBAN',
  bankBic: 'BIC / SWIFT',
  bankName: 'Banca',
  bankReference: 'Causale',
  bankAmount: 'Importo',
  bankEmailNote: 'Ti abbiamo inviato queste coordinate anche via email.',
  offerBankNote: 'Nessun addebito ora: viene aggiunto al bonifico da effettuare.',
  redirectNote: 'Completerai il pagamento su Stripe.',
  copy: 'Copia',
  copied: 'Copiato',
  summarySubject: 'Coordinate per il bonifico dell’ordine {reference}',
  summaryIntro:
    'Grazie per il tuo ordine. Per completarlo effettua un bonifico con queste coordinate.',
  summaryOrders: 'Ordini',
  summaryOutro: 'L’ordine viene confermato appena riceviamo il bonifico.',
  stepContinue: 'Continua',
  stepBack: '‹ Torna ai tuoi dati',
  yes: 'Sì',
  quantityLess: 'Diminuisci quantità',
  quantityMore: 'Aumenta quantità',
  seatsLeft: 'Restano {n} posti',
  oneSeatLeft: 'Resta 1 posto',
  soldOut: 'Esaurito',
  allSoldOut: 'Tutto esaurito',
  notEnoughSeats: 'Non ci sono abbastanza posti per questa quantità.',
  onSaleFrom: 'In vendita dal {date}',
  salesOpenOn: 'Le vendite aprono il {date}',
  salesClosed: 'Le vendite sono chiuse',
  holdNote: 'Premendo Paga i posti restano tuoi per {n} minuti. Scaduti, tornano disponibili.',
  testNotice:
    'Modalità prova: nessun addebito e nessun dato salvato. Paga con la carta 4242 4242 4242 4242.',
  participantsTitle: 'Partecipanti',
  participantNumber: 'Partecipante {n}',
  purchaseTitle: 'Il tuo acquisto',
  purchaseStatus: {
    paid: 'Pagamento ricevuto',
    pending: 'In attesa del bonifico',
    processing: 'Pagamento in corso',
    cancelled: 'Ordine annullato',
    refunded: 'Ordine rimborsato',
  },
  confirmationSubject: 'Ordine {reference} confermato',
  confirmationIntro: 'Grazie! Abbiamo ricevuto il tuo pagamento. Ecco i dettagli del tuo acquisto.',
};

const es: CheckoutStrings = {
  contactTitle: 'Tus datos',
  billingTitle: 'Datos de facturación',
  billingPrivate: 'Particular',
  billingBusiness: 'Empresa o profesional',
  billingCompany: 'Nombre de empresa o profesional',
  billingTaxCode: 'Código fiscal',
  billingVatNumber: 'Número de IVA',
  billingVatCountry: 'País del número de IVA',
  billingFiscalId: 'Identificación fiscal de empresa',
  billingDelivery: 'Destino de factura electrónica',
  billingPec: 'Correo PEC',
  billingSdi: 'Código de destinatario',
  email: 'Correo electrónico',
  firstName: 'Nombre',
  lastName: 'Apellidos',
  phone: 'Teléfono',
  company: 'Empresa',
  addressLine1: 'Dirección',
  addressLine2: 'Piso, apartamento (opcional)',
  city: 'Ciudad',
  postalCode: 'Código postal',
  region: 'Provincia / Estado',
  country: 'País',
  detailsTitle: 'Información adicional',
  paymentTitle: 'Pago',
  summaryTitle: 'Resumen del pedido',
  chooseOne: 'Elige una opción',
  chooseAny: 'Elige qué quieres comprar',
  pickAtLeastOne: 'Elige al menos un artículo.',
  quantity: 'Cant.',
  subtotal: 'Subtotal',
  discount: 'Descuento',
  tax: 'Impuestos',
  taxIncludedHint: 'Precios con impuestos incluidos cuando corresponda.',
  total: 'Total',
  dueToday: 'A pagar hoy',
  setupFee: 'Cargo de activación',
  trial: 'Prueba gratis de {n} días',
  then: 'después, {amount} {every}',
  every: {
    day: ['al día', 'cada {n} días'],
    week: ['a la semana', 'cada {n} semanas'],
    month: ['al mes', 'cada {n} meses'],
    year: ['al año', 'cada {n} años'],
  },
  discountedRenewals: '{amount} en las próximas {n} renovaciones',
  discountedForever: 'el descuento se aplica a todas las renovaciones',
  promoPlaceholder: 'Código de descuento',
  promoApply: 'Aplicar',
  promoRemove: 'Quitar',
  promoApplied: 'Código {code} aplicado',
  pay: 'Pagar {amount}',
  start: 'Iniciar suscripción',
  paying: 'Procesando…',
  terms: 'Acepto los términos y condiciones',
  termsRequired: 'Acepta los términos para continuar.',
  bumpAdd: 'Sí, quiero añadirlo a mi pedido',
  success: '¡Gracias! Hemos recibido tu pago.',
  orderNumber: 'Pedido {number}',
  genericError: 'Algo salió mal. Inténtalo de nuevo.',
  networkError: 'Error de red. Revisa tu conexión e inténtalo de nuevo.',
  notFound: 'Esta página de pago no está disponible.',
  loadError: 'No se pudo cargar la página de pago.',
  loading: CHECKOUT_BOOTSTRAP_MESSAGES.es.loading,
  domainNotAllowed: 'No se puede finalizar la compra en este sitio web.',
  stripeMissing: 'Los pagos aún no están configurados.',
  previewNotice: 'Vista previa — los pagos están desactivados.',
  fixErrors: 'Revisa los campos marcados.',
  paymentFailed: 'No se pudo completar el pago. Prueba con otro método.',
  processing: 'Tu pago se está procesando. Recibirás una confirmación en breve.',
  offerAccept: 'Sí, añadir — {amount}',
  offerDecline: 'No, gracias',
  offerProcessing: 'Añadiendo a tu pedido…',
  offerExpired: 'Esta oferta ya no está disponible.',
  oneClickNote:
    'Se cobra con el método de pago que acabas de usar. No hace falta volver a introducirlo.',
  redirecting: 'Redirigiendo…',
  methodCard: 'Tarjeta',
  methodBankTransfer: 'Transferencia bancaria',
  bankTransferNote:
    'Recibirás los datos bancarios después de realizar el pedido. El pedido se envía cuando llega la transferencia.',
  placeOrder: 'Realizar pedido — {amount}',
  bankPending: '¡Gracias! Hemos recibido tu pedido: complétalo con una transferencia bancaria.',
  bankHolder: 'Titular de la cuenta',
  bankIban: 'IBAN',
  bankBic: 'BIC / SWIFT',
  bankName: 'Banco',
  bankReference: 'Concepto del pago',
  bankAmount: 'Importe',
  bankEmailNote: 'También enviamos estos datos a tu correo.',
  offerBankNote: 'No se cobra nada ahora: se suma a la transferencia bancaria pendiente.',
  redirectNote: 'Completarás el pago en Stripe.',
  copy: 'Copiar',
  copied: 'Copiado',
  summarySubject: 'Datos para la transferencia del pedido {reference}',
  summaryIntro:
    'Gracias por tu pedido. Para completarlo, haz una transferencia bancaria con estos datos.',
  summaryOrders: 'Pedidos',
  summaryOutro: 'El pedido se confirma en cuanto llega la transferencia.',
  stepContinue: 'Continuar',
  stepBack: '‹ Volver a tus datos',
  yes: 'Sí',
  quantityLess: 'Reducir cantidad',
  quantityMore: 'Aumentar cantidad',
  seatsLeft: 'Quedan {n} plazas',
  oneSeatLeft: 'Queda 1 plaza',
  soldOut: 'Agotado',
  allSoldOut: 'Todo está agotado',
  notEnoughSeats: 'No quedan plazas suficientes para esta cantidad.',
  onSaleFrom: 'A la venta desde el {date}',
  salesOpenOn: 'Las ventas abren el {date}',
  salesClosed: 'Las ventas están cerradas',
  holdNote:
    'Al pulsar Pagar, las plazas son tuyas durante {n} minutos. Después vuelven a estar disponibles.',
  testNotice:
    'Modo de prueba: no se cobra ni se guarda nada. Paga con la tarjeta 4242 4242 4242 4242.',
  participantsTitle: 'Participantes',
  participantNumber: 'Participante {n}',
  purchaseTitle: 'Tu compra',
  purchaseStatus: {
    paid: 'Pago recibido',
    pending: 'A la espera de la transferencia',
    processing: 'Pago en curso',
    cancelled: 'Pedido cancelado',
    refunded: 'Pedido reembolsado',
  },
  confirmationSubject: 'Pedido {reference} confirmado',
  confirmationIntro: '¡Gracias! Hemos recibido tu pago. Estos son los detalles de tu compra.',
};

export type CheckoutLocale = Locale;

export const CHECKOUT_STRINGS: Readonly<Record<CheckoutLocale, CheckoutStrings>> = { en, it, es };
export const DEFAULT_CHECKOUT_STRINGS = en;

export { resolvePublicLocale as resolveCheckoutLocale } from '@amable/i18n/locale';

export { everyLabel, fill, formatMoney } from './widget/format';
