import { readFileSync, writeFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { mergedOpenApiDocument } from '../../src/developers/openapi';
import { catalog } from '../../src/mcp/catalog';
import { buildTools } from '../../src/mcp/tools';

it('documents the MCP tools in registry order', () => {
  const file = fileURLToPath(new URL('../../../../docs/mcp.md', import.meta.url));
  const markdown = readFileSync(file, 'utf8');
  const start = '<!-- mcp:tools:start -->';
  const end = '<!-- mcp:tools:end -->';
  expect(markdown.split(start)).toHaveLength(2);
  expect(markdown.split(end)).toHaveLength(2);
  const contentStart = markdown.indexOf(start) + start.length;
  const contentEnd = markdown.indexOf(end);
  expect(contentEnd).toBeGreaterThan(contentStart);

  const rows = buildTools(catalog()).map(({ definition }) => {
    const title = (definition.title ?? '').replaceAll('|', '\\|');
    return '| `' + definition.name + '` | ' + title + ' |';
  });
  const expected = [
    '',
    '',
    '<!-- prettier-ignore -->',
    '| Tool | Purpose |',
    '| --- | --- |',
    ...rows,
    '',
    '',
  ].join('\n');
  if (process.env['MCP_UPDATE_TOOL_DOCS'] === '1') {
    writeFileSync(file, markdown.slice(0, contentStart) + expected + markdown.slice(contentEnd));
    return;
  }
  expect(markdown.slice(contentStart, contentEnd)).toBe(expected);
});

it('publishes the new authoring examples in OpenAPI', () => {
  const media = (example: unknown) => ({ content: { 'application/json': { example } } });
  const doc = mergedOpenApiDocument();
  expect((doc['info'] as Record<string, unknown>)['description']).toContain(
    'except sales contact transfers',
  );
  expect(doc['paths']).toMatchObject({
    '/pageHosts': {
      get: { responses: { '200': media({ data: [{ hostname: 'www.example.test' }] }) } },
    },
    '/pages/validate': {
      post: {
        requestBody: media({ document: { editorKind: 'canvas' } }),
        responses: { '200': media({ valid: true }) },
      },
    },
    '/pages/{id}/draft/ops': {
      post: {
        requestBody: media({ base_revision: 3 }),
        responses: { '200': media({ draft_revision: 4 }) },
      },
    },
    '/forms/validate': {
      post: {
        requestBody: media({ form_id: 'form-demo' }),
        responses: { '200': media({ sample: { contact: { source_type: 'form' } } }) },
      },
    },
    '/automations/{id}/simulate': {
      post: {
        requestBody: media({ contact_id: 'contact-demo' }),
        responses: { '200': media({ stopped_reason: 'completed' }) },
      },
    },
  });
});
