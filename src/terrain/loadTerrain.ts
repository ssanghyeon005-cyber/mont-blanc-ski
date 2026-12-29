import { FAR_TILES, INNER_SPAN, INNER_TILES, OUTER_SPAN, OUTER_TILES } from '../config';
import { LOAD_QUALITY } from '../render/quality';
import { runBake } from './bakeClient';
import { loadDemMosaic, type DemMosaic } from './demLoader';
import { TerrainField } from './terrainField';

/** Download elevation, then bake every grid and relief texture in parallel workers. */
export async function loadTerrain(progress: (msg: string) => void): Promise<TerrainField> {
  const total = 30;
  let done = 0;
  progress(`에베레스트 DEM 타일 불러오는 중 (0/${total})...`);
  const onTile = (): void => progress(`에베레스트 DEM 타일 불러오는 중 (${++done}/${total})...`);
  let inner: DemMosaic | null = null;
  let outer: DemMosaic | null = null;
  try {
    [inner, outer] = await Promise.all([loadDemMosaic(INNER_TILES, onTile), loadDemMosaic(OUTER_TILES, onTile)]);
  } catch (err) {
    console.warn('DEM 로딩 실패, 절차적 지형으로 폴백합니다:', err);
    inner = null;
    outer = null;
  }

  // Only scenery: the game runs without it.
  const far = inner ? await loadDemMosaic(FAR_TILES, onTile).catch(() => null) : null;

  const jobs = 6;
  let baked = 0;
  const track = <T>(job: Promise<T>): Promise<T> =>
    job.then((r) => {
      progress(`설면 지형·요철 생성 중... ${Math.round((++baked / jobs) * 100)}%`);
      return r;
    });
  progress('설면 지형·요철 생성 중... 0%');
  const size = LOAD_QUALITY.detailSize;
  const [innerGrid, outerGrid, soft, sastrugi, grain, rock] = await Promise.all([
    track(runBake({ kind: 'grid', dem: inner, size: LOAD_QUALITY.innerSize, span: INNER_SPAN, strength: 1 })),
    track(runBake({ kind: 'grid', dem: outer, size: LOAD_QUALITY.outerSize, span: OUTER_SPAN, strength: 1.5 })),
    track(runBake({ kind: 'detail', name: 'soft', size })),
    track(runBake({ kind: 'detail', name: 'sastrugi', size })),
    track(runBake({ kind: 'detail', name: 'grain', size })),
    track(runBake({ kind: 'detail', name: 'rock', size })),
  ]);
  return new TerrainField(innerGrid, outerGrid, { soft, sastrugi, grain, rock }, inner !== null, far);
}
