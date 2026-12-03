import type { UpdatePageDraftInput } from '@amable/api-types';
import {
  applyCanvasOp,
  BUILDER_LIMITS,
  findNode,
  isContainerType,
  styleVariantSchema,
  updateCanvasNode,
  validateBuilderDocument,
  type BuilderDocument,
  type ElementNode,
} from '@amable/builder';
import { z } from 'zod';
import { invalid, invalidMany } from '../crm/errors';

const styleVariants = z.array(styleVariantSchema);

function nodeIds(list: ElementNode[], omit?: string, ids = new Set<string>()): Set<string> {
  for (const node of list) {
    if (node.id === omit) continue;
    ids.add(node.id);
    nodeIds(node.children, omit, ids);
  }
  return ids;
}

function parseNode(
  input: unknown,
  path: string,
  doc: BuilderDocument,
  replaceId?: string,
): ElementNode {
  const parsed = validateBuilderDocument({ body: [input] });
  if (!parsed.ok) {
    throw invalidMany(
      parsed.issues.map((issue) => ({
        path: path + issue.path.replace(/^body(?:\.0)?/, ''),
        message: issue.message,
      })),
    );
  }
  const node = parsed.document.body[0]!;
  const existing = nodeIds(doc.body, replaceId);
  for (const id of nodeIds([node])) {
    if (existing.has(id)) throw invalid(path, 'Node ID already exists: ' + id);
  }
  return node;
}

function checkDestination(
  doc: BuilderDocument,
  parentId: string | null,
  index: number,
  path: string,
  moving?: ElementNode,
): void {
  const parent = parentId === null ? null : findNode(doc.body, parentId);
  if (parentId !== null && (parent === null || !isContainerType(parent.type))) {
    throw invalid(path + '.parent_id', 'The destination must be an existing container or popup.');
  }
  if (
    moving &&
    parent !== null &&
    (moving.id === parent.id || findNode(moving.children, parent.id))
  ) {
    throw invalid(path + '.parent_id', 'A node cannot move into itself or its descendants.');
  }
  const siblings = parent?.children ?? doc.body;
  const maxIndex =
    siblings.length - (moving && siblings.some(({ id }) => id === moving.id) ? 1 : 0);
  if (index > maxIndex) throw invalid(path + '.index', 'Index exceeds the destination size.');
}

function checkTreeLimits(doc: BuilderDocument, path: string): void {
  let count = 0;
  const visit = (nodes: ElementNode[], depth: number) => {
    if (nodes.length === 0) return;
    if (depth > BUILDER_LIMITS.maxDepth) {
      throw invalid(path, 'Nesting would exceed ' + BUILDER_LIMITS.maxDepth + ' levels.');
    }
    count += nodes.length;
    if (count > BUILDER_LIMITS.maxNodes) {
      throw invalid(path, 'Document would exceed ' + BUILDER_LIMITS.maxNodes + ' nodes.');
    }
    for (const node of nodes) visit(node.children, depth + 1);
  };
  visit(doc.body, 1);
}

export function applyDraftOperations(
  document: BuilderDocument,
  ops: UpdatePageDraftInput['ops'],
): BuilderDocument {
  let doc = document;
  for (const [i, op] of ops.entries()) {
    const path = 'ops.' + i;
    const node = 'node_id' in op ? findNode(doc.body, op.node_id) : null;
    if ('node_id' in op && node === null) {
      throw invalid(path + '.node_id', 'Node not found: ' + op.node_id);
    }
    switch (op.kind) {
      case 'update_node': {
        const parsed = op.styles === undefined ? undefined : styleVariants.safeParse(op.styles);
        if (parsed && !parsed.success) {
          throw invalidMany(
            parsed.error.issues.map((issue) => ({
              path: [path, 'styles', ...issue.path].join('.'),
              message: issue.message,
            })),
          );
        }
        const styles = parsed?.data;
        if (
          styles &&
          new Set(styles.map(({ breakpoint, state }) => breakpoint + ':' + state)).size !==
            styles.length
        ) {
          throw invalid(path + '.styles', 'Each breakpoint and state can be listed only once.');
        }
        doc = updateCanvasNode(doc, op.node_id, op.settings, styles);
        break;
      }
      case 'insert_node':
        checkDestination(doc, op.parent_id, op.index, path);
        doc = applyCanvasOp(doc, {
          kind: op.kind,
          node: parseNode(op.node, path + '.node', doc),
          parentId: op.parent_id,
          index: op.index,
        });
        break;
      case 'move_node':
        checkDestination(doc, op.parent_id, op.index, path, node!);
        doc = applyCanvasOp(doc, {
          kind: op.kind,
          nodeId: op.node_id,
          parentId: op.parent_id,
          index: op.index,
        });
        break;
      case 'remove_node':
        doc = applyCanvasOp(doc, { kind: op.kind, nodeId: op.node_id });
        break;
      case 'replace_node':
        doc = applyCanvasOp(doc, {
          kind: op.kind,
          nodeId: op.node_id,
          node: parseNode(op.node, path + '.node', doc, op.node_id),
        });
        break;
      case 'patch_tokens':
        for (const key of Object.keys(op.patch)) {
          if (!Object.hasOwn(doc.tokens, key))
            throw invalid(path + '.patch.' + key, 'Unknown token.');
        }
        doc = applyCanvasOp(doc, { kind: op.kind, patch: op.patch });
        break;
    }
    if (op.kind === 'insert_node' || op.kind === 'move_node' || op.kind === 'replace_node') {
      checkTreeLimits(doc, path);
    }
  }
  return doc;
}
