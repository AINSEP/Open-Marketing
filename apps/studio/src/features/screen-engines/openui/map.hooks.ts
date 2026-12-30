import { useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { OpenUiHostContext } from './host.js';
import { loadMapLibrary } from './map-library.js';

export interface MapPlace { readonly name: string; readonly lat: number; readonly lng: number; readonly note?: string }
const maxPlaces = 100;

/** Model output: keep only places that are really on the globe. A half-streamed place has no coordinates yet. */
export function validPlaces({ places }: { places: unknown }): MapPlace[] {
  if (!Array.isArray(places)) return [];
  return places.flat().filter((value): value is MapPlace => isPlace({ value })).slice(0, maxPlaces);
}

function isPlace({ value }: { value: unknown }): boolean {
  const place = value as Partial<MapPlace> | null;
  return typeof place?.name === 'string' && within({ value: place.lat, limit: 90 }) && within({ value: place.lng, limit: 180 });
}

function within({ value, limit }: { value: unknown; limit: number }): boolean {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit;
}

type MapLibrary = Awaited<ReturnType<typeof loadMapLibrary>>;
type MapInstance = InstanceType<MapLibrary['Map']>;
type Drawn = { map: MapInstance; markers: { remove(): unknown }[] };

function drawPlaces({ library, drawn, places }: { library: MapLibrary; drawn: Drawn; places: readonly MapPlace[] }): void {
  drawn.markers.splice(0).forEach(marker => marker.remove());
  if (!places.length) return;
  const bounds = new library.LngLatBounds();
  for (const place of places) {
    const popup = new library.Popup().setText([place.name, place.note].filter(Boolean).join(': '));
    drawn.markers.push(new library.Marker().setLngLat([place.lng, place.lat]).setPopup(popup).addTo(drawn.map));
    bounds.extend([place.lng, place.lat]);
  }
  drawn.map.fitBounds(bounds, { padding: 40, maxZoom: 13, duration: 0 });
}

/** No WebGL, a blocked host or a bad style must say so instead of leaving a blank box. */
function openMap({ library, container, style, onFailure }: { library: MapLibrary; container: HTMLElement; style: string; onFailure(): void }): Drawn {
  let ready = false;
  const map = new library.Map({ container, style });
  map.on('load', () => { ready = true; });
  map.on('error', () => { if (!ready) onFailure(); });
  return { map, markers: [] };
}

type MapState = { drawn: Drawn; library: MapLibrary } | 'failed' | null;

/** The map and its library for as long as the component is shown with at least one place. */
function useOpenMap({ wanted, styleUrl, container }: { wanted: boolean; styleUrl: string | undefined; container: RefObject<HTMLDivElement | null> }) {
  const [state, setState] = useState<MapState>(null);
  useEffect(() => {
    if (!wanted || !styleUrl) return;
    let active = true;
    let opened: Drawn | undefined;
    const fail = (): void => { if (active) setState('failed'); };
    void loadMapLibrary().then(library => {
      if (!active || !container.current) return;
      opened = openMap({ library, container: container.current, style: styleUrl, onFailure: fail });
      setState({ drawn: opened, library });
    }).catch(fail);
    return () => { active = false; setState(null); opened?.map.remove(); };
  }, [wanted, styleUrl, container]);
  return state;
}

/** Creates the map once there is a place to show, so no tile is requested for an empty map. */
export function usePlacesMap({ places }: { places: readonly MapPlace[] }) {
  const host = useContext(OpenUiHostContext);
  const container = useRef<HTMLDivElement>(null);
  const state = useOpenMap({ wanted: places.length > 0 && !!host, styleUrl: host?.mapStyleUrl, container });
  const key = JSON.stringify(places);
  const latest = useMemo(() => JSON.parse(key) as MapPlace[], [key]);
  useEffect(() => {
    if (state && state !== 'failed') drawPlaces({ ...state, places: latest });
  }, [state, latest]);
  return { container, failed: state === 'failed' };
}
