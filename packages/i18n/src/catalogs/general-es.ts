import type { GeneralMessageKey } from './general-en';

/** Spanish strings of Settings > General — must cover every key of general-en. */
export const generalEs: Readonly<Record<GeneralMessageKey, string>> = {
  'general.saved': 'Configuración guardada',
  'general.workspace.title': 'Espacio de trabajo',
  'general.workspace.name': 'Nombre',
  'general.workspace.slug': 'Dirección',
  'general.workspace.slugHint': 'Letras minúsculas, números y guiones: {url}',
  'general.workspace.slugChange':
    'La dirección anterior "{old}" sigue funcionando: los enlaces a formularios, páginas de reserva y landing pages, los códigos de seguimiento y las integraciones con la API no se rompen. Al guardar se te pedirá el segundo factor.',
  'general.workspace.previous': 'Direcciones anteriores todavía activas: {slugs}',
  'general.branding.title': 'Apariencia',
  'general.branding.intro':
    'Tu logo y tu color sustituyen a los de amabledata arriba a la izquierda y en los botones, para todas las personas de este espacio de trabajo.',
  'general.branding.logo': 'Logo',
  'general.branding.logoHint':
    'PNG, JPEG, WebP, GIF o AVIF, hasta 1 MB. Las imágenes cuadradas quedan mejor.',
  'general.branding.uploadLogo': 'Subir logo',
  'general.branding.replaceLogo': 'Reemplazar',
  'general.branding.removeLogo': 'Quitar',
  'general.branding.logoSaved': 'Logo actualizado',
  'general.branding.logoTooLarge': 'El logo supera 1 MB',
  'general.branding.color': 'Color principal',
  'general.branding.colorHint':
    'Botones, enlaces y elementos destacados. Vacío = el color de amabledata.',
  'general.branding.resetColor': 'Color predeterminado',
  'general.regional.title': 'Configuración regional',
  'general.regional.timezone': 'Zona horaria',
  'general.regional.timezoneHint':
    'Se usa para los envíos programados, las fechas en los correos y las automatizaciones.',
  'general.regional.language': 'Idioma del espacio de trabajo',
  'general.regional.languageHint': 'Idioma de las invitaciones a nuevos usuarios, los correos al equipo y las etapas de los pipelines nuevos.',
  'general.regional.languageInviter': 'Idioma de quien invita',
  'general.regional.country': 'País predeterminado',
  'general.regional.countryHint':
    'Aparece ya elegido en las direcciones y los teléfonos nuevos. Vacío = se deduce del idioma del navegador.',
  'general.regional.currency': 'Moneda predeterminada',
  'general.regional.currencyHint':
    'Para los productos y pedidos nuevos (la misma que en la configuración de e-commerce).',
  'general.company.title': 'Datos de la empresa',
  'general.company.intro':
    'Quién gestiona este espacio de trabajo: datos listos para facturas, pies de correo y documentos.',
  'general.company.legal_name': 'Razón social',
  'general.company.vat_number': 'Número de IVA',
  'general.company.tax_code': 'Identificación fiscal',
  'general.company.sdi_code': 'Código de destinatario SDI',
  'general.company.pec': 'PEC (correo certificado)',
  'general.company.email': 'Correo electrónico',
  'general.company.phone': 'Teléfono',
  'general.company.website': 'Sitio web',
  'general.company.address': 'Domicilio social',
  'general.company.street': 'Calle',
  'general.company.street_number': 'Número',
  'general.company.postal_code': 'Código postal',
  'general.company.city': 'Ciudad',
  'general.company.region': 'Provincia / región',
  'general.company.country_code': 'País',
  'general.error.nameRequired': 'Escribe un nombre',
  'general.error.slug':
    'De 2 a 64 caracteres: letras minúsculas, números y guiones (no al principio ni al final)',
  'general.error.color': 'Usa el formato #rrggbb',
  'general.error.email': 'El correo electrónico no es válido',
  'general.error.sdi': '6 o 7 letras o números',
  'general.error.website': 'Debe empezar por https://',
};
