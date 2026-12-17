import { describe, expect, it } from 'vitest';
import { sortNavigation } from '../src/navigation';

const item = (id: string, label: string) => ({ id, label, href: `/t/demo/${id}` });

describe('sidebar navigation order', () => {
  const sections = [
    {
      id: 'crm',
      title: 'CRM',
      items: [
        item('dashboard', 'Dashboard'),
        item('contacts', 'Contatti'),
        item('companies', 'Aziende'),
      ],
    },
    {
      id: 'settings',
      title: 'Impostazioni',
      items: [item('users', 'Utenti e ruoli'), item('agents', 'Agenti AI (MCP)')],
    },
    {
      id: 'marketing',
      title: 'Marketing',
      items: [item('forms', 'Form'), item('courses', 'Corsi'), item('automations', 'Automazioni')],
    },
    {
      id: 'analytics',
      title: 'Analitica',
      items: [
        item('visitors', 'Visitatori'),
        item('speed', 'Velocità'),
        item('ltv', 'LTV clienti'),
      ],
    },
    {
      id: 'ecommerce',
      title: 'E-commerce',
      items: [item('promotions', 'Promozioni'), item('orders', 'Ordini')],
    },
  ];

  it('sorts sections and their items alphabetically in the user language, Dashboard first and Settings last', () => {
    const sorted = sortNavigation(sections, 'it');
    expect(sorted.map((s) => s.title)).toEqual([
      'Analitica',
      'CRM',
      'E-commerce',
      'Marketing',
      'Impostazioni',
    ]);
    expect(sorted.map((s) => s.items.map((i) => i.label))).toEqual([
      ['LTV clienti', 'Velocità', 'Visitatori'],
      ['Dashboard', 'Aziende', 'Contatti'],
      ['Ordini', 'Promozioni'],
      ['Automazioni', 'Corsi', 'Form'],
      ['Agenti AI (MCP)', 'Utenti e ruoli'],
    ]);
  });

  it('compares like a person reads: accents, case and numbers', () => {
    const [section] = sortNavigation(
      [
        {
          id: 'x',
          title: 'X',
          items: [
            item('b', 'élite'),
            item('a', 'Zeta'),
            item('c', 'eco'),
            item('d', 'Report 10'),
            item('e', 'report 2'),
          ],
        },
      ],
      'it',
    );
    expect(section?.items.map((i) => i.label)).toEqual([
      'eco',
      'élite',
      'report 2',
      'Report 10',
      'Zeta',
    ]);
  });

  it('does not change the input arrays', () => {
    const input = [
      {
        id: 'crm',
        title: 'CRM',
        items: [item('contacts', 'Contatti'), item('dashboard', 'Dashboard')],
      },
    ];
    sortNavigation(input, 'en');
    expect(input[0]?.items.map((i) => i.id)).toEqual(['contacts', 'dashboard']);
  });
});
