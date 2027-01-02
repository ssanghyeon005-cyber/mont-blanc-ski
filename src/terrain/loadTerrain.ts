import { FAR_TILES, INNER_SPAN, INNER_TILES, OUTER_SPAN, OUTER_TILES } from '../config';
import { LOAD_QUALITY } from '../render/quality';
import { runBake } from './bakeClient';
import { loadDemMosaic, type DemMosaic } from './demLoader';
import { TerrainField } from './terrainField';

/**
 * Download elevation, then bake every grid and relief texture in parallel workers. Nothing waits for what it does not
 * need: the relief textures are baked during the download, and the far ranges may still be arriving during the bake.
 * `downloaded` is called once the network is free again.
 */
export async function loadTerrain(progress: (msg: string) => void, downloaded: () => void): Promise<TerrainField> {
  const total = 30;
  const jobs = 6;
  let done = 0;
  let baked = 0;
  let baking = false;
  const report = (): void =>
    progress(baking
      ? `설면 지형·요철 생성 중... ${Math.round((baked / jobs) * 100)}%`
      : `에베레스트 DEM 타일 불러오는 중 (${done}/${total})...`);
  const onTile = (): void => {
    done++;
    report();
  };
  const track = <T>(job: Promise<T>): Promise<T> =>
    job.then((r) => {
      baked++;
      report();
      return r;
    });
  report();

  const size = LOAD_QUALITY.detailSize;
  const details = Promise.all([
    track(runBake({ kind: 'detail', name: 'soft', size })),
    track(runBake({ kind: 'detail', name: 'sastrugi', size })),
    track(runBake({ kind: 'detail', name: 'grain', size })),
    track(runBake({ kind: 'detail', name: 'rock', size })),
  ]);
  details.catch(() => {}); // reported where it is awaited, which may be long after it failed

  const near = Promise.all([loadDemMosaic(INNER_TILES, onTile), loadDemMosaic(OUTER_TILES, onTile)]);
  // Only scenery: the game runs without it. Asked for last, so the playable ground arrives first.
  const ranges = loadDemMosaic(FAR_TILES, onTile).catch(() => null);
  void Promise.allSettled([near, ranges]).then(downloaded);
  let inner: DemMosaic | null = null;
  let outer: DemMosaic | null = null;
  try {
    [inner, outer] = await near;
  } catch (err) {
    console.warn('DEM 로딩 실패, 절차적 지형으로 폴백합니다:', err);
  }

  baking = true;
  report();
  const [innerGrid, outerGrid, [soft, sastrugi, grain, rock]] = await Promise.all([
    track(runBake({ kind: 'grid', dem: inner, size: LOAD_QUALITY.innerSize, span: INNER_SPAN, strength: 1 })),
    track(runBake({ kind: 'grid', dem: outer, size: LOAD_QUALITY.outerSize, span: OUTER_SPAN, strength: 1.5 })),
    details,
  ]);
  // Back to counting tiles: on a slow connection the far ones can take longer than the bake.
  baking = false;
  if (inner && done < total) report();
  const far = inner ? await ranges : null;
  return new TerrainField(innerGrid, outerGrid, { soft, sastrugi, grain, rock }, inner !== null, far);
}
