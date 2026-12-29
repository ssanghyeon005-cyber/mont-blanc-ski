import { PhysxWorld } from '../src/physx/world';
import type { TerrainField } from '../src/terrain/terrainField';

/** The PhysX build only accepts browsers, so for the moment it starts, Node has to look like one. */
export async function physxInNode(field: TerrainField): Promise<PhysxWorld> {
  const { readFileSync } = await import(/* @vite-ignore */ 'node:fs' as string);
  const g = globalThis as unknown as { window?: unknown; process: { versions: object } };
  const versions = Object.getOwnPropertyDescriptor(g.process.versions, 'node')!;
  const hadWindow = 'window' in g;
  Object.defineProperty(g.process.versions, 'node', { value: undefined, configurable: true });
  if (!hadWindow) g.window = g;
  try {
    return await PhysxWorld.load(field, { wasmBinary: readFileSync('node_modules/physx-js-webidl/physx-js-webidl.wasm') });
  } finally {
    Object.defineProperty(g.process.versions, 'node', { ...versions, configurable: true });
    if (!hadWindow) delete g.window;
  }
}
