import { describe, expect, it } from 'vitest';
import {
  coverFileFromInput,
  coverInputValue,
  coverPatch,
  mediaBaseOf,
  mediaFileOf,
} from '../../src/features/courses/lib/media';

const FILE = '01JF0000000000000000000000.webp';

describe('cover image addresses', () => {
  it('reads the file name of a public media URL of the workspace', () => {
    expect(mediaFileOf(`https://edge.example.com/m/demo/${FILE}`, 'demo')).toBe(FILE);
    expect(mediaFileOf(`  https://edge.example.com/m/demo/${FILE}?v=2  `, 'demo')).toBe(FILE);
    expect(mediaFileOf(`/m/demo/${FILE}`, 'demo')).toBe(FILE);
  });

  it('refuses other workspaces, other paths and other addresses', () => {
    expect(mediaFileOf(`https://edge.example.com/m/other/${FILE}`, 'demo')).toBeNull();
    expect(mediaFileOf(`https://edge.example.com/p/demo/${FILE}`, 'demo')).toBeNull();
    expect(mediaFileOf('https://images.example.com/photo.jpg', 'demo')).toBeNull();
    expect(mediaFileOf('https://edge.example.com/m/demo/../secret.png', 'demo')).toBeNull();
    expect(mediaFileOf(`https://edge.example.com/m/demo/sub/${FILE}`, 'demo')).toBeNull();
    expect(mediaFileOf('', 'demo')).toBeNull();
    expect(mediaFileOf('http://[bad', 'demo')).toBeNull();
  });

  it('learns the base from one URL and builds the field text back', () => {
    const base = mediaBaseOf(`https://edge.example.com/m/demo/${FILE}`);
    expect(base).toBe('https://edge.example.com/m/demo/');
    expect(coverInputValue(FILE, base)).toBe(`https://edge.example.com/m/demo/${FILE}`);
    expect(coverInputValue(FILE, null)).toBe(FILE);
    expect(coverInputValue(null, base)).toBe('');
    expect(mediaBaseOf('no-slash')).toBeNull();
  });

  it('turns the field into image_file: empty clears, a library URL sets, anything else is invalid', () => {
    expect(coverFileFromInput('  ', 'demo')).toEqual({ ok: true, file: null });
    expect(coverFileFromInput(`https://edge.example.com/m/demo/${FILE}`, 'demo')).toEqual({
      ok: true,
      file: FILE,
    });
    expect(coverFileFromInput('https://images.example.com/photo.jpg', 'demo')).toEqual({
      ok: false,
    });
    // The field shows the bare name when the public base is unknown.
    expect(coverFileFromInput(` ${FILE} `, 'demo')).toEqual({ ok: true, file: FILE });
    expect(coverFileFromInput('photo', 'demo')).toEqual({ ok: false });
  });

  it('leaves image_file out of the body while the field is untouched', () => {
    expect(coverPatch(null, 'demo')).toEqual({ valid: true, patch: {} });
    expect(coverPatch('', 'demo')).toEqual({ valid: true, patch: { image_file: null } });
    expect(coverPatch(`/m/demo/${FILE}`, 'demo')).toEqual({
      valid: true,
      patch: { image_file: FILE },
    });
    expect(coverPatch('https://images.example.com/photo.jpg', 'demo')).toEqual({
      valid: false,
      patch: {},
    });
  });
});
