import {
  BackSide, CubeCamera, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry,
  WebGLCubeRenderTarget, type Texture, type WebGLRenderer, type WebGLRenderTarget,
} from 'three';
import atmosphereGlsl from '../shaders/atmosphere.glsl?raw';
import noiseGlsl from '../shaders/noise.glsl?raw';
import skyFrag from '../shaders/sky.frag.glsl?raw';
import type { SharedUniforms } from './lighting';

function skyMesh(shared: SharedUniforms, environment: boolean): Mesh {
  const material = new ShaderMaterial({
    uniforms: shared,
    defines: environment ? { ENVIRONMENT: 1 } : {},
    side: BackSide,
    depthWrite: false,
    depthTest: false,
    vertexShader: /* glsl */ `
      out vec3 vDir;
      void main() {
        vDir = position;
        // Rotation only: the dome is always centred on the eye.
        // Pinned to the far plane, so no near plane can clip it.
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww;
      }
    `,
    fragmentShader: [noiseGlsl, atmosphereGlsl, skyFrag].join('\n'),
  });
  const mesh = new Mesh(new SphereGeometry(50, 32, 20), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

export const createSky = (shared: SharedUniforms): Mesh => skyMesh(shared, false);

/**
 * The HDR sky, rendered into cube maps that light and reflect in everything else: what a photographed
 * HDRI would do, but matching the time of day, the weather and the clouds overhead.
 */
export class SkyEnvironment {
  private readonly scene = new Scene();
  private readonly cube = new WebGLCubeRenderTarget(64, {
    type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
  });
  private readonly camera = new CubeCamera(0.1, 100, this.cube);
  private readonly pmrem: PMREMGenerator;
  private filtered: WebGLRenderTarget | null = null;

  constructor(private readonly renderer: WebGLRenderer, shared: SharedUniforms) {
    this.scene.add(skyMesh(shared, true));
    this.pmrem = new PMREMGenerator(renderer);
  }

  /** Mip chain by roughness, for the snow shader. */
  get texture(): Texture {
    return this.cube.texture;
  }

  /** Render again after the light changed; returns the map for three's standard materials. */
  update(): Texture {
    this.camera.update(this.renderer, this.scene);
    this.filtered?.dispose();
    this.filtered = this.pmrem.fromCubemap(this.cube.texture);
    this.renderer.setRenderTarget(null);
    return this.filtered.texture;
  }
}
