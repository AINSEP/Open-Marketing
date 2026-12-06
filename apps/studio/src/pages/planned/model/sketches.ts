import type { PlannedNavigationTarget } from '@open-marketing/contracts';

/** Layout sketches drawn with Jini skeleton bars; they promise a shape, never data. */
export type SketchLayout = 'month' | 'list' | 'tiles' | 'steps' | 'report';

export const SKETCH_LAYOUT: Readonly<Record<PlannedNavigationTarget, SketchLayout>> = {
  '/connect': 'tiles',
  '/calendar': 'month',
  '/audience': 'list',
  '/inbox': 'list',
  '/automations': 'steps',
  '/reports': 'report',
};

/** How many repeated parts each layout draws. */
export const SKETCH_COUNT: Readonly<Record<SketchLayout, number>> = { month: 28, list: 5, tiles: 6, steps: 3, report: 6 };

/** Month cells that carry a scheduled-post mark. */
export const MONTH_MARKS: ReadonlySet<number> = new Set([2, 9, 10, 16, 21, 25]);

export interface SketchPart { readonly layout: SketchLayout; readonly index: number }

export function sketchParts({ layout }: { layout: SketchLayout }): readonly SketchPart[] {
  return Array.from({ length: SKETCH_COUNT[layout] }, (_, index) => ({ layout, index }));
}
