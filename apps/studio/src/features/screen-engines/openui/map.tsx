import { useT } from '@jini-ai/ui';
import { usePlacesMap, type MapPlace } from './map.hooks.js';

export const mapFailedWords = 'The map could not be loaded.';

/** Places on a map, with the same names as text so they can be read without the map. */
export function PlacesMap({ places }: { places: readonly MapPlace[] }) {
  const t = useT();
  const map = usePlacesMap({ places });
  return <figure data-om-map>
    {map.failed ? <p role="alert">{t(mapFailedWords)}</p>
      : places.length > 0 && <div ref={map.container} style={{ height: 320 }} />}
    <ul>{places.map(placeItem)}</ul>
  </figure>;
}

function placeItem(place: MapPlace) {
  return <li key={[place.name, place.lat, place.lng].join()}>{place.name}{place.note ? ': ' + place.note : ''}</li>;
}
