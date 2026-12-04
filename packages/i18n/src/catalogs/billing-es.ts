import type { BillingMessageKey } from './billing-en';

/** Spanish strings of Configuración > Facturación y saldo — must cover every key of billing-en. */
export const billingEs: Readonly<Record<BillingMessageKey, string>> = {
  'billing.title': 'Facturación y saldo',
  'billing.ownerOnly':
    'Solo el propietario del espacio de trabajo puede ver la facturación y el saldo.',
  'billing.plan.title': 'Plan',
  'billing.plan.managed': 'Gestionado',
  'billing.plan.managedPrice': '{price}/mes',
  'billing.plan.managedBody':
    'Instalación y actualizaciones automáticas, supervisión de errores y del estado, servicios centrales, cuota de correos incluida y soporte. El consumo de Cloudflare se cobra en tu cuenta de Cloudflare.',
  'billing.plan.openSource': 'Código abierto',
  'billing.plan.state': 'Servicio',
  'billing.plan.periodEnd': 'Se renueva el',
  'billing.plan.unknownState': 'Aún no disponible',
  'billing.state.trial': 'Prueba',
  'billing.state.active': 'Activo',
  'billing.state.grace': 'Periodo de gracia',
  'billing.state.suspended': 'Suspendido',
  'billing.state.self_hosted': 'Autoalojado',
  'billing.state.graceBody':
    'El último pago falló. Actualiza tu método de pago en el portal: cuando termine el periodo de gracia se detendrán las actualizaciones, los correos del sistema y los servicios centrales. Tu instalación y tus datos no se tocan nunca.',
  'billing.state.suspendedBody':
    'Los servicios centrales están detenidos porque la suscripción no está pagada: los envíos de correo están bloqueados y las actualizaciones automáticas, en pausa. Tus datos siguen disponibles. Regulariza el pago en el portal para reanudar el servicio.',
  'billing.email.title': 'Cuota de correos',
  'billing.email.used': '{used} de {included} correos incluidos usados',
  'billing.email.remaining': 'Restantes',
  'billing.email.period': 'Periodo',
  'billing.email.periodRange': '{start} – {end}',
  'billing.email.overage': 'Por encima de la cuota',
  'billing.email.overagePrice': '{price} por cada 1000 correos',
  'billing.email.caps': 'Límites de envío',
  'billing.email.capsValue': '{hourly} por hora, {daily} por día',
  'billing.email.noCap': 'sin límite',
  'billing.email.explain':
    'La cuota incluida se restablece en cada renovación. Por encima de ella, los correos se pagan con el saldo a {price} por cada 1000. Antes de iniciar un envío masivo se calcula cuánto costará: si el saldo no lo cubre, el envío no empieza. Los correos de las automatizaciones se pausan cuando el saldo se agota y se reanudan después de una recarga.',
  'billing.email.increase': 'Aumentar capacidad',
  'billing.email.unavailable':
    'Los datos de la cuota aún no están disponibles: aparecerán después del primer contacto con la plataforma.',
  'billing.wallet.title': 'Saldo',
  'billing.wallet.balance': 'Saldo disponible',
  'billing.wallet.lowTitle': 'Saldo bajo',
  'billing.wallet.low':
    'El saldo no cubre {count} correos por encima de la cuota incluida ({cost}). Recarga para evitar envíos masivos bloqueados y correos de automatizaciones en pausa.',
  'billing.wallet.explain':
    'Crédito prepagado para el consumo que supera el plan (correos por encima de la cuota y, en el futuro, funciones de IA). Las recargas, la recarga automática y las facturas se gestionan en el portal.',
  'billing.wallet.unavailable': 'El saldo aún no está disponible.',
  'billing.wallet.topUp': 'Recargar saldo',
  'billing.wallet.manage': 'Gestionar pagos y facturas',
  'billing.openSource.title': 'Instalación de código abierto',
  'billing.openSource.body':
    'Esta instalación es autoalojada y gratuita: tú la instalas y la actualizas, con tus propios proveedores de correo y tus apps OAuth. Los servicios centrales (actualizaciones gestionadas, servicio de correo del sistema, apps OAuth verificadas, soporte) no están incluidos.',
  'billing.openSource.connect':
    'Puedes conectar una cuenta de la plataforma y comprar crédito para servicios de pago, como los tokens de IA para la analítica en el futuro.',
  'billing.openSource.connectButton': 'Conectar una cuenta',
  'billing.openSource.linked':
    'Esta instalación está vinculada a una cuenta de la plataforma: los servicios de pago se descuentan del saldo que aparece abajo.',
  'billing.stale.title': 'Es posible que los datos no estén actualizados',
  'billing.stale.body':
    'No se puede conectar con la plataforma en este momento. Última actualización: {date}.',
  'billing.missing.body':
    'La plataforma aún no ha enviado los datos de la cuota y del saldo. Mientras tanto, los envíos no se bloquean.',
};
