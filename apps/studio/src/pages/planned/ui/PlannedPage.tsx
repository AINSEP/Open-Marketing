import { Skeleton, useT } from '@jini-ai/ui';
import { ComingSoonPanel } from '@jini-ai/ui/admin-widgets';
import type { PlannedNavigationTarget } from '@open-marketing/contracts';
import { MONTH_MARKS, SKETCH_LAYOUT, sketchParts } from '../model/sketches.js';
import type { SketchLayout } from '../model/sketches.js';
import './planned.css';

const BAR = 'om-planned-bar';

/** A page the sidebar already shows: its sentence is in the page header, its layout is sketched here. */
export function PlannedPage(props: { readonly target: PlannedNavigationTarget }) {
  const t = useT();
  const layout = SKETCH_LAYOUT[props.target];
  return <section className="om-planned">
    <ComingSoonPanel label={t('Soon')} note={t('This page is not open yet.')}>
      <div className={'om-planned-sketch om-planned-sketch--' + layout} data-planned-sketch={props.target} aria-hidden="true">
        {sketchParts({ layout }).map(index => <Part key={index} layout={layout} index={index} />)}
      </div>
    </ComingSoonPanel>
  </section>;
}

function Part(props: { readonly layout: SketchLayout; readonly index: number }) {
  switch (props.layout) {
    case 'month': return <div className="om-planned-cell"><Skeleton className={BAR} width="40%" height={8} />{MONTH_MARKS.has(props.index) && <Skeleton className={BAR} width="100%" height={10} />}</div>;
    case 'list': return <div className="om-planned-row"><Skeleton className={BAR} width={28} height={28} radius="50%" /><div><Skeleton className={BAR} width="40%" height={10} /><Skeleton className={BAR} width="75%" height={8} /></div></div>;
    case 'tiles': return <div className="om-planned-tile"><Skeleton className={BAR} width={32} height={32} radius="50%" /><Skeleton className={BAR} width="60%" height={10} /><Skeleton className={BAR} width={56} height={18} radius={9} /></div>;
    case 'steps': return <div className="om-planned-step"><Skeleton className={BAR} width={24} height={24} radius="50%" /><div><Skeleton className={BAR} width="50%" height={10} /><Skeleton className={BAR} width="80%" height={8} /></div></div>;
    case 'report': return <Skeleton className={BAR} width="100%" height={24 + props.index * 14} />;
  }
}
