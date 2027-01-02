import { WebGLRenderer } from 'three';
import { yieldToUI } from './core/env';
import { Game } from './game';
import { PhysxWorld } from './physx/world';
import { loadTerrain } from './terrain/loadTerrain';
import { dom, showToast } from './ui/dom';

declare global {
  interface Window {
    /** Boot watchdog defined in index.html, so it also works if this bundle fails to load. */
    __skiAppReady: boolean;
    __showBootError(msg: string): void;
    __ski?: Game;
  }
}

async function boot(): Promise<void> {
  dom.canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    window.__skiAppReady = false;
    dom.loader.classList.remove('hidden');
    window.__showBootError('WebGL 컨텍스트가 손실되었습니다. 다시 시도해 주세요.');
  });

  // Antialiasing happens in the HDR render target, so the canvas itself does not need it.
  const renderer = new WebGLRenderer({ canvas: dom.canvas, antialias: false, powerPreference: 'high-performance' });
  if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) {
    throw new Error('이 기기의 GPU는 HDR 렌더링을 지원하지 않습니다.');
  }

  const field = await loadTerrain(
    (msg) => (dom.loaderMsg.textContent = msg),
    // While the terrain is being baked, so that it is hardly ever still on its way when the run starts.
    () => void PhysxWorld.fetchEngine().catch(() => {}), // `bringPhysx` reports it
  );
  dom.demAttr.textContent = field.usingDem
    ? 'Elevation: AWS Open Data Terrain Tiles / Mapzen (Everest · Himalaya)'
    : '가상 지형으로 실행 중 · 실제 에베레스트 지형을 받지 못했어요. 새로고침해 주세요.';

  dom.loaderMsg.textContent = '셰이더·장비·눈 입자 초기화 중...';
  await yieldToUI();
  const game = new Game(renderer, field);
  game.firstFrame();
  await yieldToUI();

  window.__skiAppReady = true;
  dom.loader.classList.add('hidden');
  if (!field.usingDem) showToast('실제 지형을 받지 못해 가상 지형으로 시작합니다 · 새로고침해 주세요', 'sketchy');
  if (import.meta.env.DEV) window.__ski = game;
  game.run();
  void game.bringPhysx();
}

boot().catch((err: unknown) => {
  console.error(err);
  window.__showBootError(err instanceof Error ? err.message : 'WebGL 초기화 중 오류 발생');
});
