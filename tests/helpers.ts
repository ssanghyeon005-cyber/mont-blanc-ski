import { INNER_SPAN, OUTER_SPAN } from '../src/config';
import { bakeDetailTile } from '../src/terrain/detailBake';
import { bakeGrid } from '../src/terrain/heightBake';
import { TerrainField } from '../src/terrain/terrainField';

/** Small procedural world: same code path as the game's offline fallback, without DEM tiles. */
export function smallField(): TerrainField {
  const tile = (name: 'soft' | 'sastrugi' | 'grain' | 'rock') => bakeDetailTile(name, 128);
  return new TerrainField(
    bakeGrid(null, 512, INNER_SPAN, 1),
    bakeGrid(null, 256, OUTER_SPAN, 1.5),
    { soft: tile('soft'), sastrugi: tile('sastrugi'), grain: tile('grain'), rock: tile('rock') },
    false,
  );
}
