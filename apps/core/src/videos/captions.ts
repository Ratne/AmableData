import { invalid } from '../crm/errors';

const TIME = '(?:\\d{2,}:)?\\d{2}:\\d{2}[.,]\\d{3}';
const TIMING_RE = new RegExp(`^(${TIME})[ \\t]+-->[ \\t]+(${TIME})(.*)$`);

/**
 * Captions are kept as WebVTT. SRT (same blocks, comma before the
 * milliseconds, no header) is converted; text without a single timed line is
 * refused.
 */
export function toWebVtt(content: string): string {
  const lines = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  let cues = 0;
  const out = lines.map((line) => {
    const timing = TIMING_RE.exec(line.trim());
    if (timing === null) return line.trimEnd();
    cues += 1;
    const [, from = '', to = '', settings = ''] = timing;
    return `${from.replace(',', '.')} --> ${to.replace(',', '.')}${settings}`;
  });
  if (cues === 0) throw invalid('content', 'no captions found: send a WebVTT or SRT file');
  const text = out.join('\n').trim();
  return `${/^WEBVTT(?:[ \t\n]|$)/.test(text) ? text : `WEBVTT\n\n${text}`}\n`;
}
