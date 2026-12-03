import { describe, expect, it } from 'vitest';
import { dropOutcome } from './reorder';

describe('pointer reorder: what a finished drag does', () => {
  it('moves the row to where it was dropped', () => {
    expect(dropOutcome({ moved: true, from: 1, to: 4, attached: true })).toEqual({ from: 1, to: 4 });
  });

  it('puts the row back when it was dragged around and dropped in place', () => {
    expect(dropOutcome({ moved: true, from: 2, to: 2, attached: true })).toEqual({ from: 2, to: 2 });
  });

  it('does nothing for a press without a move', () => {
    expect(dropOutcome({ moved: false, from: 2, to: 2, attached: true })).toBeNull();
  });

  it('does nothing when the list was rebuilt under the pointer (its indices mean nothing any more)', () => {
    expect(dropOutcome({ moved: true, from: 1, to: -1, attached: false })).toBeNull();
    expect(dropOutcome({ moved: true, from: 1, to: 3, attached: false })).toBeNull();
  });
});
