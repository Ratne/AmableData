// @vitest-environment jsdom
import { loadCatalog } from '@amable/i18n/client';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeaveGuard } from '../../src/features/landing/components/leave-guard';
import { I18nProvider } from '../../src/i18n';

let root: Root;

/** The editor route with the guard, and the list to leave to. */
async function openEditor(dirty: boolean, save: () => Promise<boolean>) {
  const rootRoute = createRootRoute();
  const editor = createRoute({
    getParentRoute: () => rootRoute,
    path: '/edit',
    component: () => createElement(LeaveGuard, { dirty, save }),
  });
  const list = createRoute({ getParentRoute: () => rootRoute, path: '/list', component: () => null });
  const router = createRouter({
    routeTree: rootRoute.addChildren([editor, list]),
    history: createMemoryHistory({ initialEntries: ['/edit'] }),
  });
  await act(() => router.load());
  // The app registers its own router type: this small one only has the two routes above.
  const provider = createElement(RouterProvider, { router } as never);
  await act(async () => root.render(createElement(I18nProvider, null, provider)));
  return {
    go: (href: string) => act(async () => router.history.push(href)),
    path: () => router.history.location.pathname,
  };
}

/** Only the open one: a closing dialog stays in the page until its animation ends. */
const dialog = () => document.querySelector('[role="alertdialog"][data-state="open"]');
const press = (label: string) =>
  act(async () => {
    const button = [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label);
    if (!button) throw new Error(`no button "${label}"`);
    button.click();
  });

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('scrollTo', () => undefined);
  await loadCatalog('en');
});

beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('leaving a landing editor', () => {
  it('lets you go without saving when nothing changed', async () => {
    const save = vi.fn(async () => true);
    const app = await openEditor(false, save);
    await app.go('/list');
    expect(app.path()).toBe('/list');
    expect(save).not.toHaveBeenCalled();
  });

  it('saves the draft before leaving, and asks nothing', async () => {
    let pathWhileSaving = '';
    const save = vi.fn(async () => {
      pathWhileSaving = app.path();
      return true;
    });
    const app = await openEditor(true, save);
    await app.go('/list');
    expect(pathWhileSaving).toBe('/edit');
    expect(app.path()).toBe('/list');
    expect(dialog()).toBeNull();
  });

  it('asks when the save fails: Cancel stays in the editor, the other button leaves', async () => {
    const app = await openEditor(true, async () => false);
    await app.go('/list');
    expect(app.path()).toBe('/edit');
    expect(dialog()?.textContent).toContain('Leave without saving?');
    await press('Cancel');
    expect(app.path()).toBe('/edit');
    expect(dialog()).toBeNull();
    await app.go('/list');
    await press('Leave without saving');
    expect(app.path()).toBe('/list');
  });

  it('asks when what was typed during the first save cannot be saved', async () => {
    const save = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const app = await openEditor(true, save);
    await app.go('/list');
    expect(app.path()).toBe('/edit');
    expect(dialog()).not.toBeNull();
  });

  it('ignores a change of query in the same editor', async () => {
    const save = vi.fn(async () => false);
    const app = await openEditor(true, save);
    await app.go('/edit?panel=style');
    expect(dialog()).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
});
