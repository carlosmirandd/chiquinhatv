import { describe, expect, it } from 'vitest';
import { appRoot, appUrl, isKidsEntry } from './paths';

describe('paths', () => {
  it('resolves from the root entry on a sub-path', () => {
    expect(appRoot('https://u.github.io/chiquinhatv/?canal=101#x')).toBe('https://u.github.io/chiquinhatv/');
    expect(appUrl('grade.json', 'https://u.github.io/chiquinhatv/index.html')).toBe('https://u.github.io/chiquinhatv/grade.json');
  });
  it('resolves from the kids entry', () => {
    expect(appRoot('https://u.github.io/chiquinhatv/kids/')).toBe('https://u.github.io/chiquinhatv/');
    expect(appUrl('./icons/logo.svg', 'https://u.github.io/chiquinhatv/kids/index.html')).toBe('https://u.github.io/chiquinhatv/icons/logo.svg');
    expect(isKidsEntry('https://u.github.io/chiquinhatv/kids/')).toBe(true);
    expect(isKidsEntry('https://u.github.io/chiquinhatv/?modo=kids')).toBe(false);
  });
  it('works at the domain root (dev server)', () => {
    expect(appUrl('grade.json', 'http://localhost:5173/')).toBe('http://localhost:5173/grade.json');
    expect(appUrl('grade.json', 'http://localhost:5173/kids/')).toBe('http://localhost:5173/grade.json');
  });
});
