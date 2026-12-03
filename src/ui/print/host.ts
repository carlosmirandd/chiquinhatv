/**
 * The app context of the print module. main.ts binds it once at boot, so `printAgenda()` can be called from any
 * module (guide, detail sheet, the kids parent menu) with just a channel id.
 */
import type { AppContext } from '../../app/context';

let bound: AppContext | null = null;

export function bindPrint(ctx: AppContext): void {
  bound = ctx;
}

export function printContext(): AppContext | null {
  return bound;
}
