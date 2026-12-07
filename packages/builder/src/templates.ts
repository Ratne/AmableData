import { BUILDER_LIMITS } from "./validate";
import { cloneNodeWithNewIds, type BuilderDocument, type ElementNode } from "./document";

/**
 * Synced templates: a page holds a `templateRef` node with the id of a
 * template (a page row of kind `template`). Whoever renders the page puts the
 * published body of the template inside the node first, so editing and
 * publishing the template changes every page that uses it.
 */
export const TEMPLATE_REF_TYPE = "templateRef";

/** Published content of a template, as the renderer needs it. */
export interface TemplateContent {
  name: string;
  body: ElementNode[];
}

/** Most templates one page can use: the ids go into one SQL `IN (...)`. */
export const MAX_TEMPLATES_PER_PAGE = 50;

/** Template id of a `templateRef` node ('' when none is chosen). */
export function templateIdOf(node: ElementNode): string {
  const id = node.settings.templateId;
  return typeof id === "string" ? id.trim() : "";
}

/** Distinct template ids the body refers to, in page order. */
export function templateRefIds(body: readonly ElementNode[]): string[] {
  const ids = new Set<string>();
  const walk = (nodes: readonly ElementNode[]) => {
    for (const n of nodes) {
      if (n.type === TEMPLATE_REF_TYPE) {
        const id = templateIdOf(n);
        if (id !== "" && ids.size < MAX_TEMPLATES_PER_PAGE) ids.add(id);
      }
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(body);
  return [...ids];
}

/** Nodes a template cannot hold: another template (no nesting) and popups (opened by page-wide ids). */
export function findTemplateForbidden(body: readonly ElementNode[]): ElementNode | null {
  for (const n of body) {
    if (n.type === TEMPLATE_REF_TYPE || n.type === "popup") return n;
    const deep = findTemplateForbidden(n.children);
    if (deep !== null) return deep;
  }
  return null;
}

/** The template body under one reference: ids prefixed with the reference id, so a template can be used twice. */
function instance(ref: ElementNode, body: readonly ElementNode[]): ElementNode[] {
  const copy = (n: ElementNode): ElementNode | null =>
    n.type === TEMPLATE_REF_TYPE || n.type === "popup"
      ? null
      : { ...n, id: `${ref.id}-${n.id}`, children: n.children.map(copy).filter((c) => c !== null) };
  return body.map(copy).filter((c) => c !== null);
}

const countNodes = (nodes: readonly ElementNode[]): number =>
  nodes.reduce((sum, n) => sum + 1 + countNodes(n.children), 0);

/**
 * The document with each `templateRef` holding the body of its template as
 * children and its name in `settings._templateName`. A reference to a missing
 * template stays empty (placeholder in the editor, nothing on the live page);
 * so does one that would take the page past the node limit.
 */
export function expandTemplates(
  doc: BuilderDocument,
  templates: Readonly<Record<string, TemplateContent>>,
): BuilderDocument {
  let budget = BUILDER_LIMITS.maxNodes - countNodes(doc.body);
  const walk = (nodes: readonly ElementNode[]): ElementNode[] =>
    nodes.map((n) => {
      if (n.type === TEMPLATE_REF_TYPE) {
        const found = Object.hasOwn(templates, templateIdOf(n)) ? templates[templateIdOf(n)] : undefined;
        const children = found === undefined ? [] : instance(n, found.body);
        const size = countNodes(children);
        const fits = size <= budget;
        if (fits) budget -= size;
        return {
          ...n,
          settings: { ...n.settings, ...(found === undefined ? {} : { _templateName: found.name }) },
          children: fits ? children : [],
        };
      }
      return n.children.length === 0 ? n : { ...n, children: walk(n.children) };
    });
  return { ...doc, body: walk(doc.body) };
}

/**
 * The expanded references turned into their content (export to another
 * installation, where the template does not exist): the page arrives complete,
 * no longer synced, with fresh ids (the prefixed ones could pass the id length limit).
 * Empty references are dropped.
 */
export function inlineTemplates(doc: BuilderDocument): BuilderDocument {
  const walk = (nodes: readonly ElementNode[]): ElementNode[] =>
    nodes.flatMap((n) =>
      n.type === TEMPLATE_REF_TYPE ? n.children.map(cloneNodeWithNewIds) : [n.children.length === 0 ? n : { ...n, children: walk(n.children) }],
    );
  return { ...doc, body: walk(doc.body) };
}
