import { describe, expect, it } from 'vitest';
import { createTestTenant } from './helpers';

describe('stages of a new pipeline', () => {
  it.each([
    [null, ['New', 'Qualified', 'Proposal', 'Won', 'Lost']],
    ['en', ['New', 'Qualified', 'Proposal', 'Won', 'Lost']],
    ['it', ['Nuova', 'Qualificata', 'Proposta', 'Vinta', 'Persa']],
    ['es', ['Nueva', 'Calificada', 'Propuesta', 'Ganada', 'Perdida']],
  ])('are named in the workspace language: %s', (language, names) => {
    const t = createTestTenant();
    const before = t.op('pipelines.create', { name: 'Before' });
    t.op('workspace.settings.update', { language });
    const { stages } = t.op('pipelines.create', { name: 'Sales' });
    expect(stages.map((s) => s.name)).toEqual(names);
    expect(stages.map((s) => [s.probability, s.kind])).toEqual(before.stages.map((s) => [s.probability, s.kind]));
    // Pipelines that exist keep their names.
    expect(t.op('pipelines.get', { id: before.id }).stages.map((s) => s.name)).toEqual(before.stages.map((s) => s.name));
    expect(t.op('pipelines.create', { name: 'Own', stages: [{ name: 'Mine', probability: 5 }] }).stages).toHaveLength(1);
  });
});
