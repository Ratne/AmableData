import type { MembersMessageKey } from './members-en';

/** Spanish strings of the members & roles page — must cover every key of members-en. */
export const membersEs: Readonly<Record<MembersMessageKey, string>> = {
  'members.intro':
    'Las personas con acceso a este espacio de trabajo y lo que puede hacer cada rol.',
  'members.noAccess': 'No tienes acceso a esta página.',
  'members.invite': 'Invitar usuario',
  'members.inviteTitle': 'Invitar a un usuario',
  'members.inviteHint':
    'Recibirá un correo con un enlace para unirse. La invitación caduca a los pocos días.',
  'members.inviteSend': 'Enviar invitación',
  'members.invited': 'Invitación enviada a {email}',
  'members.email': 'Correo electrónico',
  'members.role': 'Rol',
  'members.listTitle': 'Miembros',
  'members.name': 'Nombre',
  'members.since': 'Miembro desde',
  'members.you': 'Tú',
  'members.remove': 'Quitar',
  'members.removeTitle': 'Quitar miembro',
  'members.removeConfirm': '{name} perderá de inmediato el acceso a este espacio de trabajo.',
  'members.removed': 'El miembro ya no tiene acceso',
  'members.roleChanged': 'Rol actualizado',
  'members.lastOwnerHint': 'No se puede cambiar ni quitar al último propietario.',
  'members.invitesTitle': 'Invitaciones pendientes',
  'members.invitesEmpty': 'No hay invitaciones pendientes.',
  'members.sent': 'Enviada',
  'members.expires': 'Caduca',
  'members.revoke': 'Revocar',
  'members.revokeTitle': 'Revocar invitación',
  'members.revokeConfirm': 'El enlace de invitación enviado a {email} dejará de funcionar.',
  'members.revoked': 'Invitación revocada',
  'members.rolesTitle': 'Roles',
  'members.roleDesc.owner':
    'Todo, incluidas la facturación, la transferencia de la propiedad y la eliminación del espacio de trabajo.',
  'members.roleDesc.admin':
    'Todo excepto la facturación, la transferencia y la eliminación; no puede cambiar ni quitar a los propietarios.',
  'members.roleDesc.marketer':
    'Contactos, marketing (correos, automatizaciones, formularios, páginas, reservas) y analítica; ventas y e-commerce en solo lectura, sin acceso a la configuración.',
  'members.roleDesc.sales':
    'Contactos, oportunidades, tareas, reservas, pedidos manuales y suscripciones, correos individuales e informes de ventas; sin exportación masiva.',
  'members.roleDesc.analyst':
    'Ve todo, crea informes y paneles y exporta CSV; nunca modifica datos.',
  'members.roleDesc.viewer':
    'Solo lectura en todas partes, informes incluidos: no puede crear informes ni exportar, y los campos sensibles están ocultos.',
  'members.leave': 'Salir del espacio de trabajo',
  'members.leaveTitle': '¿Salir de este espacio de trabajo?',
  'members.leaveConfirm': 'Perderás el acceso a {tenant} hasta que alguien te vuelva a invitar.',
  'members.leaveHint': 'Elimina tu propio acceso a este espacio de trabajo.',
  'members.left': 'Ya no formas parte del espacio de trabajo',
  'members.error.lastOwner': 'Siempre debe haber al menos un propietario',
  'members.error.forbidden': 'No puedes gestionar este rol',
  'members.error.stepUp': 'Hace falta confirmar con el segundo factor',
  'members.error.rateLimited': 'Demasiadas invitaciones: inténtalo más tarde',
  'members.error.notFound': 'Ya no existe: la lista se ha actualizado',
  'audit.hint':
    'Cambios hechos en este espacio de trabajo: miembros, roles, claves API, apps, configuración y datos, del más reciente al más antiguo. Los inicios de sesión y los eventos de seguridad pertenecen a la cuenta de cada persona y no aparecen aquí. Las entradas nunca contienen secretos.',
  'audit.empty': 'Todavía no hay nada registrado.',
  'audit.more': 'Cargar entradas anteriores',
  'audit.col.when': 'Cuándo',
  'audit.col.actor': 'Quién',
  'audit.col.action': 'Acción',
  'audit.col.target': 'Elemento',
  'audit.col.details': 'Detalles',
  'audit.col.ip': 'IP',
  'audit.actor.system': 'Sistema',
  'audit.actor.apiKey': 'Clave API',
  'audit.actor.app': 'App {app}',
};
