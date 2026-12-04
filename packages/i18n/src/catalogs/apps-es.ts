import type { AppsMessageKey } from './apps-en';

/** Spanish strings of the app marketplace — must cover every key of apps-en. */
export const appsEs: Readonly<Record<AppsMessageKey, string>> = {
  'nav.apps': 'Apps',
  'nav.group.apps': 'Apps',
  'apps.frame.unavailable': 'Esta pantalla de la app no está disponible en este momento.',
  'apps.title': 'Apps',
  'apps.intro':
    'Las apps creadas por Amable y por otros desarrolladores añaden funciones a tu espacio de trabajo. Cada app recibe solo los permisos que apruebas, y puedes pausarla o eliminarla cuando quieras.',
  'apps.search': 'Buscar apps',
  'apps.category': 'Categoría',
  'apps.allCategories': 'Todas',
  'apps.refresh': 'Actualizar catálogo',
  'apps.empty': 'Ninguna app coincide con tu búsqueda.',
  'apps.syncError': 'No se pudo actualizar el catálogo',
  'apps.disabled.title': 'Marketplace desactivado',
  'apps.disabled.body':
    'Esta instalación tiene desactivado el catálogo público. Aun así, puedes instalar apps privadas desde la URL de un manifiesto.',
  'apps.notFound': 'Esta app no está disponible ({code}).',
  'apps.by': 'De {developer}',
  'apps.version': 'Versión {version}',
  'apps.verified': 'Revisada',
  'apps.unverified': 'Sin revisar',
  'apps.adds': 'Qué añade',
  'apps.permissions': 'Permisos',
  'apps.personalData':
    'Esta app trata datos personales de tus contactos. Consulta su política de privacidad antes de instalarla.',
  'apps.scope.sensitive': 'Permiso sensible',
  'apps.scope.line': '{area}: {level}',

  'apps.status.pending': 'Esperando a la app',
  'apps.status.active': 'Activa',
  'apps.status.paused': 'En pausa',
  'apps.status.uninstalling': 'Desinstalando',
  'apps.status.uninstalled': 'Desinstalada',
  'apps.status.revoked': 'Revocada',
  'apps.reason.paused_by_admin': 'Pausada por un administrador.',
  'apps.reason.webhook_endpoint_disabled':
    'Pausada automáticamente: la app dejó de aceptar eventos.',

  'apps.cat.data_quality': 'Calidad de datos',
  'apps.cat.messaging': 'Mensajería',
  'apps.cat.marketing': 'Marketing',
  'apps.cat.sales': 'Ventas',
  'apps.cat.commerce': 'Comercio',
  'apps.cat.analytics': 'Analítica',
  'apps.cat.productivity': 'Productividad',
  'apps.cat.forms': 'Formularios',
  'apps.cat.support': 'Soporte',
  'apps.cat.developer': 'Herramientas para desarrolladores',

  'apps.pricing.label': 'Precio',
  'apps.pricing.free': 'Gratis',
  'apps.pricing.freemium': 'Plan gratuito disponible',
  'apps.pricing.paid': 'De pago',
  'apps.pricing.external': 'Requiere una cuenta externa',
  'apps.link.homepage': 'Sitio web',
  'apps.link.support': 'Soporte',
  'apps.link.privacy': 'Política de privacidad',

  'apps.ext.validate': 'Comprueba los datos de los contactos al introducirlos ({fields})',
  'apps.ext.action': 'Acción de automatización: {name}',
  'apps.ext.trigger': 'Disparador de automatización: {name}',
  'apps.ext.ui': 'Pantalla: {title}',
  'apps.ext.connector': 'Conector de formularios: {name}',
  'apps.ext.channel': 'Canal de conversación: {name}',
  'apps.ext.field': 'Campo de contacto: {name}',

  'apps.install.action': 'Instalar',
  'apps.install.retry': 'Completar instalación',
  'apps.install.manage': 'Gestionar instalación',
  'apps.install.consent':
    'Autorizo a {name} a acceder a este espacio de trabajo con los permisos indicados arriba.',
  'apps.install.redirect': 'Te llevaremos a la app para completar la configuración.',
  'apps.install.failed': 'No se pudo completar la instalación ({code}).',

  'apps.private.action': 'Instalar desde URL',
  'apps.private.title': 'Instalar una app privada',
  'apps.private.body':
    'Amable no revisa las apps privadas. Instala solo apps de desarrolladores de confianza, con la URL de su manifiesto amable-app.json.',
  'apps.private.url': 'URL del manifiesto',
  'apps.private.continue': 'Continuar',
  'apps.private.invalid': 'No se pudo cargar el manifiesto ({code}).',
  'apps.private.warningTitle': 'App privada',
  'apps.private.warningBody':
    'Esta app no está en el catálogo público y no se ha revisado. Manifiesto: {url}',

  'apps.installed.title': 'Apps instaladas',
  'apps.installed.empty': 'Todavía no hay apps instaladas.',
  'apps.installed.since': 'Instalada el {at}',
  'apps.installed.pending':
    'La app aún no ha completado la configuración. Abre su página para volver a intentarlo.',
  'apps.installed.pendingScopes': 'Una actualización pide permisos nuevos',
  'apps.installed.approve': 'Aprobar',
  'apps.installed.approved': 'Permisos aprobados',
  'apps.installed.pause': 'Pausar',
  'apps.installed.pausedToast': 'App en pausa',
  'apps.installed.resume': 'Reanudar',
  'apps.installed.resumedToast': 'App reanudada',
  'apps.installed.rotate': 'Regenerar secreto',
  'apps.installed.rotateConfirm':
    'La app recibirá un nuevo secreto de firma y el actual dejará de funcionar. ¿Continuar?',
  'apps.installed.rotated': 'Secreto regenerado',
  'apps.installed.uninstall': 'Desinstalar',
  'apps.installed.uninstalled': 'Desinstalación iniciada',
  'apps.installed.cleanupKeep':
    'Desinstalando; los datos de la app se quedan en el espacio de trabajo. Eliminación definitiva: {at}.',
  'apps.installed.cleanupDelete': 'Desinstalando; los datos de la app se eliminarán el {at}.',

  'apps.uninstall.title': '¿Desinstalar {name}?',
  'apps.uninstall.body':
    'La app pierde el acceso de inmediato. Tiene 48 horas para hacer limpieza por su parte; después se elimina la instalación.',
  'apps.uninstall.keep': 'Conservar los datos y campos creados por la app',
  'apps.uninstall.delete': 'Eliminar los datos y campos creados por la app',
  'apps.uninstall.confirm': 'Desinstalar',

  'apps.health.title': 'Estado',
  'apps.health.none': 'Sin actividad en las últimas 24 horas.',
  'apps.health.calls': '{calls} llamadas, {errors} errores',
  'apps.health.avg': 'promedio: {ms} ms',
  'apps.health.deliveries': '{queued} eventos en cola, {failed} fallidos',
  'apps.health.lastSuccess': 'último éxito: {at}',
  'apps.health.lastFailure': 'último fallo: {at}',
  'apps.health.kind.api': 'Llamadas a la API',
  'apps.health.kind.hook': 'Comprobaciones',
  'apps.health.kind.action': 'Acciones de automatización',
  'apps.health.kind.webhook': 'Eventos',
  'apps.health.kind.connector': 'Conectores de formularios',
  'apps.health.kind.channel': 'Mensajes',
  'apps.events.type': 'Evento',
  'apps.events.at': 'Fecha',

  'apps.authorize.title': 'Instalar una app',
  'apps.authorize.invalid': 'El enlace de instalación está incompleto.',
  'apps.authorize.noWorkspace':
    'No tienes permiso para instalar apps en ningún espacio de trabajo. Pídeselo a un administrador.',
  'apps.authorize.pick': 'Elige el espacio de trabajo en el que quieres instalar {app}.',
  'apps.deploy.where':
    'Esta app funciona en tu propia cuenta de Cloudflare: al instalarla se crean allí su Worker y su base de datos D1. Sus datos nunca salen de tu cuenta.',
  'apps.deploy.deploying': 'Creando la app en tu cuenta de Cloudflare…',
  'apps.deploy.waiting': 'Iniciando la app…',
  'apps.deploy.unreachable':
    'La app se creó en tu cuenta de Cloudflare, pero aún no responde. Inténtalo de nuevo en un minuto.',
  'apps.deploy.error.cloudflare_token_required':
    'Conecta primero tu cuenta de Cloudflare: la app se crea allí.',
  'apps.deploy.error.cloudflare_token_invalid':
    'El token de Cloudflare ya no funciona. Crea uno nuevo y conéctalo.',
  'apps.deploy.error.cloudflare_token_inactive':
    'El token de Cloudflare guardado en el portal de AmableData ya no funciona. Crea uno nuevo en el portal (Configuración de Cloudflare) y vuelve a intentarlo.',
  'apps.deploy.error.cloudflare_permissions':
    'Al token le falta un permiso: necesita Workers Scripts (Edit) y D1 (Edit) en la cuenta elegida.',
  'apps.deploy.error.bundle_mismatch':
    'El paquete de la app no coincide con el del Marketplace: no se ha instalado nada. Inténtalo más tarde.',
  'apps.deploy.error.deployment_required':
    'La app se debe crear en tu cuenta de Cloudflare antes de la instalación.',
  'apps.deploy.error.deploy_failed':
    'Cloudflare no pudo crear la app. Inténtalo de nuevo en unos minutos.',
  'apps.deploy.error.managed_by_portal':
    'En AmableData Cloud, el token de Cloudflare se gestiona desde el portal.',
  'apps.cloudflare.title': 'Cuenta de Cloudflare para las apps',
  'apps.cloudflare.managed':
    'Las apps del Marketplace se crean en tu cuenta de Cloudflare con el token que guardaste en el portal de AmableData durante la configuración. Conserva ese token: si lo eliminas, el portal te pedirá uno nuevo.',
  'apps.cloudflare.selfHosted':
    'Las apps del Marketplace se crean en tu cuenta de Cloudflare (un Worker y una base de datos D1 por app). Conecta un token de API con los permisos Workers Scripts y D1.',
  'apps.cloudflare.none': 'No hay ninguna cuenta de Cloudflare conectada.',
  'apps.cloudflare.ownerOnly':
    'Solo un propietario puede conectar o cambiar la cuenta de Cloudflare.',
  'apps.cloudflare.required':
    'Conecta tu cuenta de Cloudflare para instalar esta app: se crea allí y tus datos se quedan en tu cuenta.',
  'apps.cloudflare.requiredAskOwner':
    'Esta app se crea en tu cuenta de Cloudflare: pide a un propietario que la conecte en Configuración → Apps → Instaladas.',
  'apps.cloudflare.invalid':
    'El token de Cloudflare ya no funciona (revocado o caducado). Crea uno nuevo y conéctalo.',
  'apps.cloudflare.invalidAskOwner':
    'El token de Cloudflare ya no funciona: pide a un propietario que conecte uno nuevo.',
  'apps.cloudflare.step.open':
    'Abre Cloudflare: el token ya viene configurado con los permisos correctos',
  'apps.cloudflare.step.permissions':
    'Deja Workers Scripts (Edit) y D1 (Edit), elige la cuenta en "Account Resources" y crea el token',
  'apps.cloudflare.step.paste':
    'Pégalo aquí: se guarda cifrado en esta instalación y se usa también para actualizar las apps',
  'apps.cloudflare.token': 'Token de API de Cloudflare',
  'apps.cloudflare.check': 'Verificar token',
  'apps.cloudflare.checking': 'Verificando…',
  'apps.cloudflare.noAccounts':
    'El token no da acceso a ninguna cuenta. Revisa "Account Resources" en el token.',
  'apps.cloudflare.pickAccount': 'Cuenta en la que se crean las apps:',
  'apps.cloudflare.connect': 'Conectar cuenta',
  'apps.cloudflare.connected': 'Cuenta de Cloudflare conectada',
  'apps.cloudflare.connectedSince': 'Token {hint}, verificado el {at}.',
  'apps.cloudflare.change': 'Cambiar token',
  'apps.cloudflare.disconnect': 'Desconectar',
  'apps.cloudflare.disconnectConfirm':
    '¿Desconectar la cuenta de Cloudflare? Las apps instaladas seguirán funcionando, pero no podrás actualizarlas ni instalar otras hasta que conectes un token de nuevo.',
  'apps.cloudflare.disconnected': 'Cuenta de Cloudflare desconectada',
};
