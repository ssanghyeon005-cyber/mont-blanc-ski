import type { BakeRequest, BakeResponse } from './bake.worker';
import type { DetailTile } from './detailBake';
import type { BakedGrid } from './heightBake';
import BakeWorker from './bake.worker?worker&inline';

type ResultOf<R extends BakeRequest> = R extends { kind: 'grid' } ? BakedGrid : DetailTile;

/** Run one bake job in its own short-lived worker, keeping the page responsive while loading. */
export function runBake<R extends BakeRequest>(req: R): Promise<ResultOf<R>> {
  return new Promise((resolve, reject) => {
    const worker = new BakeWorker();
    worker.onmessage = (e: MessageEvent<BakeResponse>) => {
      worker.terminate();
      resolve(e.data as ResultOf<R>);
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || '지형 생성 워커 오류'));
    };
    worker.postMessage(req);
  });
}
