/** Markup comes exclusively from the checked-in Lucide constants, never external input. */
export function TopBarIcon(props: { markup: string }) {
  return <svg className="nav-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: props.markup }} />;
}
