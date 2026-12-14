import type { PlannedNavigationTarget } from '@open-marketing/contracts';

/** Layout sketches drawn with Jini skeleton bars; they promise a shape, never data. */
export type SketchLayout = 'list' | 'tiles' | 'steps' | 'report';

export const SKETCH_LAYOUT: Readonly<Record<PlannedNavigationTarget, SketchLayout>> = {
  '/connect': 'tiles',
  '/audience': 'list',
  '/inbox': 'list',
  '/automations': 'steps',
  '/reports': 'report',
};

/** How many repeated parts each layout draws. */
export const SKETCH_COUNT: Readonly<Record<SketchLayout, number>> = { list: 5, tiles: 6, steps: 3, report: 6 };

export interface SketchPart { readonly layout: SketchLayout; readonly index: number }

export function sketchParts({ layout }: { layout: SketchLayout }): readonly SketchPart[] {
  return Array.from({ length: SKETCH_COUNT[layout] }, (_, index) => ({ layout, index }));
}
