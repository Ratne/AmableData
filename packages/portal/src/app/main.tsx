// First import, on purpose: takes the magic link token out of the address
// before any other code runs or any other script is loaded (spec §5.2).
import { LINK_TOKEN } from './token';
import { render } from 'preact';
import { PORTAL_BASE_RE } from '../gateway';
import type { PortalConfig } from '../types';
import { PortalApi } from './api';
import { App } from './App';
import { browserPlaybackMode } from './Player';
import { STYLES } from './styles';

/**
 * Portal app entry. The edge renders `#amable-portal` and the config as
 * inline JSON (`#amable-portal-config`); everything else goes through the
 * same-origin portal API.
 */
function boot(): void {
  const root = document.getElementById('amable-portal');
  const data = document.getElementById('amable-portal-config');
  if (root === null || data === null) return;
  let config: PortalConfig;
  try {
    config = JSON.parse(data.textContent ?? '') as PortalConfig;
  } catch {
    return;
  }
  if (!PORTAL_BASE_RE.test(config.base)) return;
  const style = document.createElement('style');
  style.textContent = STYLES;
  document.head.appendChild(style);
  const api = new PortalApi(config.base, { nativeHls: browserPlaybackMode() === 'native' });
  render(<App config={config} api={api} linkToken={LINK_TOKEN} />, root);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
