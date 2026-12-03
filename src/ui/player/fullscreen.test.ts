/**
 * The CSS pseudo-fullscreen (iPhone, webviews) covers the page with the fixed stage: what it covers must leave the
 * focus order and the accessibility tree (inert), so Tab and VoiceOver stay on the player and its bar, and the
 * skip link can never show up over the video. Sheets, toasts and live regions stay usable above it.
 */
import { describe, expect, it } from 'vitest';
import { coveredSiblings } from './fullscreen';

class Node {
  parentElement: Node | null = null;
  children: Node[] = [];
  constructor(
    readonly name: string,
    readonly tags: string[] = [],
  ) {}
  add(...kids: Node[]): this {
    for (const k of kids) {
      k.parentElement = this;
      this.children.push(k);
    }
    return this;
  }
  /** Enough of Element.matches for the selectors coveredSiblings uses (comma lists of tags/classes/attributes). */
  matches(selector: string): boolean {
    return selector.split(',').some((s) => this.tags.includes(s.trim()));
  }
}

function page() {
  const screen = new Node('screen');
  const panel = new Node('panel');
  const stage = new Node('stage').add(screen, panel);
  const hint = new Node('hint');
  const guide = new Node('guide');
  const main = new Node('main').add(stage, hint, guide);
  const skip = new Node('skip-link');
  const header = new Node('header');
  const footer = new Node('footer');
  const script = new Node('script', ['script']);
  const toasts = new Node('toasts', ['.toasts', '[aria-live]']);
  const sheet = new Node('sheet', ['.sheet-backdrop']);
  const body = new Node('body', ['body']).add(skip, header, main, footer, script, toasts, sheet);
  const head = new Node('head');
  new Node('html').add(head, body);
  return { stage, names: (els: unknown[]) => (els as Node[]).map((n) => n.name) };
}

describe('coveredSiblings (pseudo-fullscreen isolation)', () => {
  it('covers everything around the stage up to <body>, the skip link included', () => {
    const { stage, names } = page();
    const covered = names(coveredSiblings(stage as unknown as Element));
    expect(covered.sort()).toEqual(['footer', 'guide', 'header', 'hint', 'skip-link'].sort());
  });

  it('never covers the stage itself, its content, sheets, toasts, live regions or <head>', () => {
    const { stage, names } = page();
    const covered = names(coveredSiblings(stage as unknown as Element));
    for (const name of ['stage', 'screen', 'panel', 'main', 'body', 'head', 'toasts', 'sheet', 'script'])
      expect(covered).not.toContain(name);
  });
});
