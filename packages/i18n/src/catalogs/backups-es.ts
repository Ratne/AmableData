import type { BackupsMessageKey } from './backups-en';

/** Spanish strings of Configuración > Copias de seguridad — must cover every key of backups-en. */
export const backupsEs: Readonly<Record<BackupsMessageKey, string>> = {
  'nav.backups': 'Copias de seguridad',
  'backups.title': 'Copias de seguridad',
  'backups.subtitle':
    'Cada día se guarda una copia completa de este espacio de trabajo (contactos, ventas, correo, automatizaciones, miembros y registro de actividad). Solo los propietarios pueden crear, descargar o restaurar copias de seguridad.',
  'backups.create': 'Crear copia de seguridad',
  'backups.creating': 'Creando copia de seguridad…',
  'backups.created': 'Copia de seguridad creada',
  'backups.download': 'Descargar',
  'backups.restore': 'Restaurar',
  'backups.list': 'Copias disponibles',
  'backups.empty':
    'Todavía no hay copias de seguridad. La primera copia diaria se hará en menos de un día, o puedes crear una ahora.',
  'backups.col.date': 'Fecha',
  'backups.col.kind': 'Tipo',
  'backups.col.size': 'Tamaño',
  'backups.kind.scheduled': 'Diaria',
  'backups.kind.manual': 'Manual',
  'backups.retention': 'Se conservan las últimas copias: {scheduled} diarias y {manual} manuales.',
  'backups.ownerOnly':
    'Solo el propietario del espacio de trabajo puede gestionar las copias de seguridad.',
  'backups.restore.title': '¿Restaurar esta copia de seguridad?',
  'backups.restore.body':
    'Todos los contactos, oportunidades, pedidos, correos y automatizaciones del espacio de trabajo se reemplazan con el contenido de la copia del {date}. Antes se crea una copia de seguridad de los datos actuales. Los miembros, las claves API y el registro de actividad no cambian.',
  'backups.restore.confirmLabel':
    'Escribe la dirección del espacio de trabajo "{slug}" para confirmar',
  'backups.restore.submit': 'Reemplazar los datos con esta copia',
  'backups.restore.done':
    'Copia de seguridad restaurada. Se guardó una copia de los datos anteriores.',
  'backups.help.title': 'Cómo funciona la restauración',
  'backups.help.body':
    'Los archivos son líneas JSON comprimidas con gzip: una línea de encabezado y después una línea por fila ({"db", "table", "row"}). La restauración primero comprueba todo el archivo (mismo espacio de trabajo, misma versión de los datos, nada truncado), guarda una copia de seguridad de los datos actuales y después los reemplaza. Las copias hechas antes de una actualización se deben restaurar en la misma versión con la que se crearon. Evita usar el espacio de trabajo durante una restauración.',
  'backups.error.backup_rate_limited':
    'Se acaba de crear una copia de seguridad. Inténtalo de nuevo en un minuto.',
  'backups.error.backup_schema_mismatch':
    'Esta copia de seguridad se hizo con otra versión de los datos y no se puede restaurar automáticamente.',
  'backups.error.backup_invalid': 'El archivo de la copia de seguridad está dañado o incompleto.',
  'backups.error.backup_wrong_tenant':
    'Esta copia de seguridad pertenece a otro espacio de trabajo.',
  'backups.error.backup_not_found': 'No se encontró la copia de seguridad.',
  'backups.error.confirmation_mismatch':
    'La confirmación no coincide con la dirección del espacio de trabajo.',
  'backups.archive.title': 'Datos y archivado',
  'backups.archive.subtitle':
    'Los eventos antiguos pasan de la base de datos activa al archivo histórico del espacio de trabajo (archivos mensuales comprimidos en tu propio almacenamiento). Se pueden seguir consultando: eventos anteriores de la cronología, respuestas de formularios archivadas y exportaciones de envíos masivos. Se archivan meses completos, una vez al día.',
  'backups.archive.family.crm_events': 'Eventos de la cronología',
  'backups.archive.family.email': 'Mensajes de correo',
  'backups.archive.family.clicks': 'Clics en correos',
  'backups.archive.family.submissions': 'Respuestas de formularios',
  'backups.archive.family.esign': 'Registro de firmas electrónicas (solicitudes finalizadas)',
  'backups.archive.months': 'Conservar {count} meses',
  'backups.archive.forever': 'Conservar siempre (no archivar nunca)',
  'backups.archive.help':
    'Un periodo más corto mantiene pequeña la base de datos; nada se elimina antes de estar a salvo en el archivo histórico.',
  'backups.archive.save': 'Guardar',
  'backups.archive.saved': 'Configuración de archivado guardada',
  'backups.archive.col.stream': 'Datos archivados',
  'backups.archive.col.rows': 'Registros',
  'backups.archive.col.period': 'Meses',
  'backups.archive.stream.crm_activities': 'Eventos de la cronología',
  'backups.archive.stream.form_submissions': 'Respuestas de formularios',
  'backups.archive.stream.esign_events': 'Eventos de firmas electrónicas',
  'backups.archive.stream.mail_messages': 'Mensajes de correo',
  'backups.archive.stream.mail_clicks': 'Clics en correos',
  'backups.archive.storage': 'Tamaño de la base de datos',
  'backups.archive.db.tenant_db': 'CRM',
  'backups.archive.db.mail_db': 'Correo',
  'backups.archive.db.engine': 'Automatizaciones',
  'backups.archive.nearLimit':
    '{databases}: la base de datos está cerca de su límite de 10 GB. Acorta los periodos de conservación de arriba para que los datos más antiguos pasen al archivo histórico.',
  'backups.error.generic': 'La operación falló. Inténtalo de nuevo.',
};
