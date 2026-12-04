import type { OpsMessageKey } from './ops-en';

/** Spanish strings of the operations page — must cover every key of ops-en. */
export const opsEs: Readonly<Record<OpsMessageKey, string>> = {
  'nav.operations': 'Operaciones',
  'ops.title': 'Operaciones',
  'ops.intro':
    'Qué está bloqueado o atrasado en este espacio de trabajo y cómo recuperarlo. Se actualiza cada minuto.',
  'ops.never': 'nunca',
  'ops.forbidden':
    'Solo los administradores del espacio de trabajo pueden ver la página de operaciones.',
  'ops.registry.title': 'Base de contactos',
  'ops.registry.empty': 'No hay mensajes retenidos',
  'ops.registry.parked': '{n} mensajes retenidos tras agotar los reintentos',
  'ops.registry.parkedMore': 'Más de {n} mensajes retenidos tras agotar los reintentos',
  'ops.registry.hint':
    'Leads e identidades que no llegaron a los contactos (el más antiguo: {at}). Reprocésalos cuando la causa esté resuelta: nunca se crean duplicados.',
  'ops.registry.replay': 'Reprocesar',
  'ops.registry.replayed': '{n} mensajes reprocesados',
  'ops.registry.replayedMore': '{n} mensajes reprocesados, pero quedan más: vuelve a reprocesar',
  'ops.registry.failedAgain':
    '{n} volvieron a fallar y siguen retenidos (consulta los registros de errores)',
  'ops.sites.title': 'Seguimiento',
  'ops.sites.empty': 'Todavía no hay sitios.',
  'ops.sites.site': 'Sitio',
  'ops.sites.lastEvent': 'Último evento',
  'ops.sites.pending': 'Por reprocesar',
  'ops.sites.stale': 'Por revisar',
  'ops.sites.poison': 'Rechazados',
  'ops.sites.manual':
    'Los segmentos por revisar y los eventos rechazados necesitan un operador: consulta el runbook (pipeline de seguimiento).',
  'ops.backups.title': 'Copias de seguridad',
  'ops.backups.none': 'Todavía no hay copias de seguridad.',
  'ops.backups.last': 'Última: {at} ({n} conservadas)',
  'ops.telemetry.title': 'Estadísticas de uso anónimas',
  'ops.telemetry.intro':
    'Una vez al día, la instalación envía recuentos anónimos (espacios de trabajo, embudos, formularios, apps y contactos, estos solo como rango) para ayudar a decidir el rumbo del proyecto. No se envían nombres, direcciones de correo, dominios ni datos de contactos. Se usa un ID aleatorio que se reemplaza cuando desactivas las estadísticas.',
  'ops.telemetry.docs': 'Qué se envía',
  'ops.telemetry.on': 'Activadas',
  'ops.telemetry.off': 'Desactivadas',
  'ops.telemetry.portal':
    'Se gestionan en el portal de AmableData, en la página de esta instalación.',
  'ops.telemetry.envOff': 'Desactivadas en la configuración del despliegue (TELEMETRY=off).',
  'ops.telemetry.ownersOnly':
    'Solo los propietarios del espacio de trabajo pueden cambiar esta opción.',
  'ops.telemetry.neverSent': 'Todavía no se ha enviado nada.',
  'ops.telemetry.lastSent': 'Último envío: {at}.',
  'ops.telemetry.showPreview': 'Mostrar los datos exactos',
  'ops.telemetry.hidePreview': 'Ocultar los datos',
  'ops.telemetry.enabledToast': 'Estadísticas anónimas activadas',
  'ops.telemetry.disabledToast': 'Estadísticas anónimas desactivadas: ya no se envía nada',
};
