import type { ShortlinksMessageKey } from './shortlinks-en';

/** Spanish strings of short links — must cover every key of shortlinks-en. */
export const shortlinksEs: Readonly<Record<ShortlinksMessageKey, string>> = {
  'nav.shortlinks': 'Enlaces cortos',
  'shortlinks.new': 'Nuevo enlace',
  'shortlinks.edit': 'Editar enlace',
  'shortlinks.saved': 'Guardado',
  'shortlinks.search': 'Buscar por alias, URL, título o dominio',
  'shortlinks.showArchived': 'Mostrar archivados',
  'shortlinks.empty': 'Todavía no hay enlaces cortos.',
  'shortlinks.emptyFiltered': 'Ningún enlace coincide con los filtros.',
  'shortlinks.copy': 'Copiar enlace',
  'shortlinks.copied': 'Enlace copiado',
  'shortlinks.dialog.description':
    'Las visitas a la URL corta se redirigen al destino con los parámetros UTM de abajo.',

  'shortlinks.col.link': 'Enlace corto',
  'shortlinks.col.destination': 'Destino',
  'shortlinks.col.status': 'Estado',
  'shortlinks.col.created': 'Creado',
  'shortlinks.col.clicks': 'Clics',

  'shortlinks.status.active': 'Activo',
  'shortlinks.status.archived': 'Archivado',
  'shortlinks.status.expired': 'Caducado',
  'shortlinks.status.noDomain': 'Dominio eliminado',

  'shortlinks.folder.all': 'Todas las carpetas',
  'shortlinks.folder.none': 'Sin carpeta',

  'shortlinks.field.folder': 'Carpeta',
  'shortlinks.field.domain': 'Dominio',
  'shortlinks.field.domainPlaceholder': 'Elige un dominio',
  'shortlinks.field.domainFolderHint': 'Solo los dominios de la carpeta.',
  'shortlinks.field.key': 'Alias',
  'shortlinks.field.keyPlaceholder': 'Vacío = automático',
  'shortlinks.field.keyInvalid': 'Solo letras, números, - y _ (máx. 64).',
  'shortlinks.field.title': 'Título (interno)',
  'shortlinks.field.url': 'URL de destino',
  'shortlinks.field.passQuery': 'Pasar los parámetros de la URL de la visita',
  'shortlinks.field.passQueryHint': 'Se añaden al destino y reemplazan los UTM de arriba.',
  'shortlinks.field.expiresAt': 'Caduca el',
  'shortlinks.field.expiredUrl': 'URL después de caducar',
  'shortlinks.field.expiredUrlHint':
    'Si está vacío, las visitas a un enlace caducado reciben un 404.',
  'shortlinks.field.ogTitle': 'Título',
  'shortlinks.field.ogDescription': 'Descripción',
  'shortlinks.field.ogImage': 'URL de la imagen',
  'shortlinks.field.archived': 'Archivado (el enlace deja de redirigir)',

  'shortlinks.utm.title': 'Parámetros UTM',
  'shortlinks.utm.preview': 'Destino',
  'shortlinks.expiry.title': 'Caducidad',
  'shortlinks.og.title': 'Vista previa en redes sociales',
  'shortlinks.og.hint':
    'La muestran las redes sociales y las apps de mensajería cuando se comparte el enlace. Si está vacía, leen la página de destino.',

  'shortlinks.noDomain.title': 'Conecta un dominio para enlaces cortos',
  'shortlinks.noDomain.body':
    'Los enlaces usan un nombre de host propio, como go.example.com, conectado y verificado con el tipo “Enlaces cortos”.',
  'shortlinks.noDomain.link': 'Configuración > Dominios',

  'shortlinks.qr.title': 'Código QR',
  'shortlinks.qr.alt': 'Código QR de {url}',
  'shortlinks.qr.noDomain': 'El dominio de este enlace se eliminó.',

  'shortlinks.stats.title': 'Estadísticas',
  'shortlinks.stats.period': 'Periodo',
  'shortlinks.stats.lastDays': 'Últimos {days} días',
  'shortlinks.stats.total': 'Clics totales',
  'shortlinks.stats.humansPeriod': 'Personas en el periodo',
  'shortlinks.stats.botsPeriod': 'Bots en el periodo',
  'shortlinks.stats.humans': 'Personas',
  'shortlinks.stats.bots': 'Bots',
  'shortlinks.stats.countries': 'Países',
  'shortlinks.stats.referrers': 'Sitios de referencia',
  'shortlinks.stats.devices': 'Dispositivos',
  'shortlinks.stats.browsers': 'Navegadores',
  'shortlinks.stats.unknown': 'Desconocido',
  'shortlinks.stats.direct': 'Directo / ninguno',
  'shortlinks.stats.noData': 'No hay clics en el periodo.',
  'shortlinks.stats.humanOnly':
    'Los desgloses cuentan solo personas; los días están en UTC. Los clics totales incluyen los bots y todos los días desde la creación.',

  'shortlinks.folders.title': 'Carpetas',
  'shortlinks.folders.description':
    'Las carpetas agrupan enlaces. Si una carpeta está asociada a dominios, sus enlaces solo pueden usar esos dominios (y se preseleccionan).',
  'shortlinks.folders.name': 'Nombre de la carpeta',
  'shortlinks.folders.newPlaceholder': 'Nueva carpeta',
  'shortlinks.folders.create': 'Crear',
  'shortlinks.folders.created': 'Carpeta creada',
  'shortlinks.folders.delete': 'Eliminar carpeta',
  'shortlinks.folders.deleted': 'Carpeta eliminada',
  'shortlinks.folders.confirmDelete':
    '¿Eliminar la carpeta “{name}”? Sus enlaces se conservan, sin carpeta.',
  'shortlinks.folders.linkCount': '{count} enlaces',
  'shortlinks.folders.empty': 'Todavía no hay carpetas.',
  'shortlinks.folders.noDomains': 'No hay ningún dominio conectado para enlaces cortos.',

  'shortlinks.error.forbidden': 'No tienes acceso a los enlaces cortos.',
  'shortlinks.error.notFound': 'Este enlace ya no existe.',
  'shortlinks.error.conflict': 'Este alias ya se usa en el dominio.',
  'shortlinks.error.validation': 'Algunos valores no son válidos.',
};
