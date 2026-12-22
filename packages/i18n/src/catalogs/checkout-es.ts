import type { CheckoutMessageKey } from './checkout-en';

/** Spanish checkout builder strings — must cover every key of checkout-en.ts. */
export const checkoutEs: Readonly<Record<CheckoutMessageKey, string>> = {
  'nav.checkouts': 'Checkouts',

  'checkout.status.draft': 'Borrador',
  'checkout.status.active': 'Activo',
  'checkout.status.archived': 'Archivado',
  'checkout.status.notArchived': 'Borradores y activos',

  'checkout.list.new': 'Nuevo checkout',
  'checkout.list.create': 'Crear checkout',
  'checkout.list.empty':
    'Todavía no hay checkouts. Crea uno para vender productos y planes desde tus landing pages.',
  'checkout.list.nameHint': 'Nombre interno; aparece como origen del pedido.',
  'checkout.list.duplicated': 'Checkout duplicado',
  'checkout.list.content': '{items} artículos · {bumps} bumps · {offers} ofertas',
  'checkout.action.duplicate': 'Duplicar',
  'checkout.action.moveUp': 'Subir',
  'checkout.action.moveDown': 'Bajar',

  'checkout.field.paid': 'Pedidos pagados',
  'checkout.field.revenue': 'Ingresos',
  'checkout.field.content': 'Contenido',
  'checkout.field.updated': 'Actualizado',
  'checkout.field.price': 'Precio',
  'checkout.field.catalogPrice': 'Precio de catálogo: {price}',
  'checkout.field.priceCatalog': 'Precio de catálogo',
  'checkout.field.label': 'Etiqueta',
  'checkout.field.labelHint': 'Si está vacío, se usa el nombre del catálogo.',
  'checkout.field.imageUrl': 'URL de la imagen',

  'checkout.tab.products': 'Productos',
  'checkout.tab.fields': 'Campos',
  'checkout.tab.bumps': 'Bumps',
  'checkout.tab.offers': 'Poscompra',
  'checkout.tab.design': 'Diseño',
  'checkout.tab.settings': 'Configuración',
  'checkout.tab.integrations': 'Integraciones',
  'checkout.integrations.intro':
    'Cada pedido pagado de este checkout (tarjeta, transferencia registrada, ofertas poscompra) se envía desde el servidor a estos píxeles como Purchase, con valor y moneda. Los envíos fallidos se reintentan automáticamente.',
  'checkout.integrations.empty': 'Todavía no hay integraciones.',
  'checkout.integrations.saved': 'Integración guardada',
  'checkout.integrations.deleted': 'Integración eliminada',
  'checkout.integrations.delete': 'Eliminar integración',
  'checkout.integrations.dedupHint':
    'El ID del evento es el ID del pedido: pasa el mismo valor al píxel del navegador para contar la compra una sola vez.',
  'checkout.tabGroup.offer': 'Oferta',
  'checkout.tabGroup.checkout': 'Checkout',

  'checkout.items.addProduct': 'Añadir producto',
  'checkout.items.addPlan': 'Añadir plan',
  'checkout.items.selection': 'Elección del cliente',
  'checkout.items.selection.all': 'Comprar todo',
  'checkout.items.selection.one': 'Elegir uno',
  'checkout.items.selection.all.hint': 'Todos los artículos se compran juntos.',
  'checkout.items.selection.one.hint':
    'El cliente elige un artículo (p. ej. un plan mensual o anual).',
  'checkout.items.allowQuantity': 'Permitir que el cliente cambie las cantidades',
  'checkout.items.empty': 'Añade al menos un producto o un plan.',
  'checkout.items.kind.product': 'Producto',
  'checkout.items.kind.plan': 'Plan',
  'checkout.items.preselected': 'Preseleccionado',
  'checkout.items.selection.any': 'Elegir cuáles',
  'checkout.items.selection.any.hint':
    'El cliente marca los artículos que quiere comprar (uno o varios).',
  'checkout.items.checked': 'Marcado al abrir la página',

  'checkout.discounts.title': 'Descuentos automáticos',
  'checkout.discounts.intro':
    'Descuentos que se aplican solos cuando el carrito contiene los productos indicados, al menos en la cantidad indicada (p. ej. A + B: 10% de descuento; 2 × A + 1 × B: 15% de descuento). Si se cumplen varias reglas, se aplica el descuento mayor.',
  'checkout.discounts.add': 'Añadir descuento',
  'checkout.discounts.defaultLabel': 'Descuento por paquete',
  'checkout.discounts.stackPromo':
    'Los códigos promocionales se suman a los descuentos automáticos (desactivado: un código válido los reemplaza)',
  'checkout.discounts.label': 'Etiqueta',
  'checkout.discounts.labelHint': 'Aparece en el resumen del pedido.',
  'checkout.discounts.kind': 'Descuento',
  'checkout.discounts.kind.percent': 'Porcentaje',
  'checkout.discounts.kind.fixed': 'Importe fijo',
  'checkout.discounts.percent': 'Porcentaje (%)',
  'checkout.discounts.amount': 'Importe',
  'checkout.discounts.scope': 'Se aplica a',
  'checkout.discounts.scope.matching': 'Los productos indicados',
  'checkout.discounts.scope.order': 'Todo el pedido',
  'checkout.discounts.scope.matching.hint':
    'Solo tienen descuento los productos de las condiciones.',
  'checkout.discounts.scope.order.hint':
    'Tienen descuento todos los productos del pedido, incluidos los bumps (nunca los planes de suscripción).',
  'checkout.discounts.conditions': 'Cuando el carrito contiene',
  'checkout.discounts.minQuantity': 'Cantidad mín.',
  'checkout.discounts.addCondition': 'Añadir producto',

  'checkout.bumps.add': 'Añadir bump',
  'checkout.bumps.intro':
    'Los order bumps son productos extra que el cliente añade marcando una casilla, en el propio checkout.',
  'checkout.bumps.defaultTitle': 'Sí, quiero añadirlo a mi pedido',
  'checkout.bumps.title': 'Título',
  'checkout.bumps.skin': 'Estilo',
  'checkout.bumps.skin.classic': 'Clásico',
  'checkout.bumps.skin.highlight': 'Destacado',
  'checkout.bumps.skin.dashed': 'Borde discontinuo',
  'checkout.bumps.skin.minimal': 'Minimalista',
  'checkout.bumps.skin.ribbon': 'Cinta',
  'checkout.bumps.position': 'Posición',
  'checkout.bumps.position.below_items': 'Debajo de los productos',
  'checkout.bumps.position.above_payment': 'Encima del pago',
  'checkout.bumps.position.below_payment': 'Debajo del pago',
  'checkout.bumps.color': 'Color de acento',
  'checkout.bumps.colorHint': 'Si está vacío, se usa el color del checkout.',
  'checkout.bumps.checked': 'Marcado de forma predeterminada',

  'checkout.offers.addUpsell': 'Añadir upsell',
  'checkout.offers.addDownsell': 'Añadir downsell',
  'checkout.offers.intro':
    'Después del pago, el cliente ve estas ofertas de una en una: si acepta, se cobra en la tarjeta guardada con un clic, sin volver a introducirla. Cada respuesta lleva a la siguiente oferta o a la página de agradecimiento.',
  'checkout.offers.first': 'Primera oferta',
  'checkout.offers.firstHint': 'Aparece justo después del pago.',
  'checkout.offers.none': 'Ninguna (ir a la página de agradecimiento)',
  'checkout.offers.window': 'Tiempo para aceptar (minutos)',
  'checkout.offers.windowHint': 'Pasado este tiempo, el enlace de compra con un clic caduca.',
  'checkout.offers.kind': 'Tipo',
  'checkout.offers.kind.upsell': 'Upsell',
  'checkout.offers.kind.downsell': 'Downsell',
  'checkout.offers.itemKind': 'Qué vende',
  'checkout.offers.pageUrl': 'URL de la página de la oferta',
  'checkout.offers.pageUrlHint':
    'Una landing page con el bloque de oferta. Si está vacío, se usa la página de oferta integrada.',
  'checkout.offers.onAccept': 'Si acepta',
  'checkout.offers.onDecline': 'Si rechaza',
  'checkout.offers.thankYou': 'Página de agradecimiento',
  'checkout.offers.defaultUpsell': 'Oferta especial',
  'checkout.offers.defaultDownsell': 'Última oportunidad',

  'checkout.contact.title': 'Datos del cliente',
  'checkout.contact.name': 'Nombre',
  'checkout.contact.phone': 'Teléfono',
  'checkout.contact.company': 'Empresa',
  'checkout.contact.address': 'Dirección de facturación',
  'checkout.contact.mode.required': 'Obligatorio',
  'checkout.contact.mode.optional': 'Opcional',
  'checkout.contact.mode.hidden': 'Oculto',
  'checkout.contact.defaultCountry': 'País predeterminado',
  'checkout.contact.autocomplete': 'Autocompletar la dirección',
  'checkout.contact.emailAlways':
    'El correo electrónico siempre es obligatorio: identifica al contacto en el CRM.',
  'checkout.fields.custom': 'Campos personalizados',
  'checkout.fields.prefillHint':
    'Cada campo se rellena con el parámetro de la URL de la página que tiene el mismo nombre (p. ej. ?email=…). Los parámetros UTM siempre se guardan en el pedido.',

  'checkout.design.layout': 'Distribución',
  'checkout.design.layout.two_columns': 'Dos columnas',
  'checkout.design.layout.one_column': 'Una columna',
  'checkout.design.summaryBackground': 'Fondo del resumen',

  'checkout.settings.purchase': 'Compra',
  'checkout.payments.title': 'Métodos de pago',
  'checkout.payments.card': 'Tarjeta (Stripe)',
  'checkout.payments.bankTransfer': 'Transferencia bancaria',
  'checkout.payments.account': 'Cuenta bancaria',
  'checkout.payments.pickAccount': 'Elige una cuenta bancaria',
  'checkout.payments.bankHint':
    'El pedido queda "Pendiente de pago" y el cliente recibe estos datos bancarios en la página y por correo. Para marcarlo como pagado, registra el pago en el pedido. Los upsells aceptados después de la compra se suman a la misma transferencia.',
  'checkout.payments.noAccounts':
    'Todavía no hay cuentas bancarias: añade una en la configuración de E-commerce.',
  'checkout.payments.plansCardOnly':
    'Las suscripciones se renuevan con una tarjeta guardada: si hay un plan en el carrito, solo se ofrece la tarjeta, y los upsells de planes se omiten para quienes pagan por transferencia.',
  'checkout.payments.methods': 'Métodos de pago de Stripe',
  'checkout.payments.methods.automatic': 'Automáticos',
  'checkout.payments.methods.custom': 'Solo los seleccionados',
  'checkout.payments.methods.automaticHint':
    'Todos los métodos activados en el Dashboard de Stripe que sean compatibles con la moneda y el importe.',
  'checkout.payments.methods.customHint':
    'La tarjeta siempre se ofrece. Los demás aparecen solo si también están activados en el Dashboard de Stripe y son compatibles con la moneda y el importe.',
  'checkout.payments.method.card': 'Tarjeta',
  'checkout.payments.method.link': 'Link (pago rápido)',
  'checkout.payments.method.paypal': 'PayPal',
  'checkout.payments.method.klarna': 'Klarna',
  'checkout.payments.method.bancontact': 'Bancontact',
  'checkout.payments.method.ideal': 'iDEAL',
  'checkout.payments.method.eps': 'EPS',
  'checkout.payments.method.sepa_debit': 'Débito directo SEPA',
  'checkout.payments.method.revolut_pay': 'Revolut Pay',
  'checkout.payments.method.amazon_pay': 'Amazon Pay',
  'checkout.payments.methodsDropped':
    'Con una suscripción u ofertas poscompra, el método de pago se guarda para cobros posteriores. No se ofrecen los que no se pueden guardar: {methods}.',
  'checkout.payments.wallets': 'Apple Pay y Google Pay',
  'checkout.payments.walletsHint':
    'Aparecen en los dispositivos con una tarjeta en la billetera digital, en los dominios registrados en Stripe (se registran solos la primera vez que el checkout se carga en un dominio).',
  'checkout.payments.managedMethods':
    'Stripe Managed Payments está activado: los pagos con tarjeta pasan por Stripe Checkout, que elige los métodos.',
  'checkout.payments.fattureincloud': 'Facturación automática con Fatture in Cloud',
  'checkout.payments.fattureincloudHint':
    'Cada pago positivo genera una factura. Los pedidos gratuitos no generan factura.',
  'checkout.payments.fattureincloudAppRequired':
    'Instala y configura la app Fatture in Cloud antes de activar la facturación.',
  'checkout.payments.fattureincloudManaged':
    'Con Managed Payments activo, este checkout solo acepta transferencia bancaria.',
  'checkout.payments.fattureincloudManagedUnavailable':
    'Para facturar con Managed Payments, configura la transferencia y elimina las suscripciones y ofertas poscompra.',
  'checkout.abandoned.title': 'Carrito abandonado',
  'checkout.abandoned.enabled': 'Guardar el correo en cuanto el cliente lo escribe',
  'checkout.abandoned.delay': 'Abandonado después de',
  'checkout.abandoned.delayHint':
    'Si no hay compra en este tiempo, el contacto se crea o se actualiza y se activa el disparador.',
  'checkout.abandoned.minutes': '{n} minutos',
  'checkout.abandoned.hours': '{n} h',
  'checkout.abandoned.days': '{n} d',
  'checkout.abandoned.hint':
    'Inicia un seguimiento con el disparador de automatización "Carrito abandonado". En el correo, pon el enlace a la página del checkout y añade ?email={{ contact.email }}: el cliente encuentra su correo ya escrito.',
  'checkout.abandoned.privacy':
    'El correo se recopila antes de la compra: menciónalo en tu política de privacidad. Los carritos guardados se eliminan después de 30 días.',
  'checkout.settings.heading': 'Encabezado',
  'checkout.settings.button_label': 'Botón de pago',
  'checkout.settings.success_message': 'Mensaje de confirmación',
  'checkout.settings.terms_label': 'Texto de la casilla de los términos',
  'checkout.settings.defaultHint':
    'Si está vacío, se usa el texto predeterminado en el idioma del cliente.',
  'checkout.settings.promoCodes': 'Aceptar códigos promocionales',
  'checkout.settings.promoParam': 'Parámetro de la URL',
  'checkout.settings.promoParamHint':
    'Un enlace con ?{param}=CODIGO aplica el código automáticamente.',
  'checkout.settings.thankYouUrl': 'URL de la página de agradecimiento',
  'checkout.settings.thankYouHint':
    'Si está vacío, el mensaje de confirmación aparece en la misma página.',
  'checkout.settings.termsUrl': 'URL de los términos',
  'checkout.settings.termsHint': 'Si la indicas, el cliente debe aceptar los términos para pagar.',
  'checkout.settings.hosted': 'Página alojada (un enlace que funciona sin landing page)',
  'checkout.twoStep.label':
    'Checkout en dos pasos (primero los datos de contacto, después el pago)',
  'checkout.twoStep.hint':
    'Con el carrito abandonado activado, el lead se guarda en cuanto el cliente hace clic en Continuar.',
  'checkout.twoStep.continueLabel': 'Texto del botón Continuar',
  'checkout.settings.tagsHint':
    'Se añaden cuando el pago se completa (una tarjeta rechazada no añade ninguna). El contacto, su responsable y la fuente del lead se guardan en cuanto el cliente envía el formulario.',
  'checkout.settings.attribution':
    'Los pedidos conservan los parámetros UTM y el sitio de referencia de la página, y el contacto queda vinculado al checkout como origen.',

  'checkout.editor.saved': 'Guardado',
  'checkout.editor.noItems': 'En un checkout activo sin productos no se puede comprar nada.',

  'checkout.preview.title': 'Vista previa',
  'checkout.preview.unavailable': 'No se pudo cargar la vista previa.',

  'checkout.embed.title': 'Insertar',
  'checkout.embed.snippet': 'Código del checkout',
  'checkout.embed.offerSnippet': 'Código de la oferta',
  'checkout.embed.offerHint':
    'Pégalo en la página de cada upsell o downsell: muestra la oferta con los botones para aceptar y rechazar.',
  'checkout.embed.hosted': 'Página alojada',
  'checkout.embed.open': 'Abrir',
  'checkout.embed.unsaved': 'Guarda para publicar los últimos cambios.',
  'checkout.embed.landingHint':
    'En el editor de landing pages, usa los bloques Checkout y Oferta de checkout: no hace falta código.',
};
