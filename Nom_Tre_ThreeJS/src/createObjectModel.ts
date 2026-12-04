import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ProceduralModelOptions = {
  wireframe?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  textureSize?: number;
  textureAnisotropy?: number;
  qualityPriority?: 'reference-fidelity' | 'balanced';
};

export type ProceduralModelRuntime = {
  nodes: Record<string, THREE.Object3D>;
  meshes: Record<string, THREE.Mesh>;
  sockets: Record<string, THREE.Object3D>;
  colliders: Record<string, unknown>;
  destructionGroups: Record<string, THREE.Object3D[]>;
};

type SculptMaterialSpec = Record<string, any>;

function buildTubeGeometry(
  path: { points: [number, number, number][]; radius?: number; radialSegments?: number; closed?: boolean },
): THREE.TubeGeometry {
  const vectors = path.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(vectors, path.closed ?? false);
  const tubularSegments = Math.max(8, path.points.length * 6);
  return new THREE.TubeGeometry(curve, tubularSegments, path.radius ?? 0.05, path.radialSegments ?? 8, path.closed ?? false);
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function readLayerNumber(value: unknown, keys: string[], fallback: number): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      if (typeof record[key] === 'number') return record[key] as number;
    }
  }
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = /^#[0-9a-f]{3}$/i.test(hex)
    ? '#' + hex.slice(1).split('').map((part) => part + part).join('')
    : hex;
  const value = /^#[0-9a-f]{6}$/i.test(normalized) ? Number.parseInt(normalized.slice(1), 16) : 0x8a7a5f;
  return [clampAlbedoChannel((value >> 16) & 255), clampAlbedoChannel((value >> 8) & 255), clampAlbedoChannel(value & 255)];
}

function materialPalette(spec: SculptMaterialSpec): string[] {
  const palette = spec.colorVariation?.palette;
  if (Array.isArray(palette) && palette.length > 0) return palette.filter((value) => typeof value === 'string');
  const secondary = spec.albedo?.secondary;
  const colors = [spec.baseColor ?? spec.color ?? spec.albedo?.dominant, ...(Array.isArray(secondary) ? secondary : [])];
  return colors.filter((value): value is string => typeof value === 'string' && value.startsWith('#'));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampAlbedoChannel(value: number): number {
  return Math.max(30, Math.min(240, Math.round(value)));
}

function clampPbrF0(value: number): number {
  return Math.max(0.02, Math.min(1, value));
}

function clampPbrIor(value: number): number {
  return Math.max(1, Math.min(2.5, value));
}

function clampPbrMetalness(value: number): number {
  return value >= 0.5 ? 1 : 0;
}

function clampedAlbedoColor(spec: SculptMaterialSpec): THREE.Color {
  const source = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  // setStyle with an explicit SRGBColorSpace, NOT the numeric constructor.
  //
  // `new THREE.Color(r, g, b)` treats its arguments as LINEAR working-space components,
  // while an authored `baseColor` hex is sRGB. Feeding one to the other skipped the
  // transfer function and lifted every dark albedo: #2e2a28, authored as a near-black
  // vinyl, rendered at roughly sRGB 0.46 — a mid grey. The error is largest exactly where
  // it matters most, because the transfer curve is steepest near black.
  return new THREE.Color().setStyle(source, THREE.SRGBColorSpace);
}

function smoothCurve(value: number): number {
  return value * value * (3 - 2 * value);
}

function periodicHash(x: number, y: number, seed: number, periodX: number, periodY: number): number {
  const wrappedX = ((x % periodX) + periodX) % periodX;
  const wrappedY = ((y % periodY) + periodY) % periodY;
  let value = Math.imul(wrappedX + seed * 17, 374761393) ^ Math.imul(wrappedY + seed * 31, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u: number, v: number, seed: number, periodX: number, periodY: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smoothCurve(x - x0);
  const ty = smoothCurve(y - y0);
  const a = periodicHash(x0, y0, seed, periodX, periodY);
  const b = periodicHash(x0 + 1, y0, seed, periodX, periodY);
  const c = periodicHash(x0, y0 + 1, seed, periodX, periodY);
  const d = periodicHash(x0 + 1, y0 + 1, seed, periodX, periodY);
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(a, b, tx), THREE.MathUtils.lerp(c, d, tx), ty);
}

type SurfaceBand = {
  frequency: number;
  amplitude: number;
  stretchX: number;
  stretchY: number;
  ridge: boolean;
};

function surfaceBands(spec: SculptMaterialSpec): SurfaceBand[] {
  const source = Array.isArray(spec.surfaceFrequencyBands) ? spec.surfaceFrequencyBands : [];
  const parsed = source.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const band = item as Record<string, unknown>;
    const frequency = typeof band.frequency === 'number' ? band.frequency : 0;
    const amplitude = typeof band.amplitude === 'number' ? band.amplitude : 0;
    if (frequency <= 0 || amplitude <= 0) return [];
    const stretch = Array.isArray(band.stretch) ? band.stretch : [1, 1];
    const description = `${String(band.pattern ?? '')} ${String(band.role ?? '')}`.toLowerCase();
    return [{
      frequency,
      amplitude,
      stretchX: typeof stretch[0] === 'number' ? Math.max(0.1, stretch[0]) : 1,
      stretchY: typeof stretch[1] === 'number' ? Math.max(0.1, stretch[1]) : 1,
      ridge: /(ridge|groove|grain|fiber|striated|crack)/.test(description),
    }];
  });
  return parsed.length > 0 ? parsed : [
    { frequency: 2, amplitude: 0.42, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 12, amplitude: 0.22, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 56, amplitude: 0.08, stretchX: 1, stretchY: 1, ridge: false },
  ];
}

function sampleSurface(u: number, v: number, bands: SurfaceBand[], seed: number): number {
  let value = 0;
  let weight = 0;
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index];
    const periodX = Math.max(1, Math.round(band.frequency * band.stretchX));
    const periodY = Math.max(1, Math.round(band.frequency * band.stretchY));
    let sample = periodicValueNoise(u, v, seed + index * 1013, periodX, periodY);
    if (band.ridge) sample = 1 - Math.abs(sample * 2 - 1);
    value += sample * band.amplitude;
    weight += band.amplitude;
  }
  return weight > 0 ? clamp01(value / weight) : 0.5;
}

function mixPalette(colors: [number, number, number][], value: number): [number, number, number] {
  if (colors.length === 1) return colors[0];
  const scaled = clamp01(value) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(scaled));
  const mix = scaled - index;
  const a = colors[index];
  const b = colors[index + 1];
  return [
    Math.round(THREE.MathUtils.lerp(a[0], b[0], mix)),
    Math.round(THREE.MathUtils.lerp(a[1], b[1], mix)),
    Math.round(THREE.MathUtils.lerp(a[2], b[2], mix)),
  ];
}

type ColorGradientStop = { offset: number; color: string };
type ColorGradientSpec = {
  type: 'linear' | 'radial';
  axis: [number, number];
  stops: ColorGradientStop[];
};

function parseRgba(value: string): [number, number, number] {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value);
  if (!match) return [138, 122, 95];
  return [clampAlbedoChannel(Number(match[1])), clampAlbedoChannel(Number(match[2])), clampAlbedoChannel(Number(match[3]))];
}

// Analytical per-pixel gradient sample. The extraction schema's colorGradient carries
// exact rgba(...) stop colors (see extract_part_color_recipe.py), so this samples the
// same trend directly in JS math rather than round-tripping through a Canvas 2D
// createLinearGradient/createRadialGradient object — same visual result, and it composes
// directly with the existing noise/height-correlated colorVariation blend below.
function sampleColorGradient(gradient: ColorGradientSpec, u: number, v: number): [number, number, number] {
  const stops = gradient.stops.length >= 2 ? gradient.stops : [{ offset: 0, color: 'rgba(138,122,95,1)' }, { offset: 1, color: 'rgba(138,122,95,1)' }];
  let t: number;
  if (gradient.type === 'radial') {
    const [cx, cy] = gradient.axis;
    const dx = u - cx;
    const dy = v - cy;
    const maxRadius = Math.max(0.001, Math.hypot(Math.max(cx, 1 - cx), Math.max(cy, 1 - cy)));
    t = clamp01(Math.hypot(dx, dy) / maxRadius);
  } else {
    const [ax, ay] = gradient.axis;
    const projection = (u - 0.5) * ax + (v - 0.5) * ay;
    const maxProjection = 0.5 * (Math.abs(ax) + Math.abs(ay)) || 0.5;
    t = clamp01(projection / maxProjection + 0.5);
  }
  const scaled = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.max(0, Math.floor(scaled)));
  const mix = scaled - index;
  const a = parseRgba(stops[index].color);
  const b = parseRgba(stops[index + 1].color);
  return [
    THREE.MathUtils.lerp(a[0], b[0], mix),
    THREE.MathUtils.lerp(a[1], b[1], mix),
    THREE.MathUtils.lerp(a[2], b[2], mix),
  ];
}

function writePixel(data: Uint8ClampedArray, offset: number, red: number, green: number, blue: number): void {
  data[offset] = Math.max(0, Math.min(255, Math.round(red)));
  data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
  data[offset + 2] = Math.max(0, Math.min(255, Math.round(blue)));
  data[offset + 3] = 255;
}

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function createMapTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [2, 2];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 2,
    typeof repeat[1] === 'number' ? repeat[1] : 2,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

type ProceduralTextureSet = {
  albedo: THREE.Texture;
  roughness: THREE.Texture;
  height: THREE.Texture;
  normal: THREE.Texture;
  ao: THREE.Texture;
  source: 'reference-pixel-extraction' | 'procedural';
};

function referenceMapUrl(spec: SculptMaterialSpec, channel: string): string | null {
  const reference = spec.referencePbr;
  if (!reference || typeof reference !== 'object') return null;
  if (reference.usable === false) return null;
  const confidence = typeof reference.confidence === 'number'
    ? reference.confidence
    : (typeof reference.estimatedFidelity === 'number' ? reference.estimatedFidelity : 0);
  const threshold = typeof reference.targetThreshold === 'number' ? reference.targetThreshold : 0.7;
  if (confidence < threshold) return null;
  const maps = reference.maps;
  if (!maps || typeof maps !== 'object') return null;
  const map = (maps as Record<string, unknown>)[channel];
  if (!map || typeof map !== 'object') return null;
  const record = map as Record<string, unknown>;
  const url = typeof record.url === 'string' && record.url.trim() ? record.url : record.path;
  return typeof url === 'string' && url.trim() ? url : null;
}

function createLoadedMapTexture(
  url: string,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.Texture {
  const texture = new THREE.TextureLoader().load(url);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [1, 1];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 1,
    typeof repeat[1] === 'number' ? repeat[1] : 1,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

function makeReferenceTextureSet(spec: SculptMaterialSpec, options: ProceduralModelOptions): ProceduralTextureSet | null {
  const albedo = referenceMapUrl(spec, 'albedo');
  const roughness = referenceMapUrl(spec, 'roughness');
  const height = referenceMapUrl(spec, 'height');
  const normal = referenceMapUrl(spec, 'normal');
  const ao = referenceMapUrl(spec, 'ao');
  if (!albedo || !roughness || !height || !normal || !ao) return null;
  return {
    albedo: createLoadedMapTexture(albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createLoadedMapTexture(roughness, THREE.NoColorSpace, spec, options),
    height: createLoadedMapTexture(height, THREE.NoColorSpace, spec, options),
    normal: createLoadedMapTexture(normal, THREE.NoColorSpace, spec, options),
    ao: createLoadedMapTexture(ao, THREE.NoColorSpace, spec, options),
    source: 'reference-pixel-extraction',
  };
}

function makeProceduralTextureSet(
  id: string,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): ProceduralTextureSet | null {
  if (typeof document === 'undefined') return null;
  const qualityFirst = (options.qualityPriority ?? 'reference-fidelity') === 'reference-fidelity';
  const requested = options.textureSize ?? spec.textureResolution;
  const requestedSize = typeof requested === 'number' && Number.isFinite(requested)
    ? requested
    : (qualityFirst ? 1024 : 512);
  const size = Math.max(256, Math.min(2048, 2 ** Math.round(Math.log2(requestedSize))));
  const canvases = {
    albedo: makeCanvas(size),
    roughness: makeCanvas(size),
    height: makeCanvas(size),
    normal: makeCanvas(size),
    ao: makeCanvas(size),
  };
  const contexts = {
    albedo: canvases.albedo.getContext('2d'),
    roughness: canvases.roughness.getContext('2d'),
    height: canvases.height.getContext('2d'),
    normal: canvases.normal.getContext('2d'),
    ao: canvases.ao.getContext('2d'),
  };
  if (!contexts.albedo || !contexts.roughness || !contexts.height || !contexts.normal || !contexts.ao) return null;
  const images = {
    albedo: contexts.albedo.createImageData(size, size),
    roughness: contexts.roughness.createImageData(size, size),
    height: contexts.height.createImageData(size, size),
    normal: contexts.normal.createImageData(size, size),
    ao: contexts.ao.createImageData(size, size),
  };
  const seed = hashString(id);
  const bands = surfaceBands(spec);
  const heightField = new Float32Array(size * size);
  const roughnessField = new Float32Array(size * size);
  const palette = materialPalette(spec);
  const fallback = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  const colors = (palette.length >= 2 ? palette : [fallback, '#6E614B', '#A08F70']).map(hexToRgb);
  const baseRoughness = clamp01(readLayerNumber(spec.roughness, ['base'], 0.76));
  const roughnessVariation = clamp01(readLayerNumber(spec.roughness, ['variation'], 0.18));
  const colorAmplitude = clamp01(readLayerNumber(spec.colorVariation, ['amplitude', 'variation'], 0.18));
  const heightCorrelation = clamp01(readLayerNumber(spec.colorVariation, ['heightCorrelation'], 0.3));
  const colorGradient: ColorGradientSpec | undefined = spec.colorGradient;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const index = y * size + x;
      const height = sampleSurface(u, v, bands, seed + 101);
      const roughNoise = sampleSurface(u, v, bands, seed + 7001);
      const colorNoise = sampleSurface(u, v, bands, seed + 15013);
      heightField[index] = height;
      roughnessField[index] = clamp01(baseRoughness + (roughNoise - 0.5) * roughnessVariation * 2);
      let color: [number, number, number];
      if (colorGradient) {
        // Evidence-derived spatial gradient (Plan 1.3 Workstream C) takes priority
        // over the noise-based palette blend below — it is a measured trend, not a guess.
        color = sampleColorGradient(colorGradient, u, v);
      } else {
        const paletteValue = clamp01(
          0.5 + (colorNoise - 0.5) * colorAmplitude * 2 + (height - 0.5) * heightCorrelation
        );
        color = mixPalette(colors, paletteValue);
      }
      writePixel(images.albedo.data, index * 4, color[0], color[1], color[2]);
    }
  }
  const normalStrength = Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35));
  const aoStrength = clamp01(readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35));
  for (let y = 0; y < size; y += 1) {
    const up = ((y - 1 + size) % size) * size;
    const down = ((y + 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const left = (x - 1 + size) % size;
      const right = (x + 1) % size;
      const index = y * size + x;
      const center = heightField[index];
      const dx = (heightField[y * size + right] - heightField[y * size + left]) * normalStrength * 6;
      const dy = (heightField[down + x] - heightField[up + x]) * normalStrength * 6;
      const inverseLength = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const normalX = -dx * inverseLength;
      const normalY = -dy * inverseLength;
      const normalZ = inverseLength;
      const neighborAverage = (
        heightField[y * size + left] + heightField[y * size + right]
        + heightField[up + x] + heightField[down + x]
      ) * 0.25;
      const cavity = Math.max(0, neighborAverage - center);
      const ao = clamp01(1 - aoStrength * (cavity * 12 + (1 - center) * 0.16));
      const offset = index * 4;
      const heightByte = center * 255;
      const roughnessByte = roughnessField[index] * 255;
      writePixel(images.height.data, offset, heightByte, heightByte, heightByte);
      writePixel(images.roughness.data, offset, roughnessByte, roughnessByte, roughnessByte);
      writePixel(
        images.normal.data, offset,
        (normalX * 0.5 + 0.5) * 255,
        (normalY * 0.5 + 0.5) * 255,
        (normalZ * 0.5 + 0.5) * 255,
      );
      writePixel(images.ao.data, offset, ao * 255, ao * 255, ao * 255);
    }
  }
  contexts.albedo.putImageData(images.albedo, 0, 0);
  contexts.roughness.putImageData(images.roughness, 0, 0);
  contexts.height.putImageData(images.height, 0, 0);
  contexts.normal.putImageData(images.normal, 0, 0);
  contexts.ao.putImageData(images.ao, 0, 0);
  return {
    albedo: createMapTexture(canvases.albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createMapTexture(canvases.roughness, THREE.NoColorSpace, spec, options),
    height: createMapTexture(canvases.height, THREE.NoColorSpace, spec, options),
    normal: createMapTexture(canvases.normal, THREE.NoColorSpace, spec, options),
    ao: createMapTexture(canvases.ao, THREE.NoColorSpace, spec, options),
    source: 'procedural',
  };
}

function createSculptMaterial(id: string, spec: SculptMaterialSpec, options: ProceduralModelOptions, denseComponent = false): THREE.MeshPhysicalMaterial {
  // A material that declares -- with evidence -- that its subject carries no texture
  // detail gets NO texture set. Synthesising one anyway is not a harmless default: the
  // branch below then forces color to white and roughness to 1 and reads both from the
  // generated maps, so the authored albedo and the reference-derived roughness are both
  // discarded, and the model gains mottling the reference does not have. Measured on the
  // tuxedo cat, whose black fur rendered as speckled grey-and-white from a palette that
  // only ever described two flat regions.
  const textureless = (spec.textureless as { declared?: boolean } | undefined)?.declared === true;
  const textures = textureless
    ? null
    : makeReferenceTextureSet(spec, options) ?? makeProceduralTextureSet(id, spec, options);
  const material = new THREE.MeshPhysicalMaterial({
    color: textures ? 0xffffff : clampedAlbedoColor(spec),
    roughness: textures ? 1 : clamp01(readLayerNumber(spec.roughness, ['base'], 0.76)),
    metalness: clampPbrMetalness(readLayerNumber(spec.metalness, ['base'], 0.0)),
    clearcoat: clamp01(readLayerNumber(spec.clearcoat, ['base', 'amount'], 0)),
    clearcoatRoughness: clamp01(readLayerNumber(spec.clearcoatRoughness, ['base'], 0.25)),
    transmission: clamp01(readLayerNumber(spec.transmission, ['base', 'amount'], 0)),
    ior: clampPbrIor(readLayerNumber(spec.ior, ['base', 'value'], 1.5)),
    thickness: Math.max(0, readLayerNumber(spec.thickness, ['base', 'amount'], 0)),
    attenuationDistance: Math.max(0.001, readLayerNumber(spec.attenuationDistance, ['base', 'value'], Infinity)),
    attenuationColor: new THREE.Color(typeof spec.attenuationColor === 'string' ? spec.attenuationColor : '#ffffff'),
    sheen: clamp01(readLayerNumber(spec.sheen, ['base', 'amount'], 0)),
    sheenColor: new THREE.Color(typeof spec.sheenColor === 'string' ? spec.sheenColor : '#ffffff'),
    sheenRoughness: clamp01(readLayerNumber(spec.sheenRoughness, ['base'], 1.0)),
    iridescence: clamp01(readLayerNumber(spec.iridescence, ['base', 'amount'], 0)),
    iridescenceIOR: clampPbrIor(readLayerNumber(spec.iridescenceIOR, ['base', 'value'], 1.3)),
    anisotropy: clamp01(readLayerNumber(spec.anisotropy, ['base', 'amount'], 0)),
    anisotropyRotation: readLayerNumber(spec.anisotropy, ['rotation'], 0),
    specularIntensity: clampPbrF0(readLayerNumber(spec.specularF0 ?? spec.f0 ?? spec.specularIntensity, ['base', 'value'], 1.0)),
    specularColor: new THREE.Color(typeof spec.specularColor === 'string' ? spec.specularColor : '#ffffff'),
    emissive: new THREE.Color(typeof spec.emissive === 'string' ? spec.emissive : '#000000'),
    emissiveIntensity: Math.max(0, readLayerNumber(spec.emissiveIntensity, ['base'], 1.0)),
    opacity: clamp01(readLayerNumber(spec.opacity, ['base'], 1)),
    transparent: readLayerNumber(spec.transmission, ['base', 'amount'], 0) > 0 || readLayerNumber(spec.opacity, ['base'], 1) < 1,
    alphaTest: Math.max(0, readLayerNumber(spec.alpha, ['cutoff', 'alphaTest'], 0)),
    wireframe: options.wireframe ?? false,
    side: spec.doubleSided === true ? THREE.DoubleSide : THREE.FrontSide,
    flatShading: spec.flatShading === true,
  });
  if (textures) {
    material.map = textures.albedo;
    material.roughnessMap = textures.roughness;
    material.normalMap = textures.normal;
    material.normalScale.setScalar(Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35)));
    material.aoMap = textures.ao;
    material.aoMap.channel = 0;
    material.aoMapIntensity = readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35);
    const denseMesh = denseComponent || spec.denseMesh === true || spec.geometryDensity === 'dense' || spec.topologyClass === 'dense';
    const bumpScale = Math.max(0, readLayerNumber(spec.bump, ['amplitude', 'strength'], 0));
    const effectiveBumpScale = denseMesh ? Math.max(0.05, bumpScale) : bumpScale;
    if (effectiveBumpScale > 0) {
      material.bumpMap = textures.height;
      material.bumpScale = effectiveBumpScale;
    }
    const displacementScale = Math.max(0, readLayerNumber(spec.displacement, ['amplitude', 'strength'], 0));
    const effectiveDisplacementScale = denseMesh ? Math.max(0.005, displacementScale) : displacementScale;
    if (effectiveDisplacementScale > 0) {
      material.displacementMap = textures.height;
      material.displacementScale = effectiveDisplacementScale;
      material.displacementBias = -effectiveDisplacementScale * 0.5;
    }
  }
  material.envMapIntensity = readLayerNumber(spec, ['envMapIntensity'], 0.8);
  material.userData.sculptMaterial = spec;
  material.userData.proceduralMapsIndependent = true;
  material.userData.pbrConstraints = { albedoRange: [30, 240], binaryMetalness: true, f0Range: [0.02, 1], iorRange: [1, 2.5] };
  material.userData.pbrTextureSource = textures?.source ?? 'flat-fallback';
  material.userData.referencePbr = spec.referencePbr ?? null;
  material.userData.referenceMaterialId = spec.referenceMaterialId ?? spec.materialReference?.profileId ?? null;
  material.userData.materialEvidence = spec.materialEvidence ?? null;
  material.userData.validationViews = spec.materialReference?.validationViews ?? [];
  material.needsUpdate = true;
  return material;
}

type AttachmentEndpoint = {
  start: THREE.Vector3;
  midpoint: THREE.Vector3;
  quaternion: THREE.Quaternion;
  length: number;
  baseRadius: number;
  endRadius: number;
};

function readVector3(value: unknown, fallback: [number, number, number]): THREE.Vector3 {
  if (Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')) {
    return new THREE.Vector3(value[0], value[1], value[2]);
  }
  return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function makeAttachmentEndpoint(attachment: unknown): AttachmentEndpoint | null {
  if (!attachment || typeof attachment !== 'object') return null;
  const record = attachment as Record<string, unknown>;
  const start = readVector3(record.localStart, [0, 0, 0]);
  const end = readVector3(record.localEnd, [0, 1, 0]);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length <= 0.0001) return null;
  const direction = delta.clone().normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  const baseRadius = Math.max(0.005, readNumber(record.baseRadius, 0.06));
  const endRadius = Math.max(0.003, readNumber(record.endRadius, baseRadius * 0.55));
  return {
    start,
    midpoint: delta.multiplyScalar(0.5),
    quaternion,
    length,
    baseRadius,
    endRadius,
  };
}

// Generated from ObjectSculptSpec target: Nom Tre
// Sculpt build pass: blockout
// This factory is intentionally pass-gated. Finish browser screenshot review before unlocking deeper passes.
export function createNomTreModel(options: ProceduralModelOptions = {}): THREE.Group {
  const root = new THREE.Group();
  root.name = "Nom Tre";
  root.userData.reconstructionEvidence = {"itemFamily": null, "subtype": null, "componentAdapter": null, "route": null, "exactnessTier": null, "referenceCamera": {"solved": false, "fovDegrees": 40.0, "aspect": 1.0, "orientation": {"yaw": 0.0, "pitch": 0.0, "roll": 0.0}, "positionHint": [0.0, 0.0, 3.0], "note": "For likeness work, solve the reference camera (forge/stage1_intake/solve_camera_pose.py) so the review render aligns with the photo and the reference can be projected. Confirm by overlay review."}, "approximationNotes": []};
  root.userData.materialPipeline = {};
  root.userData.materialReferenceRegistry = null;

  const materialMap: Record<string, THREE.Material> = {};
  materialMap["bamboo-rod"] = createSculptMaterial(
    "bamboo-rod",
    {"id": "bamboo-rod", "name": "Dried bamboo rod (satin)", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#D39445", "color": "#D39445", "albedo": {"dominant": "#D39445", "secondary": ["#E8AE5C", "#B9772E"], "samplingNotes": "Albedo estimated from mid-tones of ref/nom_front.png with baked highlight/shadow removed."}, "colorVariation": {"palette": ["#D39445", "#E8AE5C", "#B9772E"], "pattern": "fibre-streak along rod length", "amplitude": 0.08, "heightCorrelation": 0.1}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.42, "role": "broad color and height breakup"}, {"id": "meso", "frequency": 12.0, "amplitude": 0.22, "role": "ridges, pores, grain, dents, or equivalent visible relief"}, {"id": "micro", "frequency": 56.0, "amplitude": 0.08, "role": "highlight breakup visible under grazing light"}], "roughness": {"base": 0.48, "variation": 0.08, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings and rod ends"}, "metalness": {"base": 0.0, "variation": 0.0}, "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.25, "scale": 24.0, "space": "tangent"}, "bump": {"pattern": "none", "amplitude": 0.0, "scale": 1.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"base": 0.85, "map": "independent-procedural-field", "localResponse": "darker where hoops cross ribs and inside the collar coils"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "bamboo-rod-crossing-ao", "region": "rib x hoop crossings", "roughness": 0.62, "aoDarken": 0.18, "notes": "contact darkening under lashings"}, {"id": "bamboo-rod-fibre-streak", "region": "along rod length", "colorJitter": 0.06, "pattern": "longitudinal streak", "notes": "bamboo fibre grain"}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"usable": true, "confidence": 0.86, "maps": {"albedo": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_albedo.png", "url": "material-evidence/rim/rim_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_roughness.png", "url": "material-evidence/rim/rim_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_height.png", "url": "material-evidence/rim/rim_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_normal.png", "url": "material-evidence/rim/rim_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_ao.png", "url": "material-evidence/rim/rim_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "palette": ["#EA9B44", "#F7B764", "#C87C2F", "#A15A17", "#F0D3AD"], "source": "material-evidence/crop-rim.png", "finishNote": "analyze_texture classed the crop 'gem-metal' (metalness 0.75) from specular streaks on round rods; rejected by observation: dried bamboo is a dielectric, so metalness stays 0 and only the palette is used."}},
    options
  );
  materialMap["rattan-lashing"] = createSculptMaterial(
    "rattan-lashing",
    {"id": "rattan-lashing", "name": "Rattan lashing strip", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#B9772E", "color": "#B9772E", "albedo": {"dominant": "#B9772E", "secondary": ["#C98A3C", "#9C6224"], "samplingNotes": "Albedo estimated from mid-tones of ref/nom_front.png with baked highlight/shadow removed."}, "colorVariation": {"palette": ["#B9772E", "#C98A3C", "#9C6224"], "pattern": "fibre-streak along rod length", "amplitude": 0.08, "heightCorrelation": 0.1}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.42, "role": "broad color and height breakup"}, {"id": "meso", "frequency": 12.0, "amplitude": 0.22, "role": "ridges, pores, grain, dents, or equivalent visible relief"}, {"id": "micro", "frequency": 56.0, "amplitude": 0.08, "role": "highlight breakup visible under grazing light"}], "roughness": {"base": 0.62, "variation": 0.08, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings and rod ends"}, "metalness": {"base": 0.0, "variation": 0.0}, "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.35, "scale": 24.0, "space": "tangent"}, "bump": {"pattern": "none", "amplitude": 0.0, "scale": 1.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"base": 0.85, "map": "independent-procedural-field", "localResponse": "darker where hoops cross ribs and inside the collar coils"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "rattan-lashing-crossing-ao", "region": "rib x hoop crossings", "roughness": 0.62, "aoDarken": 0.18, "notes": "contact darkening under lashings"}, {"id": "rattan-lashing-fibre-streak", "region": "along rod length", "colorJitter": 0.06, "pattern": "longitudinal streak", "notes": "bamboo fibre grain"}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"usable": true, "confidence": 0.86, "maps": {"albedo": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_albedo.png", "url": "material-evidence/rim/rim_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_roughness.png", "url": "material-evidence/rim/rim_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_height.png", "url": "material-evidence/rim/rim_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_normal.png", "url": "material-evidence/rim/rim_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\rim\\rim_ao.png", "url": "material-evidence/rim/rim_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "palette": ["#EA9B44", "#F7B764", "#C87C2F", "#A15A17", "#F0D3AD"], "source": "material-evidence/crop-rim.png", "finishNote": "analyze_texture classed the crop 'gem-metal' (metalness 0.75) from specular streaks on round rods; rejected by observation: dried bamboo is a dielectric, so metalness stays 0 and only the palette is used."}},
    options
  );
  materialMap["rattan-coil"] = createSculptMaterial(
    "rattan-coil",
    {"id": "rattan-coil", "name": "Coiled rattan collar", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#C98A3C", "color": "#C98A3C", "albedo": {"dominant": "#C98A3C", "secondary": ["#DDA052", "#A86A26"], "samplingNotes": "Albedo estimated from mid-tones of ref/nom_front.png with baked highlight/shadow removed."}, "colorVariation": {"palette": ["#C98A3C", "#DDA052", "#A86A26"], "pattern": "fibre-streak along rod length", "amplitude": 0.08, "heightCorrelation": 0.1}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.42, "role": "broad color and height breakup"}, {"id": "meso", "frequency": 12.0, "amplitude": 0.22, "role": "ridges, pores, grain, dents, or equivalent visible relief"}, {"id": "micro", "frequency": 56.0, "amplitude": 0.08, "role": "highlight breakup visible under grazing light"}], "roughness": {"base": 0.55, "variation": 0.08, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings and rod ends"}, "metalness": {"base": 0.0, "variation": 0.0}, "normal": {"pattern": "derived-from-independent-height-field", "strength": 0.3, "scale": 24.0, "space": "tangent"}, "bump": {"pattern": "none", "amplitude": 0.0, "scale": 1.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"base": 0.85, "map": "independent-procedural-field", "localResponse": "darker where hoops cross ribs and inside the collar coils"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "rattan-coil-crossing-ao", "region": "rib x hoop crossings", "roughness": 0.62, "aoDarken": 0.18, "notes": "contact darkening under lashings"}, {"id": "rattan-coil-fibre-streak", "region": "along rod length", "colorJitter": 0.06, "pattern": "longitudinal streak", "notes": "bamboo fibre grain"}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"usable": true, "confidence": 0.86, "maps": {"albedo": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\collar\\collar_albedo.png", "url": "material-evidence/collar/collar_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\collar\\collar_roughness.png", "url": "material-evidence/collar/collar_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\collar\\collar_height.png", "url": "material-evidence/collar/collar_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\collar\\collar_normal.png", "url": "material-evidence/collar/collar_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "E:\\Chup_Ca\\Nom_Tre_ThreeJS\\material-evidence\\collar\\collar_ao.png", "url": "material-evidence/collar/collar_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "palette": ["#DD913E", "#F3B25F", "#C37323", "#A6560C", "#FBD28D"], "source": "material-evidence/crop-collar.png", "finishNote": "analyze_texture classed the crop 'gem-metal' (metalness 0.75) from specular streaks on round rods; rejected by observation: dried bamboo is a dielectric, so metalness stays 0 and only the palette is used."}},
    options
  );

  const nodes: Record<string, THREE.Object3D> = { root };
  const meshes: Record<string, THREE.Mesh> = {};
  const sockets: Record<string, THREE.Object3D> = {};
  const colliders: Record<string, unknown> = {};
  const destructionGroups: Record<string, THREE.Object3D[]> = {};

  const attachment_base_rim_0 = null;
  const endpoint_base_rim_0 = makeAttachmentEndpoint(attachment_base_rim_0);
  const node_base_rim_0 = new THREE.Group();
  node_base_rim_0.name = "Base rim hoop__pivot";
  node_base_rim_0.scale.set(1, 1, 1);
  if (endpoint_base_rim_0) {
    node_base_rim_0.position.copy(endpoint_base_rim_0.start);
    node_base_rim_0.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_base_rim_0.position.set(0.0, 0.012, 0.0);
    node_base_rim_0.rotation.set(0.0, 0.0, 0.0);
  }
  node_base_rim_0.userData.sculptComponent = {"id": "base-rim", "name": "Base rim hoop", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.85, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Thick closed rim hoop: a circular spine swept by a round section.", "geometryDescriptor": {"topologyIntent": "Thick closed rim hoop: a circular spine swept by a round section.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.32, 0.0, 0.0], [0.31606, 0.0, 0.05006], [0.30434, 0.0, 0.09889], [0.28512, 0.0, 0.14528], [0.25889, 0.0, 0.18809], [0.22627, 0.0, 0.22627], [0.18809, 0.0, 0.25889], [0.14528, 0.0, 0.28512], [0.09889, 0.0, 0.30434], [0.05006, 0.0, 0.31606], [0.0, 0.0, 0.32], [-0.05006, 0.0, 0.31606], [-0.09889, 0.0, 0.30434], [-0.14528, 0.0, 0.28512], [-0.18809, 0.0, 0.25889], [-0.22627, 0.0, 0.22627], [-0.25889, 0.0, 0.18809], [-0.28512, 0.0, 0.14528], [-0.30434, 0.0, 0.09889], [-0.31606, 0.0, 0.05006], [-0.32, 0.0, 0.0], [-0.31606, 0.0, -0.05006], [-0.30434, 0.0, -0.09889], [-0.28512, 0.0, -0.14528], [-0.25889, 0.0, -0.18809], [-0.22627, 0.0, -0.22627], [-0.18809, 0.0, -0.25889], [-0.14528, 0.0, -0.28512], [-0.09889, 0.0, -0.30434], [-0.05006, 0.0, -0.31606], [-0.0, 0.0, -0.32], [0.05006, 0.0, -0.31606], [0.09889, 0.0, -0.30434], [0.14528, 0.0, -0.28512], [0.18809, 0.0, -0.25889], [0.22627, 0.0, -0.22627], [0.25889, 0.0, -0.18809], [0.28512, 0.0, -0.14528], [0.30434, 0.0, -0.09889], [0.31606, 0.0, -0.05006]], "radius": 0.017, "radialSegments": 10, "closed": true}}, "parent": null, "attachment": null, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.85}, "transform": {"position": [0, 0.012, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "ground-contact", "localPosition": [0, -0.012, 0], "axis": [0, -1, 0], "notes": "rim touches ground when the trap is slammed down"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "base-rim", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rim-hoop", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "rim-wraps", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "open-base", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_base_rim_0.userData.actionProfile = {"animationRole": "root", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "ground-contact", "localPosition": [0, -0.012, 0], "axis": [0, -1, 0], "notes": "rim touches ground when the trap is slammed down"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "base-rim", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["root"] ?? root).add(node_base_rim_0);
  nodes["base-rim"] = node_base_rim_0;
  const mesh_base_rim_0Geometry = endpoint_base_rim_0
    ? new THREE.CylinderGeometry(endpoint_base_rim_0.endRadius, endpoint_base_rim_0.baseRadius, endpoint_base_rim_0.length, 16, 6)
    : buildTubeGeometry({"points": [[0.32, 0.0, 0.0], [0.31606, 0.0, 0.05006], [0.30434, 0.0, 0.09889], [0.28512, 0.0, 0.14528], [0.25889, 0.0, 0.18809], [0.22627, 0.0, 0.22627], [0.18809, 0.0, 0.25889], [0.14528, 0.0, 0.28512], [0.09889, 0.0, 0.30434], [0.05006, 0.0, 0.31606], [0.0, 0.0, 0.32], [-0.05006, 0.0, 0.31606], [-0.09889, 0.0, 0.30434], [-0.14528, 0.0, 0.28512], [-0.18809, 0.0, 0.25889], [-0.22627, 0.0, 0.22627], [-0.25889, 0.0, 0.18809], [-0.28512, 0.0, 0.14528], [-0.30434, 0.0, 0.09889], [-0.31606, 0.0, 0.05006], [-0.32, 0.0, 0.0], [-0.31606, 0.0, -0.05006], [-0.30434, 0.0, -0.09889], [-0.28512, 0.0, -0.14528], [-0.25889, 0.0, -0.18809], [-0.22627, 0.0, -0.22627], [-0.18809, 0.0, -0.25889], [-0.14528, 0.0, -0.28512], [-0.09889, 0.0, -0.30434], [-0.05006, 0.0, -0.31606], [-0.0, 0.0, -0.32], [0.05006, 0.0, -0.31606], [0.09889, 0.0, -0.30434], [0.14528, 0.0, -0.28512], [0.18809, 0.0, -0.25889], [0.22627, 0.0, -0.22627], [0.25889, 0.0, -0.18809], [0.28512, 0.0, -0.14528], [0.30434, 0.0, -0.09889], [0.31606, 0.0, -0.05006]], "radius": 0.017, "radialSegments": 10, "closed": true});
  if (!endpoint_base_rim_0) {
    mesh_base_rim_0Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_base_rim_0 = new THREE.Mesh(
    mesh_base_rim_0Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_base_rim_0.name = "Base rim hoop";
  if (endpoint_base_rim_0) {
    mesh_base_rim_0.position.copy(endpoint_base_rim_0.midpoint);
    mesh_base_rim_0.quaternion.copy(endpoint_base_rim_0.quaternion);
  }
  mesh_base_rim_0.castShadow = options.castShadow ?? true;
  mesh_base_rim_0.receiveShadow = options.receiveShadow ?? true;
  mesh_base_rim_0.userData.sculptComponent = {"id": "base-rim", "name": "Base rim hoop", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.85, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Thick closed rim hoop: a circular spine swept by a round section.", "geometryDescriptor": {"topologyIntent": "Thick closed rim hoop: a circular spine swept by a round section.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.32, 0.0, 0.0], [0.31606, 0.0, 0.05006], [0.30434, 0.0, 0.09889], [0.28512, 0.0, 0.14528], [0.25889, 0.0, 0.18809], [0.22627, 0.0, 0.22627], [0.18809, 0.0, 0.25889], [0.14528, 0.0, 0.28512], [0.09889, 0.0, 0.30434], [0.05006, 0.0, 0.31606], [0.0, 0.0, 0.32], [-0.05006, 0.0, 0.31606], [-0.09889, 0.0, 0.30434], [-0.14528, 0.0, 0.28512], [-0.18809, 0.0, 0.25889], [-0.22627, 0.0, 0.22627], [-0.25889, 0.0, 0.18809], [-0.28512, 0.0, 0.14528], [-0.30434, 0.0, 0.09889], [-0.31606, 0.0, 0.05006], [-0.32, 0.0, 0.0], [-0.31606, 0.0, -0.05006], [-0.30434, 0.0, -0.09889], [-0.28512, 0.0, -0.14528], [-0.25889, 0.0, -0.18809], [-0.22627, 0.0, -0.22627], [-0.18809, 0.0, -0.25889], [-0.14528, 0.0, -0.28512], [-0.09889, 0.0, -0.30434], [-0.05006, 0.0, -0.31606], [-0.0, 0.0, -0.32], [0.05006, 0.0, -0.31606], [0.09889, 0.0, -0.30434], [0.14528, 0.0, -0.28512], [0.18809, 0.0, -0.25889], [0.22627, 0.0, -0.22627], [0.25889, 0.0, -0.18809], [0.28512, 0.0, -0.14528], [0.30434, 0.0, -0.09889], [0.31606, 0.0, -0.05006]], "radius": 0.017, "radialSegments": 10, "closed": true}}, "parent": null, "attachment": null, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.85}, "transform": {"position": [0, 0.012, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.85}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "ground-contact", "localPosition": [0, -0.012, 0], "axis": [0, -1, 0], "notes": "rim touches ground when the trap is slammed down"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "base-rim", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rim-hoop", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "rim-wraps", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "open-base", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_base_rim_0.add(mesh_base_rim_0);
  meshes["base-rim"] = mesh_base_rim_0;
  colliders["base-rim"] = {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["base-rim"] ??= [];
  destructionGroups["base-rim"].push(node_base_rim_0);
  const socket_base_rim_ground_contact_0 = new THREE.Object3D();
  socket_base_rim_ground_contact_0.name = "ground-contact";
  socket_base_rim_ground_contact_0.position.set(0.0, -0.012, 0.0);
  socket_base_rim_ground_contact_0.rotation.set(0, 0, 0);
  socket_base_rim_ground_contact_0.userData.socket = {"id": "ground-contact", "localPosition": [0, -0.012, 0], "axis": [0, -1, 0], "notes": "rim touches ground when the trap is slammed down"};
  node_base_rim_0.add(socket_base_rim_ground_contact_0);
  sockets["base-rim:ground-contact"] = socket_base_rim_ground_contact_0;

  const attachment_rib_00_1 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.322, 0.0, 0.0], "localEnd": [0.322, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_00_1 = makeAttachmentEndpoint(attachment_rib_00_1);
  const node_rib_00_1 = new THREE.Group();
  node_rib_00_1.name = "Vertical rib 00__pivot";
  node_rib_00_1.scale.set(1, 1, 1);
  if (endpoint_rib_00_1) {
    node_rib_00_1.position.copy(endpoint_rib_00_1.start);
    node_rib_00_1.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_00_1.position.set(0.0, 0.0, 0.0);
    node_rib_00_1.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_00_1.userData.sculptComponent = {"id": "rib-00", "name": "Vertical rib 00", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.322, 0.0, 0.0], [0.315, 0.1, 0.0], [0.3, 0.2, 0.0], [0.283, 0.27, 0.0], [0.268, 0.33, 0.0], [0.25, 0.39, 0.0], [0.225, 0.45, 0.0], [0.195, 0.51, 0.0], [0.176, 0.54, 0.0], [0.152, 0.57, 0.0], [0.126, 0.6, 0.0], [0.108, 0.625, 0.0]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.322, 0.0, 0.0], "localEnd": [0.322, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-00", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rib-array", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "shoulder-curve", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_00_1.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-00", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_00_1);
  nodes["rib-00"] = node_rib_00_1;
  const mesh_rib_00_1Geometry = endpoint_rib_00_1
    ? new THREE.CylinderGeometry(endpoint_rib_00_1.endRadius, endpoint_rib_00_1.baseRadius, endpoint_rib_00_1.length, 16, 6)
    : buildTubeGeometry({"points": [[0.322, 0.0, 0.0], [0.315, 0.1, 0.0], [0.3, 0.2, 0.0], [0.283, 0.27, 0.0], [0.268, 0.33, 0.0], [0.25, 0.39, 0.0], [0.225, 0.45, 0.0], [0.195, 0.51, 0.0], [0.176, 0.54, 0.0], [0.152, 0.57, 0.0], [0.126, 0.6, 0.0], [0.108, 0.625, 0.0]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_00_1) {
    mesh_rib_00_1Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_00_1 = new THREE.Mesh(
    mesh_rib_00_1Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_00_1.name = "Vertical rib 00";
  if (endpoint_rib_00_1) {
    mesh_rib_00_1.position.copy(endpoint_rib_00_1.midpoint);
    mesh_rib_00_1.quaternion.copy(endpoint_rib_00_1.quaternion);
  }
  mesh_rib_00_1.castShadow = options.castShadow ?? true;
  mesh_rib_00_1.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_00_1.userData.sculptComponent = {"id": "rib-00", "name": "Vertical rib 00", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.322, 0.0, 0.0], [0.315, 0.1, 0.0], [0.3, 0.2, 0.0], [0.283, 0.27, 0.0], [0.268, 0.33, 0.0], [0.25, 0.39, 0.0], [0.225, 0.45, 0.0], [0.195, 0.51, 0.0], [0.176, 0.54, 0.0], [0.152, 0.57, 0.0], [0.126, 0.6, 0.0], [0.108, 0.625, 0.0]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.322, 0.0, 0.0], "localEnd": [0.322, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-00", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rib-array", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "shoulder-curve", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_00_1.add(mesh_rib_00_1);
  meshes["rib-00"] = mesh_rib_00_1;
  colliders["rib-00"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-00"] ??= [];
  destructionGroups["rib-00"].push(node_rib_00_1);

  const attachment_rib_01_2 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.31103, 0.0, 0.08334], "localEnd": [0.31103, 0.0, 0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_01_2 = makeAttachmentEndpoint(attachment_rib_01_2);
  const node_rib_01_2 = new THREE.Group();
  node_rib_01_2.name = "Vertical rib 01__pivot";
  node_rib_01_2.scale.set(1, 1, 1);
  if (endpoint_rib_01_2) {
    node_rib_01_2.position.copy(endpoint_rib_01_2.start);
    node_rib_01_2.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_01_2.position.set(0.0, 0.0, 0.0);
    node_rib_01_2.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_01_2.userData.sculptComponent = {"id": "rib-01", "name": "Vertical rib 01", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.31103, 0.0, 0.08334], [0.30427, 0.1, 0.08153], [0.28978, 0.2, 0.07765], [0.27336, 0.27, 0.07325], [0.25887, 0.33, 0.06936], [0.24148, 0.39, 0.0647], [0.21733, 0.45, 0.05823], [0.18836, 0.51, 0.05047], [0.17, 0.54, 0.04555], [0.14682, 0.57, 0.03934], [0.12171, 0.6, 0.03261], [0.10432, 0.625, 0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.31103, 0.0, 0.08334], "localEnd": [0.31103, 0.0, 0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-01", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_01_2.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-01", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_01_2);
  nodes["rib-01"] = node_rib_01_2;
  const mesh_rib_01_2Geometry = endpoint_rib_01_2
    ? new THREE.CylinderGeometry(endpoint_rib_01_2.endRadius, endpoint_rib_01_2.baseRadius, endpoint_rib_01_2.length, 16, 6)
    : buildTubeGeometry({"points": [[0.31103, 0.0, 0.08334], [0.30427, 0.1, 0.08153], [0.28978, 0.2, 0.07765], [0.27336, 0.27, 0.07325], [0.25887, 0.33, 0.06936], [0.24148, 0.39, 0.0647], [0.21733, 0.45, 0.05823], [0.18836, 0.51, 0.05047], [0.17, 0.54, 0.04555], [0.14682, 0.57, 0.03934], [0.12171, 0.6, 0.03261], [0.10432, 0.625, 0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_01_2) {
    mesh_rib_01_2Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_01_2 = new THREE.Mesh(
    mesh_rib_01_2Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_01_2.name = "Vertical rib 01";
  if (endpoint_rib_01_2) {
    mesh_rib_01_2.position.copy(endpoint_rib_01_2.midpoint);
    mesh_rib_01_2.quaternion.copy(endpoint_rib_01_2.quaternion);
  }
  mesh_rib_01_2.castShadow = options.castShadow ?? true;
  mesh_rib_01_2.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_01_2.userData.sculptComponent = {"id": "rib-01", "name": "Vertical rib 01", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.31103, 0.0, 0.08334], [0.30427, 0.1, 0.08153], [0.28978, 0.2, 0.07765], [0.27336, 0.27, 0.07325], [0.25887, 0.33, 0.06936], [0.24148, 0.39, 0.0647], [0.21733, 0.45, 0.05823], [0.18836, 0.51, 0.05047], [0.17, 0.54, 0.04555], [0.14682, 0.57, 0.03934], [0.12171, 0.6, 0.03261], [0.10432, 0.625, 0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.31103, 0.0, 0.08334], "localEnd": [0.31103, 0.0, 0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-01", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_01_2.add(mesh_rib_01_2);
  meshes["rib-01"] = mesh_rib_01_2;
  colliders["rib-01"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-01"] ??= [];
  destructionGroups["rib-01"].push(node_rib_01_2);

  const attachment_rib_02_3 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.27886, 0.0, 0.161], "localEnd": [0.27886, 0.0, 0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_02_3 = makeAttachmentEndpoint(attachment_rib_02_3);
  const node_rib_02_3 = new THREE.Group();
  node_rib_02_3.name = "Vertical rib 02__pivot";
  node_rib_02_3.scale.set(1, 1, 1);
  if (endpoint_rib_02_3) {
    node_rib_02_3.position.copy(endpoint_rib_02_3.start);
    node_rib_02_3.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_02_3.position.set(0.0, 0.0, 0.0);
    node_rib_02_3.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_02_3.userData.sculptComponent = {"id": "rib-02", "name": "Vertical rib 02", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.27886, 0.0, 0.161], [0.2728, 0.1, 0.1575], [0.25981, 0.2, 0.15], [0.24509, 0.27, 0.1415], [0.23209, 0.33, 0.134], [0.21651, 0.39, 0.125], [0.19486, 0.45, 0.1125], [0.16887, 0.51, 0.0975], [0.15242, 0.54, 0.088], [0.13164, 0.57, 0.076], [0.10912, 0.6, 0.063], [0.09353, 0.625, 0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.27886, 0.0, 0.161], "localEnd": [0.27886, 0.0, 0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-02", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_02_3.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-02", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_02_3);
  nodes["rib-02"] = node_rib_02_3;
  const mesh_rib_02_3Geometry = endpoint_rib_02_3
    ? new THREE.CylinderGeometry(endpoint_rib_02_3.endRadius, endpoint_rib_02_3.baseRadius, endpoint_rib_02_3.length, 16, 6)
    : buildTubeGeometry({"points": [[0.27886, 0.0, 0.161], [0.2728, 0.1, 0.1575], [0.25981, 0.2, 0.15], [0.24509, 0.27, 0.1415], [0.23209, 0.33, 0.134], [0.21651, 0.39, 0.125], [0.19486, 0.45, 0.1125], [0.16887, 0.51, 0.0975], [0.15242, 0.54, 0.088], [0.13164, 0.57, 0.076], [0.10912, 0.6, 0.063], [0.09353, 0.625, 0.054]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_02_3) {
    mesh_rib_02_3Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_02_3 = new THREE.Mesh(
    mesh_rib_02_3Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_02_3.name = "Vertical rib 02";
  if (endpoint_rib_02_3) {
    mesh_rib_02_3.position.copy(endpoint_rib_02_3.midpoint);
    mesh_rib_02_3.quaternion.copy(endpoint_rib_02_3.quaternion);
  }
  mesh_rib_02_3.castShadow = options.castShadow ?? true;
  mesh_rib_02_3.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_02_3.userData.sculptComponent = {"id": "rib-02", "name": "Vertical rib 02", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.27886, 0.0, 0.161], [0.2728, 0.1, 0.1575], [0.25981, 0.2, 0.15], [0.24509, 0.27, 0.1415], [0.23209, 0.33, 0.134], [0.21651, 0.39, 0.125], [0.19486, 0.45, 0.1125], [0.16887, 0.51, 0.0975], [0.15242, 0.54, 0.088], [0.13164, 0.57, 0.076], [0.10912, 0.6, 0.063], [0.09353, 0.625, 0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.27886, 0.0, 0.161], "localEnd": [0.27886, 0.0, 0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-02", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_02_3.add(mesh_rib_02_3);
  meshes["rib-02"] = mesh_rib_02_3;
  colliders["rib-02"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-02"] ??= [];
  destructionGroups["rib-02"].push(node_rib_02_3);

  const attachment_rib_03_4 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.22769, 0.0, 0.22769], "localEnd": [0.22769, 0.0, 0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_03_4 = makeAttachmentEndpoint(attachment_rib_03_4);
  const node_rib_03_4 = new THREE.Group();
  node_rib_03_4.name = "Vertical rib 03__pivot";
  node_rib_03_4.scale.set(1, 1, 1);
  if (endpoint_rib_03_4) {
    node_rib_03_4.position.copy(endpoint_rib_03_4.start);
    node_rib_03_4.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_03_4.position.set(0.0, 0.0, 0.0);
    node_rib_03_4.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_03_4.userData.sculptComponent = {"id": "rib-03", "name": "Vertical rib 03", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.22769, 0.0, 0.22769], [0.22274, 0.1, 0.22274], [0.21213, 0.2, 0.21213], [0.20011, 0.27, 0.20011], [0.1895, 0.33, 0.1895], [0.17678, 0.39, 0.17678], [0.1591, 0.45, 0.1591], [0.13789, 0.51, 0.13789], [0.12445, 0.54, 0.12445], [0.10748, 0.57, 0.10748], [0.0891, 0.6, 0.0891], [0.07637, 0.625, 0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.22769, 0.0, 0.22769], "localEnd": [0.22769, 0.0, 0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-03", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_03_4.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-03", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_03_4);
  nodes["rib-03"] = node_rib_03_4;
  const mesh_rib_03_4Geometry = endpoint_rib_03_4
    ? new THREE.CylinderGeometry(endpoint_rib_03_4.endRadius, endpoint_rib_03_4.baseRadius, endpoint_rib_03_4.length, 16, 6)
    : buildTubeGeometry({"points": [[0.22769, 0.0, 0.22769], [0.22274, 0.1, 0.22274], [0.21213, 0.2, 0.21213], [0.20011, 0.27, 0.20011], [0.1895, 0.33, 0.1895], [0.17678, 0.39, 0.17678], [0.1591, 0.45, 0.1591], [0.13789, 0.51, 0.13789], [0.12445, 0.54, 0.12445], [0.10748, 0.57, 0.10748], [0.0891, 0.6, 0.0891], [0.07637, 0.625, 0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_03_4) {
    mesh_rib_03_4Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_03_4 = new THREE.Mesh(
    mesh_rib_03_4Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_03_4.name = "Vertical rib 03";
  if (endpoint_rib_03_4) {
    mesh_rib_03_4.position.copy(endpoint_rib_03_4.midpoint);
    mesh_rib_03_4.quaternion.copy(endpoint_rib_03_4.quaternion);
  }
  mesh_rib_03_4.castShadow = options.castShadow ?? true;
  mesh_rib_03_4.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_03_4.userData.sculptComponent = {"id": "rib-03", "name": "Vertical rib 03", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.22769, 0.0, 0.22769], [0.22274, 0.1, 0.22274], [0.21213, 0.2, 0.21213], [0.20011, 0.27, 0.20011], [0.1895, 0.33, 0.1895], [0.17678, 0.39, 0.17678], [0.1591, 0.45, 0.1591], [0.13789, 0.51, 0.13789], [0.12445, 0.54, 0.12445], [0.10748, 0.57, 0.10748], [0.0891, 0.6, 0.0891], [0.07637, 0.625, 0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.22769, 0.0, 0.22769], "localEnd": [0.22769, 0.0, 0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-03", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_03_4.add(mesh_rib_03_4);
  meshes["rib-03"] = mesh_rib_03_4;
  colliders["rib-03"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-03"] ??= [];
  destructionGroups["rib-03"].push(node_rib_03_4);

  const attachment_rib_04_5 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.161, 0.0, 0.27886], "localEnd": [0.161, 0.0, 0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_04_5 = makeAttachmentEndpoint(attachment_rib_04_5);
  const node_rib_04_5 = new THREE.Group();
  node_rib_04_5.name = "Vertical rib 04__pivot";
  node_rib_04_5.scale.set(1, 1, 1);
  if (endpoint_rib_04_5) {
    node_rib_04_5.position.copy(endpoint_rib_04_5.start);
    node_rib_04_5.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_04_5.position.set(0.0, 0.0, 0.0);
    node_rib_04_5.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_04_5.userData.sculptComponent = {"id": "rib-04", "name": "Vertical rib 04", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.161, 0.0, 0.27886], [0.1575, 0.1, 0.2728], [0.15, 0.2, 0.25981], [0.1415, 0.27, 0.24509], [0.134, 0.33, 0.23209], [0.125, 0.39, 0.21651], [0.1125, 0.45, 0.19486], [0.0975, 0.51, 0.16887], [0.088, 0.54, 0.15242], [0.076, 0.57, 0.13164], [0.063, 0.6, 0.10912], [0.054, 0.625, 0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.161, 0.0, 0.27886], "localEnd": [0.161, 0.0, 0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-04", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_04_5.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-04", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_04_5);
  nodes["rib-04"] = node_rib_04_5;
  const mesh_rib_04_5Geometry = endpoint_rib_04_5
    ? new THREE.CylinderGeometry(endpoint_rib_04_5.endRadius, endpoint_rib_04_5.baseRadius, endpoint_rib_04_5.length, 16, 6)
    : buildTubeGeometry({"points": [[0.161, 0.0, 0.27886], [0.1575, 0.1, 0.2728], [0.15, 0.2, 0.25981], [0.1415, 0.27, 0.24509], [0.134, 0.33, 0.23209], [0.125, 0.39, 0.21651], [0.1125, 0.45, 0.19486], [0.0975, 0.51, 0.16887], [0.088, 0.54, 0.15242], [0.076, 0.57, 0.13164], [0.063, 0.6, 0.10912], [0.054, 0.625, 0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_04_5) {
    mesh_rib_04_5Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_04_5 = new THREE.Mesh(
    mesh_rib_04_5Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_04_5.name = "Vertical rib 04";
  if (endpoint_rib_04_5) {
    mesh_rib_04_5.position.copy(endpoint_rib_04_5.midpoint);
    mesh_rib_04_5.quaternion.copy(endpoint_rib_04_5.quaternion);
  }
  mesh_rib_04_5.castShadow = options.castShadow ?? true;
  mesh_rib_04_5.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_04_5.userData.sculptComponent = {"id": "rib-04", "name": "Vertical rib 04", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.161, 0.0, 0.27886], [0.1575, 0.1, 0.2728], [0.15, 0.2, 0.25981], [0.1415, 0.27, 0.24509], [0.134, 0.33, 0.23209], [0.125, 0.39, 0.21651], [0.1125, 0.45, 0.19486], [0.0975, 0.51, 0.16887], [0.088, 0.54, 0.15242], [0.076, 0.57, 0.13164], [0.063, 0.6, 0.10912], [0.054, 0.625, 0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.161, 0.0, 0.27886], "localEnd": [0.161, 0.0, 0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-04", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_04_5.add(mesh_rib_04_5);
  meshes["rib-04"] = mesh_rib_04_5;
  colliders["rib-04"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-04"] ??= [];
  destructionGroups["rib-04"].push(node_rib_04_5);

  const attachment_rib_05_6 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.08334, 0.0, 0.31103], "localEnd": [0.08334, 0.0, 0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_05_6 = makeAttachmentEndpoint(attachment_rib_05_6);
  const node_rib_05_6 = new THREE.Group();
  node_rib_05_6.name = "Vertical rib 05__pivot";
  node_rib_05_6.scale.set(1, 1, 1);
  if (endpoint_rib_05_6) {
    node_rib_05_6.position.copy(endpoint_rib_05_6.start);
    node_rib_05_6.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_05_6.position.set(0.0, 0.0, 0.0);
    node_rib_05_6.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_05_6.userData.sculptComponent = {"id": "rib-05", "name": "Vertical rib 05", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.08334, 0.0, 0.31103], [0.08153, 0.1, 0.30427], [0.07765, 0.2, 0.28978], [0.07325, 0.27, 0.27336], [0.06936, 0.33, 0.25887], [0.0647, 0.39, 0.24148], [0.05823, 0.45, 0.21733], [0.05047, 0.51, 0.18836], [0.04555, 0.54, 0.17], [0.03934, 0.57, 0.14682], [0.03261, 0.6, 0.12171], [0.02795, 0.625, 0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.08334, 0.0, 0.31103], "localEnd": [0.08334, 0.0, 0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-05", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_05_6.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-05", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_05_6);
  nodes["rib-05"] = node_rib_05_6;
  const mesh_rib_05_6Geometry = endpoint_rib_05_6
    ? new THREE.CylinderGeometry(endpoint_rib_05_6.endRadius, endpoint_rib_05_6.baseRadius, endpoint_rib_05_6.length, 16, 6)
    : buildTubeGeometry({"points": [[0.08334, 0.0, 0.31103], [0.08153, 0.1, 0.30427], [0.07765, 0.2, 0.28978], [0.07325, 0.27, 0.27336], [0.06936, 0.33, 0.25887], [0.0647, 0.39, 0.24148], [0.05823, 0.45, 0.21733], [0.05047, 0.51, 0.18836], [0.04555, 0.54, 0.17], [0.03934, 0.57, 0.14682], [0.03261, 0.6, 0.12171], [0.02795, 0.625, 0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_05_6) {
    mesh_rib_05_6Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_05_6 = new THREE.Mesh(
    mesh_rib_05_6Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_05_6.name = "Vertical rib 05";
  if (endpoint_rib_05_6) {
    mesh_rib_05_6.position.copy(endpoint_rib_05_6.midpoint);
    mesh_rib_05_6.quaternion.copy(endpoint_rib_05_6.quaternion);
  }
  mesh_rib_05_6.castShadow = options.castShadow ?? true;
  mesh_rib_05_6.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_05_6.userData.sculptComponent = {"id": "rib-05", "name": "Vertical rib 05", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.08334, 0.0, 0.31103], [0.08153, 0.1, 0.30427], [0.07765, 0.2, 0.28978], [0.07325, 0.27, 0.27336], [0.06936, 0.33, 0.25887], [0.0647, 0.39, 0.24148], [0.05823, 0.45, 0.21733], [0.05047, 0.51, 0.18836], [0.04555, 0.54, 0.17], [0.03934, 0.57, 0.14682], [0.03261, 0.6, 0.12171], [0.02795, 0.625, 0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.08334, 0.0, 0.31103], "localEnd": [0.08334, 0.0, 0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-05", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_05_6.add(mesh_rib_05_6);
  meshes["rib-05"] = mesh_rib_05_6;
  colliders["rib-05"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-05"] ??= [];
  destructionGroups["rib-05"].push(node_rib_05_6);

  const attachment_rib_06_7 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.0, 0.0, 0.322], "localEnd": [0.0, 0.0, 0.322], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_06_7 = makeAttachmentEndpoint(attachment_rib_06_7);
  const node_rib_06_7 = new THREE.Group();
  node_rib_06_7.name = "Vertical rib 06__pivot";
  node_rib_06_7.scale.set(1, 1, 1);
  if (endpoint_rib_06_7) {
    node_rib_06_7.position.copy(endpoint_rib_06_7.start);
    node_rib_06_7.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_06_7.position.set(0.0, 0.0, 0.0);
    node_rib_06_7.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_06_7.userData.sculptComponent = {"id": "rib-06", "name": "Vertical rib 06", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.0, 0.0, 0.322], [0.0, 0.1, 0.315], [0.0, 0.2, 0.3], [0.0, 0.27, 0.283], [0.0, 0.33, 0.268], [0.0, 0.39, 0.25], [0.0, 0.45, 0.225], [0.0, 0.51, 0.195], [0.0, 0.54, 0.176], [0.0, 0.57, 0.152], [0.0, 0.6, 0.126], [0.0, 0.625, 0.108]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.0, 0.0, 0.322], "localEnd": [0.0, 0.0, 0.322], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-06", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_06_7.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-06", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_06_7);
  nodes["rib-06"] = node_rib_06_7;
  const mesh_rib_06_7Geometry = endpoint_rib_06_7
    ? new THREE.CylinderGeometry(endpoint_rib_06_7.endRadius, endpoint_rib_06_7.baseRadius, endpoint_rib_06_7.length, 16, 6)
    : buildTubeGeometry({"points": [[0.0, 0.0, 0.322], [0.0, 0.1, 0.315], [0.0, 0.2, 0.3], [0.0, 0.27, 0.283], [0.0, 0.33, 0.268], [0.0, 0.39, 0.25], [0.0, 0.45, 0.225], [0.0, 0.51, 0.195], [0.0, 0.54, 0.176], [0.0, 0.57, 0.152], [0.0, 0.6, 0.126], [0.0, 0.625, 0.108]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_06_7) {
    mesh_rib_06_7Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_06_7 = new THREE.Mesh(
    mesh_rib_06_7Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_06_7.name = "Vertical rib 06";
  if (endpoint_rib_06_7) {
    mesh_rib_06_7.position.copy(endpoint_rib_06_7.midpoint);
    mesh_rib_06_7.quaternion.copy(endpoint_rib_06_7.quaternion);
  }
  mesh_rib_06_7.castShadow = options.castShadow ?? true;
  mesh_rib_06_7.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_06_7.userData.sculptComponent = {"id": "rib-06", "name": "Vertical rib 06", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.0, 0.0, 0.322], [0.0, 0.1, 0.315], [0.0, 0.2, 0.3], [0.0, 0.27, 0.283], [0.0, 0.33, 0.268], [0.0, 0.39, 0.25], [0.0, 0.45, 0.225], [0.0, 0.51, 0.195], [0.0, 0.54, 0.176], [0.0, 0.57, 0.152], [0.0, 0.6, 0.126], [0.0, 0.625, 0.108]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.0, 0.0, 0.322], "localEnd": [0.0, 0.0, 0.322], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-06", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_06_7.add(mesh_rib_06_7);
  meshes["rib-06"] = mesh_rib_06_7;
  colliders["rib-06"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-06"] ??= [];
  destructionGroups["rib-06"].push(node_rib_06_7);

  const attachment_rib_07_8 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.08334, 0.0, 0.31103], "localEnd": [-0.08334, 0.0, 0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_07_8 = makeAttachmentEndpoint(attachment_rib_07_8);
  const node_rib_07_8 = new THREE.Group();
  node_rib_07_8.name = "Vertical rib 07__pivot";
  node_rib_07_8.scale.set(1, 1, 1);
  if (endpoint_rib_07_8) {
    node_rib_07_8.position.copy(endpoint_rib_07_8.start);
    node_rib_07_8.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_07_8.position.set(0.0, 0.0, 0.0);
    node_rib_07_8.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_07_8.userData.sculptComponent = {"id": "rib-07", "name": "Vertical rib 07", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.08334, 0.0, 0.31103], [-0.08153, 0.1, 0.30427], [-0.07765, 0.2, 0.28978], [-0.07325, 0.27, 0.27336], [-0.06936, 0.33, 0.25887], [-0.0647, 0.39, 0.24148], [-0.05823, 0.45, 0.21733], [-0.05047, 0.51, 0.18836], [-0.04555, 0.54, 0.17], [-0.03934, 0.57, 0.14682], [-0.03261, 0.6, 0.12171], [-0.02795, 0.625, 0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.08334, 0.0, 0.31103], "localEnd": [-0.08334, 0.0, 0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-07", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_07_8.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-07", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_07_8);
  nodes["rib-07"] = node_rib_07_8;
  const mesh_rib_07_8Geometry = endpoint_rib_07_8
    ? new THREE.CylinderGeometry(endpoint_rib_07_8.endRadius, endpoint_rib_07_8.baseRadius, endpoint_rib_07_8.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.08334, 0.0, 0.31103], [-0.08153, 0.1, 0.30427], [-0.07765, 0.2, 0.28978], [-0.07325, 0.27, 0.27336], [-0.06936, 0.33, 0.25887], [-0.0647, 0.39, 0.24148], [-0.05823, 0.45, 0.21733], [-0.05047, 0.51, 0.18836], [-0.04555, 0.54, 0.17], [-0.03934, 0.57, 0.14682], [-0.03261, 0.6, 0.12171], [-0.02795, 0.625, 0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_07_8) {
    mesh_rib_07_8Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_07_8 = new THREE.Mesh(
    mesh_rib_07_8Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_07_8.name = "Vertical rib 07";
  if (endpoint_rib_07_8) {
    mesh_rib_07_8.position.copy(endpoint_rib_07_8.midpoint);
    mesh_rib_07_8.quaternion.copy(endpoint_rib_07_8.quaternion);
  }
  mesh_rib_07_8.castShadow = options.castShadow ?? true;
  mesh_rib_07_8.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_07_8.userData.sculptComponent = {"id": "rib-07", "name": "Vertical rib 07", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.08334, 0.0, 0.31103], [-0.08153, 0.1, 0.30427], [-0.07765, 0.2, 0.28978], [-0.07325, 0.27, 0.27336], [-0.06936, 0.33, 0.25887], [-0.0647, 0.39, 0.24148], [-0.05823, 0.45, 0.21733], [-0.05047, 0.51, 0.18836], [-0.04555, 0.54, 0.17], [-0.03934, 0.57, 0.14682], [-0.03261, 0.6, 0.12171], [-0.02795, 0.625, 0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.08334, 0.0, 0.31103], "localEnd": [-0.08334, 0.0, 0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-07", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_07_8.add(mesh_rib_07_8);
  meshes["rib-07"] = mesh_rib_07_8;
  colliders["rib-07"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-07"] ??= [];
  destructionGroups["rib-07"].push(node_rib_07_8);

  const attachment_rib_08_9 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.161, 0.0, 0.27886], "localEnd": [-0.161, 0.0, 0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_08_9 = makeAttachmentEndpoint(attachment_rib_08_9);
  const node_rib_08_9 = new THREE.Group();
  node_rib_08_9.name = "Vertical rib 08__pivot";
  node_rib_08_9.scale.set(1, 1, 1);
  if (endpoint_rib_08_9) {
    node_rib_08_9.position.copy(endpoint_rib_08_9.start);
    node_rib_08_9.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_08_9.position.set(0.0, 0.0, 0.0);
    node_rib_08_9.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_08_9.userData.sculptComponent = {"id": "rib-08", "name": "Vertical rib 08", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.161, 0.0, 0.27886], [-0.1575, 0.1, 0.2728], [-0.15, 0.2, 0.25981], [-0.1415, 0.27, 0.24509], [-0.134, 0.33, 0.23209], [-0.125, 0.39, 0.21651], [-0.1125, 0.45, 0.19486], [-0.0975, 0.51, 0.16887], [-0.088, 0.54, 0.15242], [-0.076, 0.57, 0.13164], [-0.063, 0.6, 0.10912], [-0.054, 0.625, 0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.161, 0.0, 0.27886], "localEnd": [-0.161, 0.0, 0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-08", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_08_9.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-08", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_08_9);
  nodes["rib-08"] = node_rib_08_9;
  const mesh_rib_08_9Geometry = endpoint_rib_08_9
    ? new THREE.CylinderGeometry(endpoint_rib_08_9.endRadius, endpoint_rib_08_9.baseRadius, endpoint_rib_08_9.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.161, 0.0, 0.27886], [-0.1575, 0.1, 0.2728], [-0.15, 0.2, 0.25981], [-0.1415, 0.27, 0.24509], [-0.134, 0.33, 0.23209], [-0.125, 0.39, 0.21651], [-0.1125, 0.45, 0.19486], [-0.0975, 0.51, 0.16887], [-0.088, 0.54, 0.15242], [-0.076, 0.57, 0.13164], [-0.063, 0.6, 0.10912], [-0.054, 0.625, 0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_08_9) {
    mesh_rib_08_9Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_08_9 = new THREE.Mesh(
    mesh_rib_08_9Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_08_9.name = "Vertical rib 08";
  if (endpoint_rib_08_9) {
    mesh_rib_08_9.position.copy(endpoint_rib_08_9.midpoint);
    mesh_rib_08_9.quaternion.copy(endpoint_rib_08_9.quaternion);
  }
  mesh_rib_08_9.castShadow = options.castShadow ?? true;
  mesh_rib_08_9.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_08_9.userData.sculptComponent = {"id": "rib-08", "name": "Vertical rib 08", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.161, 0.0, 0.27886], [-0.1575, 0.1, 0.2728], [-0.15, 0.2, 0.25981], [-0.1415, 0.27, 0.24509], [-0.134, 0.33, 0.23209], [-0.125, 0.39, 0.21651], [-0.1125, 0.45, 0.19486], [-0.0975, 0.51, 0.16887], [-0.088, 0.54, 0.15242], [-0.076, 0.57, 0.13164], [-0.063, 0.6, 0.10912], [-0.054, 0.625, 0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.161, 0.0, 0.27886], "localEnd": [-0.161, 0.0, 0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-08", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_08_9.add(mesh_rib_08_9);
  meshes["rib-08"] = mesh_rib_08_9;
  colliders["rib-08"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-08"] ??= [];
  destructionGroups["rib-08"].push(node_rib_08_9);

  const attachment_rib_09_10 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.22769, 0.0, 0.22769], "localEnd": [-0.22769, 0.0, 0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_09_10 = makeAttachmentEndpoint(attachment_rib_09_10);
  const node_rib_09_10 = new THREE.Group();
  node_rib_09_10.name = "Vertical rib 09__pivot";
  node_rib_09_10.scale.set(1, 1, 1);
  if (endpoint_rib_09_10) {
    node_rib_09_10.position.copy(endpoint_rib_09_10.start);
    node_rib_09_10.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_09_10.position.set(0.0, 0.0, 0.0);
    node_rib_09_10.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_09_10.userData.sculptComponent = {"id": "rib-09", "name": "Vertical rib 09", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.22769, 0.0, 0.22769], [-0.22274, 0.1, 0.22274], [-0.21213, 0.2, 0.21213], [-0.20011, 0.27, 0.20011], [-0.1895, 0.33, 0.1895], [-0.17678, 0.39, 0.17678], [-0.1591, 0.45, 0.1591], [-0.13789, 0.51, 0.13789], [-0.12445, 0.54, 0.12445], [-0.10748, 0.57, 0.10748], [-0.0891, 0.6, 0.0891], [-0.07637, 0.625, 0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.22769, 0.0, 0.22769], "localEnd": [-0.22769, 0.0, 0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-09", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_09_10.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-09", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_09_10);
  nodes["rib-09"] = node_rib_09_10;
  const mesh_rib_09_10Geometry = endpoint_rib_09_10
    ? new THREE.CylinderGeometry(endpoint_rib_09_10.endRadius, endpoint_rib_09_10.baseRadius, endpoint_rib_09_10.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.22769, 0.0, 0.22769], [-0.22274, 0.1, 0.22274], [-0.21213, 0.2, 0.21213], [-0.20011, 0.27, 0.20011], [-0.1895, 0.33, 0.1895], [-0.17678, 0.39, 0.17678], [-0.1591, 0.45, 0.1591], [-0.13789, 0.51, 0.13789], [-0.12445, 0.54, 0.12445], [-0.10748, 0.57, 0.10748], [-0.0891, 0.6, 0.0891], [-0.07637, 0.625, 0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_09_10) {
    mesh_rib_09_10Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_09_10 = new THREE.Mesh(
    mesh_rib_09_10Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_09_10.name = "Vertical rib 09";
  if (endpoint_rib_09_10) {
    mesh_rib_09_10.position.copy(endpoint_rib_09_10.midpoint);
    mesh_rib_09_10.quaternion.copy(endpoint_rib_09_10.quaternion);
  }
  mesh_rib_09_10.castShadow = options.castShadow ?? true;
  mesh_rib_09_10.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_09_10.userData.sculptComponent = {"id": "rib-09", "name": "Vertical rib 09", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.22769, 0.0, 0.22769], [-0.22274, 0.1, 0.22274], [-0.21213, 0.2, 0.21213], [-0.20011, 0.27, 0.20011], [-0.1895, 0.33, 0.1895], [-0.17678, 0.39, 0.17678], [-0.1591, 0.45, 0.1591], [-0.13789, 0.51, 0.13789], [-0.12445, 0.54, 0.12445], [-0.10748, 0.57, 0.10748], [-0.0891, 0.6, 0.0891], [-0.07637, 0.625, 0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.22769, 0.0, 0.22769], "localEnd": [-0.22769, 0.0, 0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-09", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_09_10.add(mesh_rib_09_10);
  meshes["rib-09"] = mesh_rib_09_10;
  colliders["rib-09"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-09"] ??= [];
  destructionGroups["rib-09"].push(node_rib_09_10);

  const attachment_rib_10_11 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.27886, 0.0, 0.161], "localEnd": [-0.27886, 0.0, 0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_10_11 = makeAttachmentEndpoint(attachment_rib_10_11);
  const node_rib_10_11 = new THREE.Group();
  node_rib_10_11.name = "Vertical rib 10__pivot";
  node_rib_10_11.scale.set(1, 1, 1);
  if (endpoint_rib_10_11) {
    node_rib_10_11.position.copy(endpoint_rib_10_11.start);
    node_rib_10_11.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_10_11.position.set(0.0, 0.0, 0.0);
    node_rib_10_11.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_10_11.userData.sculptComponent = {"id": "rib-10", "name": "Vertical rib 10", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.27886, 0.0, 0.161], [-0.2728, 0.1, 0.1575], [-0.25981, 0.2, 0.15], [-0.24509, 0.27, 0.1415], [-0.23209, 0.33, 0.134], [-0.21651, 0.39, 0.125], [-0.19486, 0.45, 0.1125], [-0.16887, 0.51, 0.0975], [-0.15242, 0.54, 0.088], [-0.13164, 0.57, 0.076], [-0.10912, 0.6, 0.063], [-0.09353, 0.625, 0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.27886, 0.0, 0.161], "localEnd": [-0.27886, 0.0, 0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-10", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_10_11.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-10", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_10_11);
  nodes["rib-10"] = node_rib_10_11;
  const mesh_rib_10_11Geometry = endpoint_rib_10_11
    ? new THREE.CylinderGeometry(endpoint_rib_10_11.endRadius, endpoint_rib_10_11.baseRadius, endpoint_rib_10_11.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.27886, 0.0, 0.161], [-0.2728, 0.1, 0.1575], [-0.25981, 0.2, 0.15], [-0.24509, 0.27, 0.1415], [-0.23209, 0.33, 0.134], [-0.21651, 0.39, 0.125], [-0.19486, 0.45, 0.1125], [-0.16887, 0.51, 0.0975], [-0.15242, 0.54, 0.088], [-0.13164, 0.57, 0.076], [-0.10912, 0.6, 0.063], [-0.09353, 0.625, 0.054]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_10_11) {
    mesh_rib_10_11Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_10_11 = new THREE.Mesh(
    mesh_rib_10_11Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_10_11.name = "Vertical rib 10";
  if (endpoint_rib_10_11) {
    mesh_rib_10_11.position.copy(endpoint_rib_10_11.midpoint);
    mesh_rib_10_11.quaternion.copy(endpoint_rib_10_11.quaternion);
  }
  mesh_rib_10_11.castShadow = options.castShadow ?? true;
  mesh_rib_10_11.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_10_11.userData.sculptComponent = {"id": "rib-10", "name": "Vertical rib 10", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.27886, 0.0, 0.161], [-0.2728, 0.1, 0.1575], [-0.25981, 0.2, 0.15], [-0.24509, 0.27, 0.1415], [-0.23209, 0.33, 0.134], [-0.21651, 0.39, 0.125], [-0.19486, 0.45, 0.1125], [-0.16887, 0.51, 0.0975], [-0.15242, 0.54, 0.088], [-0.13164, 0.57, 0.076], [-0.10912, 0.6, 0.063], [-0.09353, 0.625, 0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.27886, 0.0, 0.161], "localEnd": [-0.27886, 0.0, 0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-10", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_10_11.add(mesh_rib_10_11);
  meshes["rib-10"] = mesh_rib_10_11;
  colliders["rib-10"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-10"] ??= [];
  destructionGroups["rib-10"].push(node_rib_10_11);

  const attachment_rib_11_12 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.31103, 0.0, 0.08334], "localEnd": [-0.31103, 0.0, 0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_11_12 = makeAttachmentEndpoint(attachment_rib_11_12);
  const node_rib_11_12 = new THREE.Group();
  node_rib_11_12.name = "Vertical rib 11__pivot";
  node_rib_11_12.scale.set(1, 1, 1);
  if (endpoint_rib_11_12) {
    node_rib_11_12.position.copy(endpoint_rib_11_12.start);
    node_rib_11_12.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_11_12.position.set(0.0, 0.0, 0.0);
    node_rib_11_12.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_11_12.userData.sculptComponent = {"id": "rib-11", "name": "Vertical rib 11", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.31103, 0.0, 0.08334], [-0.30427, 0.1, 0.08153], [-0.28978, 0.2, 0.07765], [-0.27336, 0.27, 0.07325], [-0.25887, 0.33, 0.06936], [-0.24148, 0.39, 0.0647], [-0.21733, 0.45, 0.05823], [-0.18836, 0.51, 0.05047], [-0.17, 0.54, 0.04555], [-0.14682, 0.57, 0.03934], [-0.12171, 0.6, 0.03261], [-0.10432, 0.625, 0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.31103, 0.0, 0.08334], "localEnd": [-0.31103, 0.0, 0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-11", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_11_12.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-11", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_11_12);
  nodes["rib-11"] = node_rib_11_12;
  const mesh_rib_11_12Geometry = endpoint_rib_11_12
    ? new THREE.CylinderGeometry(endpoint_rib_11_12.endRadius, endpoint_rib_11_12.baseRadius, endpoint_rib_11_12.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.31103, 0.0, 0.08334], [-0.30427, 0.1, 0.08153], [-0.28978, 0.2, 0.07765], [-0.27336, 0.27, 0.07325], [-0.25887, 0.33, 0.06936], [-0.24148, 0.39, 0.0647], [-0.21733, 0.45, 0.05823], [-0.18836, 0.51, 0.05047], [-0.17, 0.54, 0.04555], [-0.14682, 0.57, 0.03934], [-0.12171, 0.6, 0.03261], [-0.10432, 0.625, 0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_11_12) {
    mesh_rib_11_12Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_11_12 = new THREE.Mesh(
    mesh_rib_11_12Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_11_12.name = "Vertical rib 11";
  if (endpoint_rib_11_12) {
    mesh_rib_11_12.position.copy(endpoint_rib_11_12.midpoint);
    mesh_rib_11_12.quaternion.copy(endpoint_rib_11_12.quaternion);
  }
  mesh_rib_11_12.castShadow = options.castShadow ?? true;
  mesh_rib_11_12.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_11_12.userData.sculptComponent = {"id": "rib-11", "name": "Vertical rib 11", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.31103, 0.0, 0.08334], [-0.30427, 0.1, 0.08153], [-0.28978, 0.2, 0.07765], [-0.27336, 0.27, 0.07325], [-0.25887, 0.33, 0.06936], [-0.24148, 0.39, 0.0647], [-0.21733, 0.45, 0.05823], [-0.18836, 0.51, 0.05047], [-0.17, 0.54, 0.04555], [-0.14682, 0.57, 0.03934], [-0.12171, 0.6, 0.03261], [-0.10432, 0.625, 0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.31103, 0.0, 0.08334], "localEnd": [-0.31103, 0.0, 0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-11", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_11_12.add(mesh_rib_11_12);
  meshes["rib-11"] = mesh_rib_11_12;
  colliders["rib-11"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-11"] ??= [];
  destructionGroups["rib-11"].push(node_rib_11_12);

  const attachment_rib_12_13 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.322, 0.0, 0.0], "localEnd": [-0.322, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_12_13 = makeAttachmentEndpoint(attachment_rib_12_13);
  const node_rib_12_13 = new THREE.Group();
  node_rib_12_13.name = "Vertical rib 12__pivot";
  node_rib_12_13.scale.set(1, 1, 1);
  if (endpoint_rib_12_13) {
    node_rib_12_13.position.copy(endpoint_rib_12_13.start);
    node_rib_12_13.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_12_13.position.set(0.0, 0.0, 0.0);
    node_rib_12_13.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_12_13.userData.sculptComponent = {"id": "rib-12", "name": "Vertical rib 12", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.322, 0.0, 0.0], [-0.315, 0.1, 0.0], [-0.3, 0.2, 0.0], [-0.283, 0.27, 0.0], [-0.268, 0.33, 0.0], [-0.25, 0.39, 0.0], [-0.225, 0.45, 0.0], [-0.195, 0.51, 0.0], [-0.176, 0.54, 0.0], [-0.152, 0.57, 0.0], [-0.126, 0.6, 0.0], [-0.108, 0.625, 0.0]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.322, 0.0, 0.0], "localEnd": [-0.322, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-12", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_12_13.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-12", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_12_13);
  nodes["rib-12"] = node_rib_12_13;
  const mesh_rib_12_13Geometry = endpoint_rib_12_13
    ? new THREE.CylinderGeometry(endpoint_rib_12_13.endRadius, endpoint_rib_12_13.baseRadius, endpoint_rib_12_13.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.322, 0.0, 0.0], [-0.315, 0.1, 0.0], [-0.3, 0.2, 0.0], [-0.283, 0.27, 0.0], [-0.268, 0.33, 0.0], [-0.25, 0.39, 0.0], [-0.225, 0.45, 0.0], [-0.195, 0.51, 0.0], [-0.176, 0.54, 0.0], [-0.152, 0.57, 0.0], [-0.126, 0.6, 0.0], [-0.108, 0.625, 0.0]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_12_13) {
    mesh_rib_12_13Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_12_13 = new THREE.Mesh(
    mesh_rib_12_13Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_12_13.name = "Vertical rib 12";
  if (endpoint_rib_12_13) {
    mesh_rib_12_13.position.copy(endpoint_rib_12_13.midpoint);
    mesh_rib_12_13.quaternion.copy(endpoint_rib_12_13.quaternion);
  }
  mesh_rib_12_13.castShadow = options.castShadow ?? true;
  mesh_rib_12_13.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_12_13.userData.sculptComponent = {"id": "rib-12", "name": "Vertical rib 12", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.322, 0.0, 0.0], [-0.315, 0.1, 0.0], [-0.3, 0.2, 0.0], [-0.283, 0.27, 0.0], [-0.268, 0.33, 0.0], [-0.25, 0.39, 0.0], [-0.225, 0.45, 0.0], [-0.195, 0.51, 0.0], [-0.176, 0.54, 0.0], [-0.152, 0.57, 0.0], [-0.126, 0.6, 0.0], [-0.108, 0.625, 0.0]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.322, 0.0, 0.0], "localEnd": [-0.322, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-12", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_12_13.add(mesh_rib_12_13);
  meshes["rib-12"] = mesh_rib_12_13;
  colliders["rib-12"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-12"] ??= [];
  destructionGroups["rib-12"].push(node_rib_12_13);

  const attachment_rib_13_14 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.31103, 0.0, -0.08334], "localEnd": [-0.31103, 0.0, -0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_13_14 = makeAttachmentEndpoint(attachment_rib_13_14);
  const node_rib_13_14 = new THREE.Group();
  node_rib_13_14.name = "Vertical rib 13__pivot";
  node_rib_13_14.scale.set(1, 1, 1);
  if (endpoint_rib_13_14) {
    node_rib_13_14.position.copy(endpoint_rib_13_14.start);
    node_rib_13_14.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_13_14.position.set(0.0, 0.0, 0.0);
    node_rib_13_14.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_13_14.userData.sculptComponent = {"id": "rib-13", "name": "Vertical rib 13", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.31103, 0.0, -0.08334], [-0.30427, 0.1, -0.08153], [-0.28978, 0.2, -0.07765], [-0.27336, 0.27, -0.07325], [-0.25887, 0.33, -0.06936], [-0.24148, 0.39, -0.0647], [-0.21733, 0.45, -0.05823], [-0.18836, 0.51, -0.05047], [-0.17, 0.54, -0.04555], [-0.14682, 0.57, -0.03934], [-0.12171, 0.6, -0.03261], [-0.10432, 0.625, -0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.31103, 0.0, -0.08334], "localEnd": [-0.31103, 0.0, -0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-13", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_13_14.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-13", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_13_14);
  nodes["rib-13"] = node_rib_13_14;
  const mesh_rib_13_14Geometry = endpoint_rib_13_14
    ? new THREE.CylinderGeometry(endpoint_rib_13_14.endRadius, endpoint_rib_13_14.baseRadius, endpoint_rib_13_14.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.31103, 0.0, -0.08334], [-0.30427, 0.1, -0.08153], [-0.28978, 0.2, -0.07765], [-0.27336, 0.27, -0.07325], [-0.25887, 0.33, -0.06936], [-0.24148, 0.39, -0.0647], [-0.21733, 0.45, -0.05823], [-0.18836, 0.51, -0.05047], [-0.17, 0.54, -0.04555], [-0.14682, 0.57, -0.03934], [-0.12171, 0.6, -0.03261], [-0.10432, 0.625, -0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_13_14) {
    mesh_rib_13_14Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_13_14 = new THREE.Mesh(
    mesh_rib_13_14Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_13_14.name = "Vertical rib 13";
  if (endpoint_rib_13_14) {
    mesh_rib_13_14.position.copy(endpoint_rib_13_14.midpoint);
    mesh_rib_13_14.quaternion.copy(endpoint_rib_13_14.quaternion);
  }
  mesh_rib_13_14.castShadow = options.castShadow ?? true;
  mesh_rib_13_14.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_13_14.userData.sculptComponent = {"id": "rib-13", "name": "Vertical rib 13", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.31103, 0.0, -0.08334], [-0.30427, 0.1, -0.08153], [-0.28978, 0.2, -0.07765], [-0.27336, 0.27, -0.07325], [-0.25887, 0.33, -0.06936], [-0.24148, 0.39, -0.0647], [-0.21733, 0.45, -0.05823], [-0.18836, 0.51, -0.05047], [-0.17, 0.54, -0.04555], [-0.14682, 0.57, -0.03934], [-0.12171, 0.6, -0.03261], [-0.10432, 0.625, -0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.31103, 0.0, -0.08334], "localEnd": [-0.31103, 0.0, -0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-13", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_13_14.add(mesh_rib_13_14);
  meshes["rib-13"] = mesh_rib_13_14;
  colliders["rib-13"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-13"] ??= [];
  destructionGroups["rib-13"].push(node_rib_13_14);

  const attachment_rib_14_15 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.27886, 0.0, -0.161], "localEnd": [-0.27886, 0.0, -0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_14_15 = makeAttachmentEndpoint(attachment_rib_14_15);
  const node_rib_14_15 = new THREE.Group();
  node_rib_14_15.name = "Vertical rib 14__pivot";
  node_rib_14_15.scale.set(1, 1, 1);
  if (endpoint_rib_14_15) {
    node_rib_14_15.position.copy(endpoint_rib_14_15.start);
    node_rib_14_15.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_14_15.position.set(0.0, 0.0, 0.0);
    node_rib_14_15.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_14_15.userData.sculptComponent = {"id": "rib-14", "name": "Vertical rib 14", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.27886, 0.0, -0.161], [-0.2728, 0.1, -0.1575], [-0.25981, 0.2, -0.15], [-0.24509, 0.27, -0.1415], [-0.23209, 0.33, -0.134], [-0.21651, 0.39, -0.125], [-0.19486, 0.45, -0.1125], [-0.16887, 0.51, -0.0975], [-0.15242, 0.54, -0.088], [-0.13164, 0.57, -0.076], [-0.10912, 0.6, -0.063], [-0.09353, 0.625, -0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.27886, 0.0, -0.161], "localEnd": [-0.27886, 0.0, -0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-14", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_14_15.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-14", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_14_15);
  nodes["rib-14"] = node_rib_14_15;
  const mesh_rib_14_15Geometry = endpoint_rib_14_15
    ? new THREE.CylinderGeometry(endpoint_rib_14_15.endRadius, endpoint_rib_14_15.baseRadius, endpoint_rib_14_15.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.27886, 0.0, -0.161], [-0.2728, 0.1, -0.1575], [-0.25981, 0.2, -0.15], [-0.24509, 0.27, -0.1415], [-0.23209, 0.33, -0.134], [-0.21651, 0.39, -0.125], [-0.19486, 0.45, -0.1125], [-0.16887, 0.51, -0.0975], [-0.15242, 0.54, -0.088], [-0.13164, 0.57, -0.076], [-0.10912, 0.6, -0.063], [-0.09353, 0.625, -0.054]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_14_15) {
    mesh_rib_14_15Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_14_15 = new THREE.Mesh(
    mesh_rib_14_15Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_14_15.name = "Vertical rib 14";
  if (endpoint_rib_14_15) {
    mesh_rib_14_15.position.copy(endpoint_rib_14_15.midpoint);
    mesh_rib_14_15.quaternion.copy(endpoint_rib_14_15.quaternion);
  }
  mesh_rib_14_15.castShadow = options.castShadow ?? true;
  mesh_rib_14_15.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_14_15.userData.sculptComponent = {"id": "rib-14", "name": "Vertical rib 14", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.27886, 0.0, -0.161], [-0.2728, 0.1, -0.1575], [-0.25981, 0.2, -0.15], [-0.24509, 0.27, -0.1415], [-0.23209, 0.33, -0.134], [-0.21651, 0.39, -0.125], [-0.19486, 0.45, -0.1125], [-0.16887, 0.51, -0.0975], [-0.15242, 0.54, -0.088], [-0.13164, 0.57, -0.076], [-0.10912, 0.6, -0.063], [-0.09353, 0.625, -0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.27886, 0.0, -0.161], "localEnd": [-0.27886, 0.0, -0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-14", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_14_15.add(mesh_rib_14_15);
  meshes["rib-14"] = mesh_rib_14_15;
  colliders["rib-14"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-14"] ??= [];
  destructionGroups["rib-14"].push(node_rib_14_15);

  const attachment_rib_15_16 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.22769, 0.0, -0.22769], "localEnd": [-0.22769, 0.0, -0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_15_16 = makeAttachmentEndpoint(attachment_rib_15_16);
  const node_rib_15_16 = new THREE.Group();
  node_rib_15_16.name = "Vertical rib 15__pivot";
  node_rib_15_16.scale.set(1, 1, 1);
  if (endpoint_rib_15_16) {
    node_rib_15_16.position.copy(endpoint_rib_15_16.start);
    node_rib_15_16.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_15_16.position.set(0.0, 0.0, 0.0);
    node_rib_15_16.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_15_16.userData.sculptComponent = {"id": "rib-15", "name": "Vertical rib 15", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.22769, 0.0, -0.22769], [-0.22274, 0.1, -0.22274], [-0.21213, 0.2, -0.21213], [-0.20011, 0.27, -0.20011], [-0.1895, 0.33, -0.1895], [-0.17678, 0.39, -0.17678], [-0.1591, 0.45, -0.1591], [-0.13789, 0.51, -0.13789], [-0.12445, 0.54, -0.12445], [-0.10748, 0.57, -0.10748], [-0.0891, 0.6, -0.0891], [-0.07637, 0.625, -0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.22769, 0.0, -0.22769], "localEnd": [-0.22769, 0.0, -0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-15", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_15_16.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-15", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_15_16);
  nodes["rib-15"] = node_rib_15_16;
  const mesh_rib_15_16Geometry = endpoint_rib_15_16
    ? new THREE.CylinderGeometry(endpoint_rib_15_16.endRadius, endpoint_rib_15_16.baseRadius, endpoint_rib_15_16.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.22769, 0.0, -0.22769], [-0.22274, 0.1, -0.22274], [-0.21213, 0.2, -0.21213], [-0.20011, 0.27, -0.20011], [-0.1895, 0.33, -0.1895], [-0.17678, 0.39, -0.17678], [-0.1591, 0.45, -0.1591], [-0.13789, 0.51, -0.13789], [-0.12445, 0.54, -0.12445], [-0.10748, 0.57, -0.10748], [-0.0891, 0.6, -0.0891], [-0.07637, 0.625, -0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_15_16) {
    mesh_rib_15_16Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_15_16 = new THREE.Mesh(
    mesh_rib_15_16Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_15_16.name = "Vertical rib 15";
  if (endpoint_rib_15_16) {
    mesh_rib_15_16.position.copy(endpoint_rib_15_16.midpoint);
    mesh_rib_15_16.quaternion.copy(endpoint_rib_15_16.quaternion);
  }
  mesh_rib_15_16.castShadow = options.castShadow ?? true;
  mesh_rib_15_16.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_15_16.userData.sculptComponent = {"id": "rib-15", "name": "Vertical rib 15", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.22769, 0.0, -0.22769], [-0.22274, 0.1, -0.22274], [-0.21213, 0.2, -0.21213], [-0.20011, 0.27, -0.20011], [-0.1895, 0.33, -0.1895], [-0.17678, 0.39, -0.17678], [-0.1591, 0.45, -0.1591], [-0.13789, 0.51, -0.13789], [-0.12445, 0.54, -0.12445], [-0.10748, 0.57, -0.10748], [-0.0891, 0.6, -0.0891], [-0.07637, 0.625, -0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.22769, 0.0, -0.22769], "localEnd": [-0.22769, 0.0, -0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-15", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_15_16.add(mesh_rib_15_16);
  meshes["rib-15"] = mesh_rib_15_16;
  colliders["rib-15"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-15"] ??= [];
  destructionGroups["rib-15"].push(node_rib_15_16);

  const attachment_rib_16_17 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.161, 0.0, -0.27886], "localEnd": [-0.161, 0.0, -0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_16_17 = makeAttachmentEndpoint(attachment_rib_16_17);
  const node_rib_16_17 = new THREE.Group();
  node_rib_16_17.name = "Vertical rib 16__pivot";
  node_rib_16_17.scale.set(1, 1, 1);
  if (endpoint_rib_16_17) {
    node_rib_16_17.position.copy(endpoint_rib_16_17.start);
    node_rib_16_17.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_16_17.position.set(0.0, 0.0, 0.0);
    node_rib_16_17.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_16_17.userData.sculptComponent = {"id": "rib-16", "name": "Vertical rib 16", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.161, 0.0, -0.27886], [-0.1575, 0.1, -0.2728], [-0.15, 0.2, -0.25981], [-0.1415, 0.27, -0.24509], [-0.134, 0.33, -0.23209], [-0.125, 0.39, -0.21651], [-0.1125, 0.45, -0.19486], [-0.0975, 0.51, -0.16887], [-0.088, 0.54, -0.15242], [-0.076, 0.57, -0.13164], [-0.063, 0.6, -0.10912], [-0.054, 0.625, -0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.161, 0.0, -0.27886], "localEnd": [-0.161, 0.0, -0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-16", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_16_17.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-16", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_16_17);
  nodes["rib-16"] = node_rib_16_17;
  const mesh_rib_16_17Geometry = endpoint_rib_16_17
    ? new THREE.CylinderGeometry(endpoint_rib_16_17.endRadius, endpoint_rib_16_17.baseRadius, endpoint_rib_16_17.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.161, 0.0, -0.27886], [-0.1575, 0.1, -0.2728], [-0.15, 0.2, -0.25981], [-0.1415, 0.27, -0.24509], [-0.134, 0.33, -0.23209], [-0.125, 0.39, -0.21651], [-0.1125, 0.45, -0.19486], [-0.0975, 0.51, -0.16887], [-0.088, 0.54, -0.15242], [-0.076, 0.57, -0.13164], [-0.063, 0.6, -0.10912], [-0.054, 0.625, -0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_16_17) {
    mesh_rib_16_17Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_16_17 = new THREE.Mesh(
    mesh_rib_16_17Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_16_17.name = "Vertical rib 16";
  if (endpoint_rib_16_17) {
    mesh_rib_16_17.position.copy(endpoint_rib_16_17.midpoint);
    mesh_rib_16_17.quaternion.copy(endpoint_rib_16_17.quaternion);
  }
  mesh_rib_16_17.castShadow = options.castShadow ?? true;
  mesh_rib_16_17.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_16_17.userData.sculptComponent = {"id": "rib-16", "name": "Vertical rib 16", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.161, 0.0, -0.27886], [-0.1575, 0.1, -0.2728], [-0.15, 0.2, -0.25981], [-0.1415, 0.27, -0.24509], [-0.134, 0.33, -0.23209], [-0.125, 0.39, -0.21651], [-0.1125, 0.45, -0.19486], [-0.0975, 0.51, -0.16887], [-0.088, 0.54, -0.15242], [-0.076, 0.57, -0.13164], [-0.063, 0.6, -0.10912], [-0.054, 0.625, -0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.161, 0.0, -0.27886], "localEnd": [-0.161, 0.0, -0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-16", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_16_17.add(mesh_rib_16_17);
  meshes["rib-16"] = mesh_rib_16_17;
  colliders["rib-16"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-16"] ??= [];
  destructionGroups["rib-16"].push(node_rib_16_17);

  const attachment_rib_17_18 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.08334, 0.0, -0.31103], "localEnd": [-0.08334, 0.0, -0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_17_18 = makeAttachmentEndpoint(attachment_rib_17_18);
  const node_rib_17_18 = new THREE.Group();
  node_rib_17_18.name = "Vertical rib 17__pivot";
  node_rib_17_18.scale.set(1, 1, 1);
  if (endpoint_rib_17_18) {
    node_rib_17_18.position.copy(endpoint_rib_17_18.start);
    node_rib_17_18.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_17_18.position.set(0.0, 0.0, 0.0);
    node_rib_17_18.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_17_18.userData.sculptComponent = {"id": "rib-17", "name": "Vertical rib 17", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.08334, 0.0, -0.31103], [-0.08153, 0.1, -0.30427], [-0.07765, 0.2, -0.28978], [-0.07325, 0.27, -0.27336], [-0.06936, 0.33, -0.25887], [-0.0647, 0.39, -0.24148], [-0.05823, 0.45, -0.21733], [-0.05047, 0.51, -0.18836], [-0.04555, 0.54, -0.17], [-0.03934, 0.57, -0.14682], [-0.03261, 0.6, -0.12171], [-0.02795, 0.625, -0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.08334, 0.0, -0.31103], "localEnd": [-0.08334, 0.0, -0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-17", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_17_18.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-17", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_17_18);
  nodes["rib-17"] = node_rib_17_18;
  const mesh_rib_17_18Geometry = endpoint_rib_17_18
    ? new THREE.CylinderGeometry(endpoint_rib_17_18.endRadius, endpoint_rib_17_18.baseRadius, endpoint_rib_17_18.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.08334, 0.0, -0.31103], [-0.08153, 0.1, -0.30427], [-0.07765, 0.2, -0.28978], [-0.07325, 0.27, -0.27336], [-0.06936, 0.33, -0.25887], [-0.0647, 0.39, -0.24148], [-0.05823, 0.45, -0.21733], [-0.05047, 0.51, -0.18836], [-0.04555, 0.54, -0.17], [-0.03934, 0.57, -0.14682], [-0.03261, 0.6, -0.12171], [-0.02795, 0.625, -0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_17_18) {
    mesh_rib_17_18Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_17_18 = new THREE.Mesh(
    mesh_rib_17_18Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_17_18.name = "Vertical rib 17";
  if (endpoint_rib_17_18) {
    mesh_rib_17_18.position.copy(endpoint_rib_17_18.midpoint);
    mesh_rib_17_18.quaternion.copy(endpoint_rib_17_18.quaternion);
  }
  mesh_rib_17_18.castShadow = options.castShadow ?? true;
  mesh_rib_17_18.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_17_18.userData.sculptComponent = {"id": "rib-17", "name": "Vertical rib 17", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.08334, 0.0, -0.31103], [-0.08153, 0.1, -0.30427], [-0.07765, 0.2, -0.28978], [-0.07325, 0.27, -0.27336], [-0.06936, 0.33, -0.25887], [-0.0647, 0.39, -0.24148], [-0.05823, 0.45, -0.21733], [-0.05047, 0.51, -0.18836], [-0.04555, 0.54, -0.17], [-0.03934, 0.57, -0.14682], [-0.03261, 0.6, -0.12171], [-0.02795, 0.625, -0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.08334, 0.0, -0.31103], "localEnd": [-0.08334, 0.0, -0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-17", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_17_18.add(mesh_rib_17_18);
  meshes["rib-17"] = mesh_rib_17_18;
  colliders["rib-17"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-17"] ??= [];
  destructionGroups["rib-17"].push(node_rib_17_18);

  const attachment_rib_18_19 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.0, 0.0, -0.322], "localEnd": [-0.0, 0.0, -0.322], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_18_19 = makeAttachmentEndpoint(attachment_rib_18_19);
  const node_rib_18_19 = new THREE.Group();
  node_rib_18_19.name = "Vertical rib 18__pivot";
  node_rib_18_19.scale.set(1, 1, 1);
  if (endpoint_rib_18_19) {
    node_rib_18_19.position.copy(endpoint_rib_18_19.start);
    node_rib_18_19.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_18_19.position.set(0.0, 0.0, 0.0);
    node_rib_18_19.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_18_19.userData.sculptComponent = {"id": "rib-18", "name": "Vertical rib 18", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.0, 0.0, -0.322], [-0.0, 0.1, -0.315], [-0.0, 0.2, -0.3], [-0.0, 0.27, -0.283], [-0.0, 0.33, -0.268], [-0.0, 0.39, -0.25], [-0.0, 0.45, -0.225], [-0.0, 0.51, -0.195], [-0.0, 0.54, -0.176], [-0.0, 0.57, -0.152], [-0.0, 0.6, -0.126], [-0.0, 0.625, -0.108]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.0, 0.0, -0.322], "localEnd": [-0.0, 0.0, -0.322], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-18", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_18_19.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-18", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_18_19);
  nodes["rib-18"] = node_rib_18_19;
  const mesh_rib_18_19Geometry = endpoint_rib_18_19
    ? new THREE.CylinderGeometry(endpoint_rib_18_19.endRadius, endpoint_rib_18_19.baseRadius, endpoint_rib_18_19.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.0, 0.0, -0.322], [-0.0, 0.1, -0.315], [-0.0, 0.2, -0.3], [-0.0, 0.27, -0.283], [-0.0, 0.33, -0.268], [-0.0, 0.39, -0.25], [-0.0, 0.45, -0.225], [-0.0, 0.51, -0.195], [-0.0, 0.54, -0.176], [-0.0, 0.57, -0.152], [-0.0, 0.6, -0.126], [-0.0, 0.625, -0.108]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_18_19) {
    mesh_rib_18_19Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_18_19 = new THREE.Mesh(
    mesh_rib_18_19Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_18_19.name = "Vertical rib 18";
  if (endpoint_rib_18_19) {
    mesh_rib_18_19.position.copy(endpoint_rib_18_19.midpoint);
    mesh_rib_18_19.quaternion.copy(endpoint_rib_18_19.quaternion);
  }
  mesh_rib_18_19.castShadow = options.castShadow ?? true;
  mesh_rib_18_19.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_18_19.userData.sculptComponent = {"id": "rib-18", "name": "Vertical rib 18", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.0, 0.0, -0.322], [-0.0, 0.1, -0.315], [-0.0, 0.2, -0.3], [-0.0, 0.27, -0.283], [-0.0, 0.33, -0.268], [-0.0, 0.39, -0.25], [-0.0, 0.45, -0.225], [-0.0, 0.51, -0.195], [-0.0, 0.54, -0.176], [-0.0, 0.57, -0.152], [-0.0, 0.6, -0.126], [-0.0, 0.625, -0.108]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.0, 0.0, -0.322], "localEnd": [-0.0, 0.0, -0.322], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-18", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_18_19.add(mesh_rib_18_19);
  meshes["rib-18"] = mesh_rib_18_19;
  colliders["rib-18"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-18"] ??= [];
  destructionGroups["rib-18"].push(node_rib_18_19);

  const attachment_rib_19_20 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.08334, 0.0, -0.31103], "localEnd": [0.08334, 0.0, -0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_19_20 = makeAttachmentEndpoint(attachment_rib_19_20);
  const node_rib_19_20 = new THREE.Group();
  node_rib_19_20.name = "Vertical rib 19__pivot";
  node_rib_19_20.scale.set(1, 1, 1);
  if (endpoint_rib_19_20) {
    node_rib_19_20.position.copy(endpoint_rib_19_20.start);
    node_rib_19_20.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_19_20.position.set(0.0, 0.0, 0.0);
    node_rib_19_20.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_19_20.userData.sculptComponent = {"id": "rib-19", "name": "Vertical rib 19", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.08334, 0.0, -0.31103], [0.08153, 0.1, -0.30427], [0.07765, 0.2, -0.28978], [0.07325, 0.27, -0.27336], [0.06936, 0.33, -0.25887], [0.0647, 0.39, -0.24148], [0.05823, 0.45, -0.21733], [0.05047, 0.51, -0.18836], [0.04555, 0.54, -0.17], [0.03934, 0.57, -0.14682], [0.03261, 0.6, -0.12171], [0.02795, 0.625, -0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.08334, 0.0, -0.31103], "localEnd": [0.08334, 0.0, -0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-19", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_19_20.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-19", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_19_20);
  nodes["rib-19"] = node_rib_19_20;
  const mesh_rib_19_20Geometry = endpoint_rib_19_20
    ? new THREE.CylinderGeometry(endpoint_rib_19_20.endRadius, endpoint_rib_19_20.baseRadius, endpoint_rib_19_20.length, 16, 6)
    : buildTubeGeometry({"points": [[0.08334, 0.0, -0.31103], [0.08153, 0.1, -0.30427], [0.07765, 0.2, -0.28978], [0.07325, 0.27, -0.27336], [0.06936, 0.33, -0.25887], [0.0647, 0.39, -0.24148], [0.05823, 0.45, -0.21733], [0.05047, 0.51, -0.18836], [0.04555, 0.54, -0.17], [0.03934, 0.57, -0.14682], [0.03261, 0.6, -0.12171], [0.02795, 0.625, -0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_19_20) {
    mesh_rib_19_20Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_19_20 = new THREE.Mesh(
    mesh_rib_19_20Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_19_20.name = "Vertical rib 19";
  if (endpoint_rib_19_20) {
    mesh_rib_19_20.position.copy(endpoint_rib_19_20.midpoint);
    mesh_rib_19_20.quaternion.copy(endpoint_rib_19_20.quaternion);
  }
  mesh_rib_19_20.castShadow = options.castShadow ?? true;
  mesh_rib_19_20.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_19_20.userData.sculptComponent = {"id": "rib-19", "name": "Vertical rib 19", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.08334, 0.0, -0.31103], [0.08153, 0.1, -0.30427], [0.07765, 0.2, -0.28978], [0.07325, 0.27, -0.27336], [0.06936, 0.33, -0.25887], [0.0647, 0.39, -0.24148], [0.05823, 0.45, -0.21733], [0.05047, 0.51, -0.18836], [0.04555, 0.54, -0.17], [0.03934, 0.57, -0.14682], [0.03261, 0.6, -0.12171], [0.02795, 0.625, -0.10432]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.08334, 0.0, -0.31103], "localEnd": [0.08334, 0.0, -0.31103], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-19", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_19_20.add(mesh_rib_19_20);
  meshes["rib-19"] = mesh_rib_19_20;
  colliders["rib-19"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-19"] ??= [];
  destructionGroups["rib-19"].push(node_rib_19_20);

  const attachment_rib_20_21 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.161, 0.0, -0.27886], "localEnd": [0.161, 0.0, -0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_20_21 = makeAttachmentEndpoint(attachment_rib_20_21);
  const node_rib_20_21 = new THREE.Group();
  node_rib_20_21.name = "Vertical rib 20__pivot";
  node_rib_20_21.scale.set(1, 1, 1);
  if (endpoint_rib_20_21) {
    node_rib_20_21.position.copy(endpoint_rib_20_21.start);
    node_rib_20_21.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_20_21.position.set(0.0, 0.0, 0.0);
    node_rib_20_21.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_20_21.userData.sculptComponent = {"id": "rib-20", "name": "Vertical rib 20", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.161, 0.0, -0.27886], [0.1575, 0.1, -0.2728], [0.15, 0.2, -0.25981], [0.1415, 0.27, -0.24509], [0.134, 0.33, -0.23209], [0.125, 0.39, -0.21651], [0.1125, 0.45, -0.19486], [0.0975, 0.51, -0.16887], [0.088, 0.54, -0.15242], [0.076, 0.57, -0.13164], [0.063, 0.6, -0.10912], [0.054, 0.625, -0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.161, 0.0, -0.27886], "localEnd": [0.161, 0.0, -0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-20", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_20_21.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-20", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_20_21);
  nodes["rib-20"] = node_rib_20_21;
  const mesh_rib_20_21Geometry = endpoint_rib_20_21
    ? new THREE.CylinderGeometry(endpoint_rib_20_21.endRadius, endpoint_rib_20_21.baseRadius, endpoint_rib_20_21.length, 16, 6)
    : buildTubeGeometry({"points": [[0.161, 0.0, -0.27886], [0.1575, 0.1, -0.2728], [0.15, 0.2, -0.25981], [0.1415, 0.27, -0.24509], [0.134, 0.33, -0.23209], [0.125, 0.39, -0.21651], [0.1125, 0.45, -0.19486], [0.0975, 0.51, -0.16887], [0.088, 0.54, -0.15242], [0.076, 0.57, -0.13164], [0.063, 0.6, -0.10912], [0.054, 0.625, -0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_20_21) {
    mesh_rib_20_21Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_20_21 = new THREE.Mesh(
    mesh_rib_20_21Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_20_21.name = "Vertical rib 20";
  if (endpoint_rib_20_21) {
    mesh_rib_20_21.position.copy(endpoint_rib_20_21.midpoint);
    mesh_rib_20_21.quaternion.copy(endpoint_rib_20_21.quaternion);
  }
  mesh_rib_20_21.castShadow = options.castShadow ?? true;
  mesh_rib_20_21.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_20_21.userData.sculptComponent = {"id": "rib-20", "name": "Vertical rib 20", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.161, 0.0, -0.27886], [0.1575, 0.1, -0.2728], [0.15, 0.2, -0.25981], [0.1415, 0.27, -0.24509], [0.134, 0.33, -0.23209], [0.125, 0.39, -0.21651], [0.1125, 0.45, -0.19486], [0.0975, 0.51, -0.16887], [0.088, 0.54, -0.15242], [0.076, 0.57, -0.13164], [0.063, 0.6, -0.10912], [0.054, 0.625, -0.09353]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.161, 0.0, -0.27886], "localEnd": [0.161, 0.0, -0.27886], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-20", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_20_21.add(mesh_rib_20_21);
  meshes["rib-20"] = mesh_rib_20_21;
  colliders["rib-20"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-20"] ??= [];
  destructionGroups["rib-20"].push(node_rib_20_21);

  const attachment_rib_21_22 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.22769, 0.0, -0.22769], "localEnd": [0.22769, 0.0, -0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_21_22 = makeAttachmentEndpoint(attachment_rib_21_22);
  const node_rib_21_22 = new THREE.Group();
  node_rib_21_22.name = "Vertical rib 21__pivot";
  node_rib_21_22.scale.set(1, 1, 1);
  if (endpoint_rib_21_22) {
    node_rib_21_22.position.copy(endpoint_rib_21_22.start);
    node_rib_21_22.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_21_22.position.set(0.0, 0.0, 0.0);
    node_rib_21_22.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_21_22.userData.sculptComponent = {"id": "rib-21", "name": "Vertical rib 21", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.22769, 0.0, -0.22769], [0.22274, 0.1, -0.22274], [0.21213, 0.2, -0.21213], [0.20011, 0.27, -0.20011], [0.1895, 0.33, -0.1895], [0.17678, 0.39, -0.17678], [0.1591, 0.45, -0.1591], [0.13789, 0.51, -0.13789], [0.12445, 0.54, -0.12445], [0.10748, 0.57, -0.10748], [0.0891, 0.6, -0.0891], [0.07637, 0.625, -0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.22769, 0.0, -0.22769], "localEnd": [0.22769, 0.0, -0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-21", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_21_22.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-21", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_21_22);
  nodes["rib-21"] = node_rib_21_22;
  const mesh_rib_21_22Geometry = endpoint_rib_21_22
    ? new THREE.CylinderGeometry(endpoint_rib_21_22.endRadius, endpoint_rib_21_22.baseRadius, endpoint_rib_21_22.length, 16, 6)
    : buildTubeGeometry({"points": [[0.22769, 0.0, -0.22769], [0.22274, 0.1, -0.22274], [0.21213, 0.2, -0.21213], [0.20011, 0.27, -0.20011], [0.1895, 0.33, -0.1895], [0.17678, 0.39, -0.17678], [0.1591, 0.45, -0.1591], [0.13789, 0.51, -0.13789], [0.12445, 0.54, -0.12445], [0.10748, 0.57, -0.10748], [0.0891, 0.6, -0.0891], [0.07637, 0.625, -0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_21_22) {
    mesh_rib_21_22Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_21_22 = new THREE.Mesh(
    mesh_rib_21_22Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_21_22.name = "Vertical rib 21";
  if (endpoint_rib_21_22) {
    mesh_rib_21_22.position.copy(endpoint_rib_21_22.midpoint);
    mesh_rib_21_22.quaternion.copy(endpoint_rib_21_22.quaternion);
  }
  mesh_rib_21_22.castShadow = options.castShadow ?? true;
  mesh_rib_21_22.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_21_22.userData.sculptComponent = {"id": "rib-21", "name": "Vertical rib 21", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.22769, 0.0, -0.22769], [0.22274, 0.1, -0.22274], [0.21213, 0.2, -0.21213], [0.20011, 0.27, -0.20011], [0.1895, 0.33, -0.1895], [0.17678, 0.39, -0.17678], [0.1591, 0.45, -0.1591], [0.13789, 0.51, -0.13789], [0.12445, 0.54, -0.12445], [0.10748, 0.57, -0.10748], [0.0891, 0.6, -0.0891], [0.07637, 0.625, -0.07637]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.22769, 0.0, -0.22769], "localEnd": [0.22769, 0.0, -0.22769], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-21", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_21_22.add(mesh_rib_21_22);
  meshes["rib-21"] = mesh_rib_21_22;
  colliders["rib-21"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-21"] ??= [];
  destructionGroups["rib-21"].push(node_rib_21_22);

  const attachment_rib_22_23 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.27886, 0.0, -0.161], "localEnd": [0.27886, 0.0, -0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_22_23 = makeAttachmentEndpoint(attachment_rib_22_23);
  const node_rib_22_23 = new THREE.Group();
  node_rib_22_23.name = "Vertical rib 22__pivot";
  node_rib_22_23.scale.set(1, 1, 1);
  if (endpoint_rib_22_23) {
    node_rib_22_23.position.copy(endpoint_rib_22_23.start);
    node_rib_22_23.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_22_23.position.set(0.0, 0.0, 0.0);
    node_rib_22_23.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_22_23.userData.sculptComponent = {"id": "rib-22", "name": "Vertical rib 22", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.27886, 0.0, -0.161], [0.2728, 0.1, -0.1575], [0.25981, 0.2, -0.15], [0.24509, 0.27, -0.1415], [0.23209, 0.33, -0.134], [0.21651, 0.39, -0.125], [0.19486, 0.45, -0.1125], [0.16887, 0.51, -0.0975], [0.15242, 0.54, -0.088], [0.13164, 0.57, -0.076], [0.10912, 0.6, -0.063], [0.09353, 0.625, -0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.27886, 0.0, -0.161], "localEnd": [0.27886, 0.0, -0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-22", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_22_23.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-22", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_22_23);
  nodes["rib-22"] = node_rib_22_23;
  const mesh_rib_22_23Geometry = endpoint_rib_22_23
    ? new THREE.CylinderGeometry(endpoint_rib_22_23.endRadius, endpoint_rib_22_23.baseRadius, endpoint_rib_22_23.length, 16, 6)
    : buildTubeGeometry({"points": [[0.27886, 0.0, -0.161], [0.2728, 0.1, -0.1575], [0.25981, 0.2, -0.15], [0.24509, 0.27, -0.1415], [0.23209, 0.33, -0.134], [0.21651, 0.39, -0.125], [0.19486, 0.45, -0.1125], [0.16887, 0.51, -0.0975], [0.15242, 0.54, -0.088], [0.13164, 0.57, -0.076], [0.10912, 0.6, -0.063], [0.09353, 0.625, -0.054]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_22_23) {
    mesh_rib_22_23Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_22_23 = new THREE.Mesh(
    mesh_rib_22_23Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_22_23.name = "Vertical rib 22";
  if (endpoint_rib_22_23) {
    mesh_rib_22_23.position.copy(endpoint_rib_22_23.midpoint);
    mesh_rib_22_23.quaternion.copy(endpoint_rib_22_23.quaternion);
  }
  mesh_rib_22_23.castShadow = options.castShadow ?? true;
  mesh_rib_22_23.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_22_23.userData.sculptComponent = {"id": "rib-22", "name": "Vertical rib 22", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.27886, 0.0, -0.161], [0.2728, 0.1, -0.1575], [0.25981, 0.2, -0.15], [0.24509, 0.27, -0.1415], [0.23209, 0.33, -0.134], [0.21651, 0.39, -0.125], [0.19486, 0.45, -0.1125], [0.16887, 0.51, -0.0975], [0.15242, 0.54, -0.088], [0.13164, 0.57, -0.076], [0.10912, 0.6, -0.063], [0.09353, 0.625, -0.054]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.27886, 0.0, -0.161], "localEnd": [0.27886, 0.0, -0.161], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-22", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_22_23.add(mesh_rib_22_23);
  meshes["rib-22"] = mesh_rib_22_23;
  colliders["rib-22"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-22"] ??= [];
  destructionGroups["rib-22"].push(node_rib_22_23);

  const attachment_rib_23_24 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.31103, 0.0, -0.08334], "localEnd": [0.31103, 0.0, -0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_rib_23_24 = makeAttachmentEndpoint(attachment_rib_23_24);
  const node_rib_23_24 = new THREE.Group();
  node_rib_23_24.name = "Vertical rib 23__pivot";
  node_rib_23_24.scale.set(1, 1, 1);
  if (endpoint_rib_23_24) {
    node_rib_23_24.position.copy(endpoint_rib_23_24.start);
    node_rib_23_24.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_rib_23_24.position.set(0.0, 0.0, 0.0);
    node_rib_23_24.rotation.set(0.0, 0.0, 0.0);
  }
  node_rib_23_24.userData.sculptComponent = {"id": "rib-23", "name": "Vertical rib 23", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.31103, 0.0, -0.08334], [0.30427, 0.1, -0.08153], [0.28978, 0.2, -0.07765], [0.27336, 0.27, -0.07325], [0.25887, 0.33, -0.06936], [0.24148, 0.39, -0.0647], [0.21733, 0.45, -0.05823], [0.18836, 0.51, -0.05047], [0.17, 0.54, -0.04555], [0.14682, 0.57, -0.03934], [0.12171, 0.6, -0.03261], [0.10432, 0.625, -0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.31103, 0.0, -0.08334], "localEnd": [0.31103, 0.0, -0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-23", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_23_24.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-23", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_23_24);
  nodes["rib-23"] = node_rib_23_24;
  const mesh_rib_23_24Geometry = endpoint_rib_23_24
    ? new THREE.CylinderGeometry(endpoint_rib_23_24.endRadius, endpoint_rib_23_24.baseRadius, endpoint_rib_23_24.length, 16, 6)
    : buildTubeGeometry({"points": [[0.31103, 0.0, -0.08334], [0.30427, 0.1, -0.08153], [0.28978, 0.2, -0.07765], [0.27336, 0.27, -0.07325], [0.25887, 0.33, -0.06936], [0.24148, 0.39, -0.0647], [0.21733, 0.45, -0.05823], [0.18836, 0.51, -0.05047], [0.17, 0.54, -0.04555], [0.14682, 0.57, -0.03934], [0.12171, 0.6, -0.03261], [0.10432, 0.625, -0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false});
  if (!endpoint_rib_23_24) {
    mesh_rib_23_24Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rib_23_24 = new THREE.Mesh(
    mesh_rib_23_24Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rib_23_24.name = "Vertical rib 23";
  if (endpoint_rib_23_24) {
    mesh_rib_23_24.position.copy(endpoint_rib_23_24.midpoint);
    mesh_rib_23_24.quaternion.copy(endpoint_rib_23_24.quaternion);
  }
  mesh_rib_23_24.castShadow = options.castShadow ?? true;
  mesh_rib_23_24.receiveShadow = options.receiveShadow ?? true;
  mesh_rib_23_24.userData.sculptComponent = {"id": "rib-23", "name": "Vertical rib 23", "level": "meso", "role": "structure", "importance": 0.9, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "geometryDescriptor": {"topologyIntent": "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube). Follows the bell profile from rim to neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.31103, 0.0, -0.08334], [0.30427, 0.1, -0.08153], [0.28978, 0.2, -0.07765], [0.27336, 0.27, -0.07325], [0.25887, 0.33, -0.06936], [0.24148, 0.39, -0.0647], [0.21733, 0.45, -0.05823], [0.18836, 0.51, -0.05047], [0.17, 0.54, -0.04555], [0.14682, 0.57, -0.03934], [0.12171, 0.6, -0.03261], [0.10432, 0.625, -0.02795]], "radius": 0.011, "radialSegments": 8, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.31103, 0.0, -0.08334], "localEnd": [0.31103, 0.0, -0.08334], "contactType": "lashed-overlap", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-23", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_rib_23_24.add(mesh_rib_23_24);
  meshes["rib-23"] = mesh_rib_23_24;
  colliders["rib-23"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["rib-23"] ??= [];
  destructionGroups["rib-23"].push(node_rib_23_24);

  const attachment_hoop_1_25 = {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.32585, 0.0, 0.0], "localEnd": [0.32585, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_hoop_1_25 = makeAttachmentEndpoint(attachment_hoop_1_25);
  const node_hoop_1_25 = new THREE.Group();
  node_hoop_1_25.name = "Horizontal hoop 1__pivot";
  node_hoop_1_25.scale.set(1, 1, 1);
  if (endpoint_hoop_1_25) {
    node_hoop_1_25.position.copy(endpoint_hoop_1_25.start);
    node_hoop_1_25.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_hoop_1_25.position.set(0.0, 0.165, 0.0);
    node_hoop_1_25.rotation.set(0.0, 0.0, 0.0);
  }
  node_hoop_1_25.userData.sculptComponent = {"id": "hoop-1", "name": "Horizontal hoop 1", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "geometryDescriptor": {"topologyIntent": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.32585, 0.0, 0.0], [0.3209, 0.0, 0.05658], [0.3062, 0.0, 0.11145], [0.28219, 0.0, 0.16292], [0.24962, 0.0, 0.20945], [0.20945, 0.0, 0.24962], [0.16293, 0.0, 0.28219], [0.11145, 0.0, 0.3062], [0.05658, 0.0, 0.3209], [0.0, 0.0, 0.32585], [-0.05658, 0.0, 0.3209], [-0.11145, 0.0, 0.3062], [-0.16292, 0.0, 0.28219], [-0.20945, 0.0, 0.24962], [-0.24962, 0.0, 0.20945], [-0.28219, 0.0, 0.16293], [-0.3062, 0.0, 0.11145], [-0.3209, 0.0, 0.05658], [-0.32585, 0.0, 0.0], [-0.3209, 0.0, -0.05658], [-0.3062, 0.0, -0.11145], [-0.28219, 0.0, -0.16293], [-0.24962, 0.0, -0.20945], [-0.20945, 0.0, -0.24962], [-0.16293, 0.0, -0.28219], [-0.11145, 0.0, -0.3062], [-0.05658, 0.0, -0.3209], [-0.0, 0.0, -0.32585], [0.05658, 0.0, -0.3209], [0.11145, 0.0, -0.3062], [0.16292, 0.0, -0.28219], [0.20945, 0.0, -0.24962], [0.24962, 0.0, -0.20945], [0.28219, 0.0, -0.16292], [0.3062, 0.0, -0.11145], [0.3209, 0.0, -0.05658]], "radius": 0.012, "radialSegments": 8, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.32585, 0.0, 0.0], "localEnd": [0.32585, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.165, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-1", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "hoop-ring", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "cross-lashing", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_hoop_1_25.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-1", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_hoop_1_25);
  nodes["hoop-1"] = node_hoop_1_25;
  const mesh_hoop_1_25Geometry = endpoint_hoop_1_25
    ? new THREE.CylinderGeometry(endpoint_hoop_1_25.endRadius, endpoint_hoop_1_25.baseRadius, endpoint_hoop_1_25.length, 16, 6)
    : buildTubeGeometry({"points": [[0.32585, 0.0, 0.0], [0.3209, 0.0, 0.05658], [0.3062, 0.0, 0.11145], [0.28219, 0.0, 0.16292], [0.24962, 0.0, 0.20945], [0.20945, 0.0, 0.24962], [0.16293, 0.0, 0.28219], [0.11145, 0.0, 0.3062], [0.05658, 0.0, 0.3209], [0.0, 0.0, 0.32585], [-0.05658, 0.0, 0.3209], [-0.11145, 0.0, 0.3062], [-0.16292, 0.0, 0.28219], [-0.20945, 0.0, 0.24962], [-0.24962, 0.0, 0.20945], [-0.28219, 0.0, 0.16293], [-0.3062, 0.0, 0.11145], [-0.3209, 0.0, 0.05658], [-0.32585, 0.0, 0.0], [-0.3209, 0.0, -0.05658], [-0.3062, 0.0, -0.11145], [-0.28219, 0.0, -0.16293], [-0.24962, 0.0, -0.20945], [-0.20945, 0.0, -0.24962], [-0.16293, 0.0, -0.28219], [-0.11145, 0.0, -0.3062], [-0.05658, 0.0, -0.3209], [-0.0, 0.0, -0.32585], [0.05658, 0.0, -0.3209], [0.11145, 0.0, -0.3062], [0.16292, 0.0, -0.28219], [0.20945, 0.0, -0.24962], [0.24962, 0.0, -0.20945], [0.28219, 0.0, -0.16292], [0.3062, 0.0, -0.11145], [0.3209, 0.0, -0.05658]], "radius": 0.012, "radialSegments": 8, "closed": true});
  if (!endpoint_hoop_1_25) {
    mesh_hoop_1_25Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_hoop_1_25 = new THREE.Mesh(
    mesh_hoop_1_25Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_hoop_1_25.name = "Horizontal hoop 1";
  if (endpoint_hoop_1_25) {
    mesh_hoop_1_25.position.copy(endpoint_hoop_1_25.midpoint);
    mesh_hoop_1_25.quaternion.copy(endpoint_hoop_1_25.quaternion);
  }
  mesh_hoop_1_25.castShadow = options.castShadow ?? true;
  mesh_hoop_1_25.receiveShadow = options.receiveShadow ?? true;
  mesh_hoop_1_25.userData.sculptComponent = {"id": "hoop-1", "name": "Horizontal hoop 1", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "geometryDescriptor": {"topologyIntent": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.32585, 0.0, 0.0], [0.3209, 0.0, 0.05658], [0.3062, 0.0, 0.11145], [0.28219, 0.0, 0.16292], [0.24962, 0.0, 0.20945], [0.20945, 0.0, 0.24962], [0.16293, 0.0, 0.28219], [0.11145, 0.0, 0.3062], [0.05658, 0.0, 0.3209], [0.0, 0.0, 0.32585], [-0.05658, 0.0, 0.3209], [-0.11145, 0.0, 0.3062], [-0.16292, 0.0, 0.28219], [-0.20945, 0.0, 0.24962], [-0.24962, 0.0, 0.20945], [-0.28219, 0.0, 0.16293], [-0.3062, 0.0, 0.11145], [-0.3209, 0.0, 0.05658], [-0.32585, 0.0, 0.0], [-0.3209, 0.0, -0.05658], [-0.3062, 0.0, -0.11145], [-0.28219, 0.0, -0.16293], [-0.24962, 0.0, -0.20945], [-0.20945, 0.0, -0.24962], [-0.16293, 0.0, -0.28219], [-0.11145, 0.0, -0.3062], [-0.05658, 0.0, -0.3209], [-0.0, 0.0, -0.32585], [0.05658, 0.0, -0.3209], [0.11145, 0.0, -0.3062], [0.16292, 0.0, -0.28219], [0.20945, 0.0, -0.24962], [0.24962, 0.0, -0.20945], [0.28219, 0.0, -0.16292], [0.3062, 0.0, -0.11145], [0.3209, 0.0, -0.05658]], "radius": 0.012, "radialSegments": 8, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.32585, 0.0, 0.0], "localEnd": [0.32585, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.165, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-1", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "hoop-ring", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "cross-lashing", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_hoop_1_25.add(mesh_hoop_1_25);
  meshes["hoop-1"] = mesh_hoop_1_25;
  colliders["hoop-1"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["hoop-1"] ??= [];
  destructionGroups["hoop-1"].push(node_hoop_1_25);

  const attachment_hoop_2_26 = {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2911, 0.0, 0.0], "localEnd": [0.2911, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_hoop_2_26 = makeAttachmentEndpoint(attachment_hoop_2_26);
  const node_hoop_2_26 = new THREE.Group();
  node_hoop_2_26.name = "Horizontal hoop 2__pivot";
  node_hoop_2_26.scale.set(1, 1, 1);
  if (endpoint_hoop_2_26) {
    node_hoop_2_26.position.copy(endpoint_hoop_2_26.start);
    node_hoop_2_26.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_hoop_2_26.position.set(0.0, 0.32, 0.0);
    node_hoop_2_26.rotation.set(0.0, 0.0, 0.0);
  }
  node_hoop_2_26.userData.sculptComponent = {"id": "hoop-2", "name": "Horizontal hoop 2", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "geometryDescriptor": {"topologyIntent": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.2911, 0.0, 0.0], [0.28668, 0.0, 0.05055], [0.27354, 0.0, 0.09956], [0.2521, 0.0, 0.14555], [0.223, 0.0, 0.18712], [0.18712, 0.0, 0.223], [0.14555, 0.0, 0.2521], [0.09956, 0.0, 0.27354], [0.05055, 0.0, 0.28668], [0.0, 0.0, 0.2911], [-0.05055, 0.0, 0.28668], [-0.09956, 0.0, 0.27354], [-0.14555, 0.0, 0.2521], [-0.18712, 0.0, 0.223], [-0.223, 0.0, 0.18712], [-0.2521, 0.0, 0.14555], [-0.27354, 0.0, 0.09956], [-0.28668, 0.0, 0.05055], [-0.2911, 0.0, 0.0], [-0.28668, 0.0, -0.05055], [-0.27354, 0.0, -0.09956], [-0.2521, 0.0, -0.14555], [-0.223, 0.0, -0.18712], [-0.18712, 0.0, -0.223], [-0.14555, 0.0, -0.2521], [-0.09956, 0.0, -0.27354], [-0.05055, 0.0, -0.28668], [-0.0, 0.0, -0.2911], [0.05055, 0.0, -0.28668], [0.09956, 0.0, -0.27354], [0.14555, 0.0, -0.2521], [0.18712, 0.0, -0.223], [0.223, 0.0, -0.18712], [0.2521, 0.0, -0.14555], [0.27354, 0.0, -0.09956], [0.28668, 0.0, -0.05055]], "radius": 0.012, "radialSegments": 8, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2911, 0.0, 0.0], "localEnd": [0.2911, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.32, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_hoop_2_26.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_hoop_2_26);
  nodes["hoop-2"] = node_hoop_2_26;
  const mesh_hoop_2_26Geometry = endpoint_hoop_2_26
    ? new THREE.CylinderGeometry(endpoint_hoop_2_26.endRadius, endpoint_hoop_2_26.baseRadius, endpoint_hoop_2_26.length, 16, 6)
    : buildTubeGeometry({"points": [[0.2911, 0.0, 0.0], [0.28668, 0.0, 0.05055], [0.27354, 0.0, 0.09956], [0.2521, 0.0, 0.14555], [0.223, 0.0, 0.18712], [0.18712, 0.0, 0.223], [0.14555, 0.0, 0.2521], [0.09956, 0.0, 0.27354], [0.05055, 0.0, 0.28668], [0.0, 0.0, 0.2911], [-0.05055, 0.0, 0.28668], [-0.09956, 0.0, 0.27354], [-0.14555, 0.0, 0.2521], [-0.18712, 0.0, 0.223], [-0.223, 0.0, 0.18712], [-0.2521, 0.0, 0.14555], [-0.27354, 0.0, 0.09956], [-0.28668, 0.0, 0.05055], [-0.2911, 0.0, 0.0], [-0.28668, 0.0, -0.05055], [-0.27354, 0.0, -0.09956], [-0.2521, 0.0, -0.14555], [-0.223, 0.0, -0.18712], [-0.18712, 0.0, -0.223], [-0.14555, 0.0, -0.2521], [-0.09956, 0.0, -0.27354], [-0.05055, 0.0, -0.28668], [-0.0, 0.0, -0.2911], [0.05055, 0.0, -0.28668], [0.09956, 0.0, -0.27354], [0.14555, 0.0, -0.2521], [0.18712, 0.0, -0.223], [0.223, 0.0, -0.18712], [0.2521, 0.0, -0.14555], [0.27354, 0.0, -0.09956], [0.28668, 0.0, -0.05055]], "radius": 0.012, "radialSegments": 8, "closed": true});
  if (!endpoint_hoop_2_26) {
    mesh_hoop_2_26Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_hoop_2_26 = new THREE.Mesh(
    mesh_hoop_2_26Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_hoop_2_26.name = "Horizontal hoop 2";
  if (endpoint_hoop_2_26) {
    mesh_hoop_2_26.position.copy(endpoint_hoop_2_26.midpoint);
    mesh_hoop_2_26.quaternion.copy(endpoint_hoop_2_26.quaternion);
  }
  mesh_hoop_2_26.castShadow = options.castShadow ?? true;
  mesh_hoop_2_26.receiveShadow = options.receiveShadow ?? true;
  mesh_hoop_2_26.userData.sculptComponent = {"id": "hoop-2", "name": "Horizontal hoop 2", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "geometryDescriptor": {"topologyIntent": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.2911, 0.0, 0.0], [0.28668, 0.0, 0.05055], [0.27354, 0.0, 0.09956], [0.2521, 0.0, 0.14555], [0.223, 0.0, 0.18712], [0.18712, 0.0, 0.223], [0.14555, 0.0, 0.2521], [0.09956, 0.0, 0.27354], [0.05055, 0.0, 0.28668], [0.0, 0.0, 0.2911], [-0.05055, 0.0, 0.28668], [-0.09956, 0.0, 0.27354], [-0.14555, 0.0, 0.2521], [-0.18712, 0.0, 0.223], [-0.223, 0.0, 0.18712], [-0.2521, 0.0, 0.14555], [-0.27354, 0.0, 0.09956], [-0.28668, 0.0, 0.05055], [-0.2911, 0.0, 0.0], [-0.28668, 0.0, -0.05055], [-0.27354, 0.0, -0.09956], [-0.2521, 0.0, -0.14555], [-0.223, 0.0, -0.18712], [-0.18712, 0.0, -0.223], [-0.14555, 0.0, -0.2521], [-0.09956, 0.0, -0.27354], [-0.05055, 0.0, -0.28668], [-0.0, 0.0, -0.2911], [0.05055, 0.0, -0.28668], [0.09956, 0.0, -0.27354], [0.14555, 0.0, -0.2521], [0.18712, 0.0, -0.223], [0.223, 0.0, -0.18712], [0.2521, 0.0, -0.14555], [0.27354, 0.0, -0.09956], [0.28668, 0.0, -0.05055]], "radius": 0.012, "radialSegments": 8, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2911, 0.0, 0.0], "localEnd": [0.2911, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.32, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_hoop_2_26.add(mesh_hoop_2_26);
  meshes["hoop-2"] = mesh_hoop_2_26;
  colliders["hoop-2"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["hoop-2"] ??= [];
  destructionGroups["hoop-2"].push(node_hoop_2_26);

  const attachment_hoop_3_27 = {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2356, 0.0, 0.0], "localEnd": [0.2356, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_hoop_3_27 = makeAttachmentEndpoint(attachment_hoop_3_27);
  const node_hoop_3_27 = new THREE.Group();
  node_hoop_3_27.name = "Horizontal hoop 3__pivot";
  node_hoop_3_27.scale.set(1, 1, 1);
  if (endpoint_hoop_3_27) {
    node_hoop_3_27.position.copy(endpoint_hoop_3_27.start);
    node_hoop_3_27.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_hoop_3_27.position.set(0.0, 0.47, 0.0);
    node_hoop_3_27.rotation.set(0.0, 0.0, 0.0);
  }
  node_hoop_3_27.userData.sculptComponent = {"id": "hoop-3", "name": "Horizontal hoop 3", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "geometryDescriptor": {"topologyIntent": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.2356, 0.0, 0.0], [0.23202, 0.0, 0.04091], [0.22139, 0.0, 0.08058], [0.20404, 0.0, 0.1178], [0.18048, 0.0, 0.15144], [0.15144, 0.0, 0.18048], [0.1178, 0.0, 0.20404], [0.08058, 0.0, 0.22139], [0.04091, 0.0, 0.23202], [0.0, 0.0, 0.2356], [-0.04091, 0.0, 0.23202], [-0.08058, 0.0, 0.22139], [-0.1178, 0.0, 0.20404], [-0.15144, 0.0, 0.18048], [-0.18048, 0.0, 0.15144], [-0.20404, 0.0, 0.1178], [-0.22139, 0.0, 0.08058], [-0.23202, 0.0, 0.04091], [-0.2356, 0.0, 0.0], [-0.23202, 0.0, -0.04091], [-0.22139, 0.0, -0.08058], [-0.20404, 0.0, -0.1178], [-0.18048, 0.0, -0.15144], [-0.15144, 0.0, -0.18048], [-0.1178, 0.0, -0.20404], [-0.08058, 0.0, -0.22139], [-0.04091, 0.0, -0.23202], [-0.0, 0.0, -0.2356], [0.04091, 0.0, -0.23202], [0.08058, 0.0, -0.22139], [0.1178, 0.0, -0.20404], [0.15144, 0.0, -0.18048], [0.18048, 0.0, -0.15144], [0.20404, 0.0, -0.1178], [0.22139, 0.0, -0.08058], [0.23202, 0.0, -0.04091]], "radius": 0.012, "radialSegments": 8, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2356, 0.0, 0.0], "localEnd": [0.2356, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.47, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_hoop_3_27.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_hoop_3_27);
  nodes["hoop-3"] = node_hoop_3_27;
  const mesh_hoop_3_27Geometry = endpoint_hoop_3_27
    ? new THREE.CylinderGeometry(endpoint_hoop_3_27.endRadius, endpoint_hoop_3_27.baseRadius, endpoint_hoop_3_27.length, 16, 6)
    : buildTubeGeometry({"points": [[0.2356, 0.0, 0.0], [0.23202, 0.0, 0.04091], [0.22139, 0.0, 0.08058], [0.20404, 0.0, 0.1178], [0.18048, 0.0, 0.15144], [0.15144, 0.0, 0.18048], [0.1178, 0.0, 0.20404], [0.08058, 0.0, 0.22139], [0.04091, 0.0, 0.23202], [0.0, 0.0, 0.2356], [-0.04091, 0.0, 0.23202], [-0.08058, 0.0, 0.22139], [-0.1178, 0.0, 0.20404], [-0.15144, 0.0, 0.18048], [-0.18048, 0.0, 0.15144], [-0.20404, 0.0, 0.1178], [-0.22139, 0.0, 0.08058], [-0.23202, 0.0, 0.04091], [-0.2356, 0.0, 0.0], [-0.23202, 0.0, -0.04091], [-0.22139, 0.0, -0.08058], [-0.20404, 0.0, -0.1178], [-0.18048, 0.0, -0.15144], [-0.15144, 0.0, -0.18048], [-0.1178, 0.0, -0.20404], [-0.08058, 0.0, -0.22139], [-0.04091, 0.0, -0.23202], [-0.0, 0.0, -0.2356], [0.04091, 0.0, -0.23202], [0.08058, 0.0, -0.22139], [0.1178, 0.0, -0.20404], [0.15144, 0.0, -0.18048], [0.18048, 0.0, -0.15144], [0.20404, 0.0, -0.1178], [0.22139, 0.0, -0.08058], [0.23202, 0.0, -0.04091]], "radius": 0.012, "radialSegments": 8, "closed": true});
  if (!endpoint_hoop_3_27) {
    mesh_hoop_3_27Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_hoop_3_27 = new THREE.Mesh(
    mesh_hoop_3_27Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_hoop_3_27.name = "Horizontal hoop 3";
  if (endpoint_hoop_3_27) {
    mesh_hoop_3_27.position.copy(endpoint_hoop_3_27.midpoint);
    mesh_hoop_3_27.quaternion.copy(endpoint_hoop_3_27.quaternion);
  }
  mesh_hoop_3_27.castShadow = options.castShadow ?? true;
  mesh_hoop_3_27.receiveShadow = options.receiveShadow ?? true;
  mesh_hoop_3_27.userData.sculptComponent = {"id": "hoop-3", "name": "Horizontal hoop 3", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "geometryDescriptor": {"topologyIntent": "Closed horizontal ring lashed on the OUTSIDE of the ribs.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.2356, 0.0, 0.0], [0.23202, 0.0, 0.04091], [0.22139, 0.0, 0.08058], [0.20404, 0.0, 0.1178], [0.18048, 0.0, 0.15144], [0.15144, 0.0, 0.18048], [0.1178, 0.0, 0.20404], [0.08058, 0.0, 0.22139], [0.04091, 0.0, 0.23202], [0.0, 0.0, 0.2356], [-0.04091, 0.0, 0.23202], [-0.08058, 0.0, 0.22139], [-0.1178, 0.0, 0.20404], [-0.15144, 0.0, 0.18048], [-0.18048, 0.0, 0.15144], [-0.20404, 0.0, 0.1178], [-0.22139, 0.0, 0.08058], [-0.23202, 0.0, 0.04091], [-0.2356, 0.0, 0.0], [-0.23202, 0.0, -0.04091], [-0.22139, 0.0, -0.08058], [-0.20404, 0.0, -0.1178], [-0.18048, 0.0, -0.15144], [-0.15144, 0.0, -0.18048], [-0.1178, 0.0, -0.20404], [-0.08058, 0.0, -0.22139], [-0.04091, 0.0, -0.23202], [-0.0, 0.0, -0.2356], [0.04091, 0.0, -0.23202], [0.08058, 0.0, -0.22139], [0.1178, 0.0, -0.20404], [0.15144, 0.0, -0.18048], [0.18048, 0.0, -0.15144], [0.20404, 0.0, -0.1178], [0.22139, 0.0, -0.08058], [0.23202, 0.0, -0.04091]], "radius": 0.012, "radialSegments": 8, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2356, 0.0, 0.0], "localEnd": [0.2356, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.47, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(211, 148, 69, 1.0)", "secondaryAlbedo": "rgba(185, 119, 46, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_hoop_3_27.add(mesh_hoop_3_27);
  meshes["hoop-3"] = mesh_hoop_3_27;
  colliders["hoop-3"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["hoop-3"] ??= [];
  destructionGroups["hoop-3"].push(node_hoop_3_27);

  const attachment_neck_collar_28 = {"parentId": "base-rim", "parentSocket": "rib-tops", "localStart": [0.105, 0.0, 0.0], "localEnd": [0.105, 0.0, 0.0], "contactType": "coil-binding", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_neck_collar_28 = makeAttachmentEndpoint(attachment_neck_collar_28);
  const node_neck_collar_28 = new THREE.Group();
  node_neck_collar_28.name = "Neck collar coil (lower)__pivot";
  node_neck_collar_28.scale.set(1, 1, 1);
  if (endpoint_neck_collar_28) {
    node_neck_collar_28.position.copy(endpoint_neck_collar_28.start);
    node_neck_collar_28.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_neck_collar_28.position.set(0.0, 0.635, 0.0);
    node_neck_collar_28.rotation.set(0.0, 0.0, 0.0);
  }
  node_neck_collar_28.userData.sculptComponent = {"id": "neck-collar", "name": "Neck collar coil (lower)", "level": "macro", "role": "connector", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Coiled rattan ring binding the rib tops into the neck.", "geometryDescriptor": {"topologyIntent": "Coiled rattan ring binding the rib tops into the neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.105, 0.0, 0.0], [0.10237, 0.0, 0.02336], [0.0946, 0.0, 0.04556], [0.08209, 0.0, 0.06547], [0.06547, 0.0, 0.08209], [0.04556, 0.0, 0.0946], [0.02336, 0.0, 0.10237], [0.0, 0.0, 0.105], [-0.02336, 0.0, 0.10237], [-0.04556, 0.0, 0.0946], [-0.06547, 0.0, 0.08209], [-0.08209, 0.0, 0.06547], [-0.0946, 0.0, 0.04556], [-0.10237, 0.0, 0.02336], [-0.105, 0.0, 0.0], [-0.10237, 0.0, -0.02336], [-0.0946, 0.0, -0.04556], [-0.08209, 0.0, -0.06547], [-0.06547, 0.0, -0.08209], [-0.04556, 0.0, -0.0946], [-0.02336, 0.0, -0.10237], [-0.0, 0.0, -0.105], [0.02336, 0.0, -0.10237], [0.04556, 0.0, -0.0946], [0.06547, 0.0, -0.08209], [0.08209, 0.0, -0.06547], [0.0946, 0.0, -0.04556], [0.10237, 0.0, -0.02336]], "radius": 0.015, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-tops", "localStart": [0.105, 0.0, 0.0], "localEnd": [0.105, 0.0, 0.0], "contactType": "coil-binding", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.635, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "neck-collar", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "coil-grooves", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_neck_collar_28.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "neck-collar", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_neck_collar_28);
  nodes["neck-collar"] = node_neck_collar_28;
  const mesh_neck_collar_28Geometry = endpoint_neck_collar_28
    ? new THREE.CylinderGeometry(endpoint_neck_collar_28.endRadius, endpoint_neck_collar_28.baseRadius, endpoint_neck_collar_28.length, 16, 6)
    : buildTubeGeometry({"points": [[0.105, 0.0, 0.0], [0.10237, 0.0, 0.02336], [0.0946, 0.0, 0.04556], [0.08209, 0.0, 0.06547], [0.06547, 0.0, 0.08209], [0.04556, 0.0, 0.0946], [0.02336, 0.0, 0.10237], [0.0, 0.0, 0.105], [-0.02336, 0.0, 0.10237], [-0.04556, 0.0, 0.0946], [-0.06547, 0.0, 0.08209], [-0.08209, 0.0, 0.06547], [-0.0946, 0.0, 0.04556], [-0.10237, 0.0, 0.02336], [-0.105, 0.0, 0.0], [-0.10237, 0.0, -0.02336], [-0.0946, 0.0, -0.04556], [-0.08209, 0.0, -0.06547], [-0.06547, 0.0, -0.08209], [-0.04556, 0.0, -0.0946], [-0.02336, 0.0, -0.10237], [-0.0, 0.0, -0.105], [0.02336, 0.0, -0.10237], [0.04556, 0.0, -0.0946], [0.06547, 0.0, -0.08209], [0.08209, 0.0, -0.06547], [0.0946, 0.0, -0.04556], [0.10237, 0.0, -0.02336]], "radius": 0.015, "radialSegments": 10, "closed": true});
  if (!endpoint_neck_collar_28) {
    mesh_neck_collar_28Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_neck_collar_28 = new THREE.Mesh(
    mesh_neck_collar_28Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_neck_collar_28.name = "Neck collar coil (lower)";
  if (endpoint_neck_collar_28) {
    mesh_neck_collar_28.position.copy(endpoint_neck_collar_28.midpoint);
    mesh_neck_collar_28.quaternion.copy(endpoint_neck_collar_28.quaternion);
  }
  mesh_neck_collar_28.castShadow = options.castShadow ?? true;
  mesh_neck_collar_28.receiveShadow = options.receiveShadow ?? true;
  mesh_neck_collar_28.userData.sculptComponent = {"id": "neck-collar", "name": "Neck collar coil (lower)", "level": "macro", "role": "connector", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Coiled rattan ring binding the rib tops into the neck.", "geometryDescriptor": {"topologyIntent": "Coiled rattan ring binding the rib tops into the neck.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.105, 0.0, 0.0], [0.10237, 0.0, 0.02336], [0.0946, 0.0, 0.04556], [0.08209, 0.0, 0.06547], [0.06547, 0.0, 0.08209], [0.04556, 0.0, 0.0946], [0.02336, 0.0, 0.10237], [0.0, 0.0, 0.105], [-0.02336, 0.0, 0.10237], [-0.04556, 0.0, 0.0946], [-0.06547, 0.0, 0.08209], [-0.08209, 0.0, 0.06547], [-0.0946, 0.0, 0.04556], [-0.10237, 0.0, 0.02336], [-0.105, 0.0, 0.0], [-0.10237, 0.0, -0.02336], [-0.0946, 0.0, -0.04556], [-0.08209, 0.0, -0.06547], [-0.06547, 0.0, -0.08209], [-0.04556, 0.0, -0.0946], [-0.02336, 0.0, -0.10237], [-0.0, 0.0, -0.105], [0.02336, 0.0, -0.10237], [0.04556, 0.0, -0.0946], [0.06547, 0.0, -0.08209], [0.08209, 0.0, -0.06547], [0.0946, 0.0, -0.04556], [0.10237, 0.0, -0.02336]], "radius": 0.015, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-tops", "localStart": [0.105, 0.0, 0.0], "localEnd": [0.105, 0.0, 0.0], "contactType": "coil-binding", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.635, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "neck-collar", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "coil-grooves", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_neck_collar_28.add(mesh_neck_collar_28);
  meshes["neck-collar"] = mesh_neck_collar_28;
  colliders["neck-collar"] = {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["neck-collar"] ??= [];
  destructionGroups["neck-collar"].push(node_neck_collar_28);

  const attachment_collar_coil_2_29 = {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.104, 0.0, 0.0], "localEnd": [0.104, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_collar_coil_2_29 = makeAttachmentEndpoint(attachment_collar_coil_2_29);
  const node_collar_coil_2_29 = new THREE.Group();
  node_collar_coil_2_29.name = "Neck collar coil 2__pivot";
  node_collar_coil_2_29.scale.set(1, 1, 1);
  if (endpoint_collar_coil_2_29) {
    node_collar_coil_2_29.position.copy(endpoint_collar_coil_2_29.start);
    node_collar_coil_2_29.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_collar_coil_2_29.position.set(0.0, 0.030000000000000027, 0.0);
    node_collar_coil_2_29.rotation.set(0.0, 0.0, 0.0);
  }
  node_collar_coil_2_29.userData.sculptComponent = {"id": "collar-coil-2", "name": "Neck collar coil 2", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Stacked coil ring above the previous one.", "geometryDescriptor": {"topologyIntent": "Stacked coil ring above the previous one.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.104, 0.0, 0.0], [0.10139, 0.0, 0.02314], [0.0937, 0.0, 0.04512], [0.08131, 0.0, 0.06484], [0.06484, 0.0, 0.08131], [0.04512, 0.0, 0.0937], [0.02314, 0.0, 0.10139], [0.0, 0.0, 0.104], [-0.02314, 0.0, 0.10139], [-0.04512, 0.0, 0.0937], [-0.06484, 0.0, 0.08131], [-0.08131, 0.0, 0.06484], [-0.0937, 0.0, 0.04512], [-0.10139, 0.0, 0.02314], [-0.104, 0.0, 0.0], [-0.10139, 0.0, -0.02314], [-0.0937, 0.0, -0.04512], [-0.08131, 0.0, -0.06484], [-0.06484, 0.0, -0.08131], [-0.04512, 0.0, -0.0937], [-0.02314, 0.0, -0.10139], [-0.0, 0.0, -0.104], [0.02314, 0.0, -0.10139], [0.04512, 0.0, -0.0937], [0.06484, 0.0, -0.08131], [0.08131, 0.0, -0.06484], [0.0937, 0.0, -0.04512], [0.10139, 0.0, -0.02314]], "radius": 0.015, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.104, 0.0, 0.0], "localEnd": [0.104, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.030000000000000027, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_collar_coil_2_29.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["neck-collar"] ?? root).add(node_collar_coil_2_29);
  nodes["collar-coil-2"] = node_collar_coil_2_29;
  const mesh_collar_coil_2_29Geometry = endpoint_collar_coil_2_29
    ? new THREE.CylinderGeometry(endpoint_collar_coil_2_29.endRadius, endpoint_collar_coil_2_29.baseRadius, endpoint_collar_coil_2_29.length, 16, 6)
    : buildTubeGeometry({"points": [[0.104, 0.0, 0.0], [0.10139, 0.0, 0.02314], [0.0937, 0.0, 0.04512], [0.08131, 0.0, 0.06484], [0.06484, 0.0, 0.08131], [0.04512, 0.0, 0.0937], [0.02314, 0.0, 0.10139], [0.0, 0.0, 0.104], [-0.02314, 0.0, 0.10139], [-0.04512, 0.0, 0.0937], [-0.06484, 0.0, 0.08131], [-0.08131, 0.0, 0.06484], [-0.0937, 0.0, 0.04512], [-0.10139, 0.0, 0.02314], [-0.104, 0.0, 0.0], [-0.10139, 0.0, -0.02314], [-0.0937, 0.0, -0.04512], [-0.08131, 0.0, -0.06484], [-0.06484, 0.0, -0.08131], [-0.04512, 0.0, -0.0937], [-0.02314, 0.0, -0.10139], [-0.0, 0.0, -0.104], [0.02314, 0.0, -0.10139], [0.04512, 0.0, -0.0937], [0.06484, 0.0, -0.08131], [0.08131, 0.0, -0.06484], [0.0937, 0.0, -0.04512], [0.10139, 0.0, -0.02314]], "radius": 0.015, "radialSegments": 10, "closed": true});
  if (!endpoint_collar_coil_2_29) {
    mesh_collar_coil_2_29Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_collar_coil_2_29 = new THREE.Mesh(
    mesh_collar_coil_2_29Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_collar_coil_2_29.name = "Neck collar coil 2";
  if (endpoint_collar_coil_2_29) {
    mesh_collar_coil_2_29.position.copy(endpoint_collar_coil_2_29.midpoint);
    mesh_collar_coil_2_29.quaternion.copy(endpoint_collar_coil_2_29.quaternion);
  }
  mesh_collar_coil_2_29.castShadow = options.castShadow ?? true;
  mesh_collar_coil_2_29.receiveShadow = options.receiveShadow ?? true;
  mesh_collar_coil_2_29.userData.sculptComponent = {"id": "collar-coil-2", "name": "Neck collar coil 2", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Stacked coil ring above the previous one.", "geometryDescriptor": {"topologyIntent": "Stacked coil ring above the previous one.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.104, 0.0, 0.0], [0.10139, 0.0, 0.02314], [0.0937, 0.0, 0.04512], [0.08131, 0.0, 0.06484], [0.06484, 0.0, 0.08131], [0.04512, 0.0, 0.0937], [0.02314, 0.0, 0.10139], [0.0, 0.0, 0.104], [-0.02314, 0.0, 0.10139], [-0.04512, 0.0, 0.0937], [-0.06484, 0.0, 0.08131], [-0.08131, 0.0, 0.06484], [-0.0937, 0.0, 0.04512], [-0.10139, 0.0, 0.02314], [-0.104, 0.0, 0.0], [-0.10139, 0.0, -0.02314], [-0.0937, 0.0, -0.04512], [-0.08131, 0.0, -0.06484], [-0.06484, 0.0, -0.08131], [-0.04512, 0.0, -0.0937], [-0.02314, 0.0, -0.10139], [-0.0, 0.0, -0.104], [0.02314, 0.0, -0.10139], [0.04512, 0.0, -0.0937], [0.06484, 0.0, -0.08131], [0.08131, 0.0, -0.06484], [0.0937, 0.0, -0.04512], [0.10139, 0.0, -0.02314]], "radius": 0.015, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.104, 0.0, 0.0], "localEnd": [0.104, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.030000000000000027, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_collar_coil_2_29.add(mesh_collar_coil_2_29);
  meshes["collar-coil-2"] = mesh_collar_coil_2_29;
  colliders["collar-coil-2"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["collar-coil-2"] ??= [];
  destructionGroups["collar-coil-2"].push(node_collar_coil_2_29);

  const attachment_collar_coil_3_30 = {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.1, 0.0, 0.0], "localEnd": [0.1, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_collar_coil_3_30 = makeAttachmentEndpoint(attachment_collar_coil_3_30);
  const node_collar_coil_3_30 = new THREE.Group();
  node_collar_coil_3_30.name = "Neck collar coil 3__pivot";
  node_collar_coil_3_30.scale.set(1, 1, 1);
  if (endpoint_collar_coil_3_30) {
    node_collar_coil_3_30.position.copy(endpoint_collar_coil_3_30.start);
    node_collar_coil_3_30.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_collar_coil_3_30.position.set(0.0, 0.05999999999999994, 0.0);
    node_collar_coil_3_30.rotation.set(0.0, 0.0, 0.0);
  }
  node_collar_coil_3_30.userData.sculptComponent = {"id": "collar-coil-3", "name": "Neck collar coil 3", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Stacked coil ring above the previous one.", "geometryDescriptor": {"topologyIntent": "Stacked coil ring above the previous one.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.1, 0.0, 0.0], [0.09749, 0.0, 0.02225], [0.0901, 0.0, 0.04339], [0.07818, 0.0, 0.06235], [0.06235, 0.0, 0.07818], [0.04339, 0.0, 0.0901], [0.02225, 0.0, 0.09749], [0.0, 0.0, 0.1], [-0.02225, 0.0, 0.09749], [-0.04339, 0.0, 0.0901], [-0.06235, 0.0, 0.07818], [-0.07818, 0.0, 0.06235], [-0.0901, 0.0, 0.04339], [-0.09749, 0.0, 0.02225], [-0.1, 0.0, 0.0], [-0.09749, 0.0, -0.02225], [-0.0901, 0.0, -0.04339], [-0.07818, 0.0, -0.06235], [-0.06235, 0.0, -0.07818], [-0.04339, 0.0, -0.0901], [-0.02225, 0.0, -0.09749], [-0.0, 0.0, -0.1], [0.02225, 0.0, -0.09749], [0.04339, 0.0, -0.0901], [0.06235, 0.0, -0.07818], [0.07818, 0.0, -0.06235], [0.0901, 0.0, -0.04339], [0.09749, 0.0, -0.02225]], "radius": 0.015, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.1, 0.0, 0.0], "localEnd": [0.1, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.05999999999999994, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_collar_coil_3_30.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["neck-collar"] ?? root).add(node_collar_coil_3_30);
  nodes["collar-coil-3"] = node_collar_coil_3_30;
  const mesh_collar_coil_3_30Geometry = endpoint_collar_coil_3_30
    ? new THREE.CylinderGeometry(endpoint_collar_coil_3_30.endRadius, endpoint_collar_coil_3_30.baseRadius, endpoint_collar_coil_3_30.length, 16, 6)
    : buildTubeGeometry({"points": [[0.1, 0.0, 0.0], [0.09749, 0.0, 0.02225], [0.0901, 0.0, 0.04339], [0.07818, 0.0, 0.06235], [0.06235, 0.0, 0.07818], [0.04339, 0.0, 0.0901], [0.02225, 0.0, 0.09749], [0.0, 0.0, 0.1], [-0.02225, 0.0, 0.09749], [-0.04339, 0.0, 0.0901], [-0.06235, 0.0, 0.07818], [-0.07818, 0.0, 0.06235], [-0.0901, 0.0, 0.04339], [-0.09749, 0.0, 0.02225], [-0.1, 0.0, 0.0], [-0.09749, 0.0, -0.02225], [-0.0901, 0.0, -0.04339], [-0.07818, 0.0, -0.06235], [-0.06235, 0.0, -0.07818], [-0.04339, 0.0, -0.0901], [-0.02225, 0.0, -0.09749], [-0.0, 0.0, -0.1], [0.02225, 0.0, -0.09749], [0.04339, 0.0, -0.0901], [0.06235, 0.0, -0.07818], [0.07818, 0.0, -0.06235], [0.0901, 0.0, -0.04339], [0.09749, 0.0, -0.02225]], "radius": 0.015, "radialSegments": 10, "closed": true});
  if (!endpoint_collar_coil_3_30) {
    mesh_collar_coil_3_30Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_collar_coil_3_30 = new THREE.Mesh(
    mesh_collar_coil_3_30Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_collar_coil_3_30.name = "Neck collar coil 3";
  if (endpoint_collar_coil_3_30) {
    mesh_collar_coil_3_30.position.copy(endpoint_collar_coil_3_30.midpoint);
    mesh_collar_coil_3_30.quaternion.copy(endpoint_collar_coil_3_30.quaternion);
  }
  mesh_collar_coil_3_30.castShadow = options.castShadow ?? true;
  mesh_collar_coil_3_30.receiveShadow = options.receiveShadow ?? true;
  mesh_collar_coil_3_30.userData.sculptComponent = {"id": "collar-coil-3", "name": "Neck collar coil 3", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.75, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Stacked coil ring above the previous one.", "geometryDescriptor": {"topologyIntent": "Stacked coil ring above the previous one.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.1, 0.0, 0.0], [0.09749, 0.0, 0.02225], [0.0901, 0.0, 0.04339], [0.07818, 0.0, 0.06235], [0.06235, 0.0, 0.07818], [0.04339, 0.0, 0.0901], [0.02225, 0.0, 0.09749], [0.0, 0.0, 0.1], [-0.02225, 0.0, 0.09749], [-0.04339, 0.0, 0.0901], [-0.06235, 0.0, 0.07818], [-0.07818, 0.0, 0.06235], [-0.0901, 0.0, 0.04339], [-0.09749, 0.0, 0.02225], [-0.1, 0.0, 0.0], [-0.09749, 0.0, -0.02225], [-0.0901, 0.0, -0.04339], [-0.07818, 0.0, -0.06235], [-0.06235, 0.0, -0.07818], [-0.04339, 0.0, -0.0901], [-0.02225, 0.0, -0.09749], [-0.0, 0.0, -0.1], [0.02225, 0.0, -0.09749], [0.04339, 0.0, -0.0901], [0.06235, 0.0, -0.07818], [0.07818, 0.0, -0.06235], [0.0901, 0.0, -0.04339], [0.09749, 0.0, -0.02225]], "radius": 0.015, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.1, 0.0, 0.0], "localEnd": [0.1, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.75}, "transform": {"position": [0, 0.05999999999999994, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.75}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_collar_coil_3_30.add(mesh_collar_coil_3_30);
  meshes["collar-coil-3"] = mesh_collar_coil_3_30;
  colliders["collar-coil-3"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["collar-coil-3"] ??= [];
  destructionGroups["collar-coil-3"].push(node_collar_coil_3_30);

  const attachment_collar_cap_31 = {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.075, 0.0, 0.0], "localEnd": [0.075, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_collar_cap_31 = makeAttachmentEndpoint(attachment_collar_cap_31);
  const node_collar_cap_31 = new THREE.Group();
  node_collar_cap_31.name = "Collar cap ring__pivot";
  node_collar_cap_31.scale.set(1, 1, 1);
  if (endpoint_collar_cap_31) {
    node_collar_cap_31.position.copy(endpoint_collar_cap_31.start);
    node_collar_cap_31.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_collar_cap_31.position.set(0.0, 0.07299999999999995, 0.0);
    node_collar_cap_31.rotation.set(0.0, 0.0, 0.0);
  }
  node_collar_cap_31.userData.sculptComponent = {"id": "collar-cap", "name": "Collar cap ring", "level": "meso", "role": "connector", "importance": 0.75, "confidence": 0.7, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Narrower ring closing the neck top under the handle.", "geometryDescriptor": {"topologyIntent": "Narrower ring closing the neck top under the handle.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.075, 0.0, 0.0], [0.07244, 0.0, 0.01941], [0.06495, 0.0, 0.0375], [0.05303, 0.0, 0.05303], [0.0375, 0.0, 0.06495], [0.01941, 0.0, 0.07244], [0.0, 0.0, 0.075], [-0.01941, 0.0, 0.07244], [-0.0375, 0.0, 0.06495], [-0.05303, 0.0, 0.05303], [-0.06495, 0.0, 0.0375], [-0.07244, 0.0, 0.01941], [-0.075, 0.0, 0.0], [-0.07244, 0.0, -0.01941], [-0.06495, 0.0, -0.0375], [-0.05303, 0.0, -0.05303], [-0.0375, 0.0, -0.06495], [-0.01941, 0.0, -0.07244], [-0.0, 0.0, -0.075], [0.01941, 0.0, -0.07244], [0.0375, 0.0, -0.06495], [0.05303, 0.0, -0.05303], [0.06495, 0.0, -0.0375], [0.07244, 0.0, -0.01941]], "radius": 0.012, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.075, 0.0, 0.0], "localEnd": [0.075, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.7}, "transform": {"position": [0, 0.07299999999999995, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.7}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-cap", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cap-ring", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_collar_cap_31.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.7}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-cap", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["neck-collar"] ?? root).add(node_collar_cap_31);
  nodes["collar-cap"] = node_collar_cap_31;
  const mesh_collar_cap_31Geometry = endpoint_collar_cap_31
    ? new THREE.CylinderGeometry(endpoint_collar_cap_31.endRadius, endpoint_collar_cap_31.baseRadius, endpoint_collar_cap_31.length, 16, 6)
    : buildTubeGeometry({"points": [[0.075, 0.0, 0.0], [0.07244, 0.0, 0.01941], [0.06495, 0.0, 0.0375], [0.05303, 0.0, 0.05303], [0.0375, 0.0, 0.06495], [0.01941, 0.0, 0.07244], [0.0, 0.0, 0.075], [-0.01941, 0.0, 0.07244], [-0.0375, 0.0, 0.06495], [-0.05303, 0.0, 0.05303], [-0.06495, 0.0, 0.0375], [-0.07244, 0.0, 0.01941], [-0.075, 0.0, 0.0], [-0.07244, 0.0, -0.01941], [-0.06495, 0.0, -0.0375], [-0.05303, 0.0, -0.05303], [-0.0375, 0.0, -0.06495], [-0.01941, 0.0, -0.07244], [-0.0, 0.0, -0.075], [0.01941, 0.0, -0.07244], [0.0375, 0.0, -0.06495], [0.05303, 0.0, -0.05303], [0.06495, 0.0, -0.0375], [0.07244, 0.0, -0.01941]], "radius": 0.012, "radialSegments": 10, "closed": true});
  if (!endpoint_collar_cap_31) {
    mesh_collar_cap_31Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_collar_cap_31 = new THREE.Mesh(
    mesh_collar_cap_31Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_collar_cap_31.name = "Collar cap ring";
  if (endpoint_collar_cap_31) {
    mesh_collar_cap_31.position.copy(endpoint_collar_cap_31.midpoint);
    mesh_collar_cap_31.quaternion.copy(endpoint_collar_cap_31.quaternion);
  }
  mesh_collar_cap_31.castShadow = options.castShadow ?? true;
  mesh_collar_cap_31.receiveShadow = options.receiveShadow ?? true;
  mesh_collar_cap_31.userData.sculptComponent = {"id": "collar-cap", "name": "Collar cap ring", "level": "meso", "role": "connector", "importance": 0.75, "confidence": 0.7, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Narrower ring closing the neck top under the handle.", "geometryDescriptor": {"topologyIntent": "Narrower ring closing the neck top under the handle.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.075, 0.0, 0.0], [0.07244, 0.0, 0.01941], [0.06495, 0.0, 0.0375], [0.05303, 0.0, 0.05303], [0.0375, 0.0, 0.06495], [0.01941, 0.0, 0.07244], [0.0, 0.0, 0.075], [-0.01941, 0.0, 0.07244], [-0.0375, 0.0, 0.06495], [-0.05303, 0.0, 0.05303], [-0.06495, 0.0, 0.0375], [-0.07244, 0.0, 0.01941], [-0.075, 0.0, 0.0], [-0.07244, 0.0, -0.01941], [-0.06495, 0.0, -0.0375], [-0.05303, 0.0, -0.05303], [-0.0375, 0.0, -0.06495], [-0.01941, 0.0, -0.07244], [-0.0, 0.0, -0.075], [0.01941, 0.0, -0.07244], [0.0375, 0.0, -0.06495], [0.05303, 0.0, -0.05303], [0.06495, 0.0, -0.0375], [0.07244, 0.0, -0.01941]], "radius": 0.012, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.075, 0.0, 0.0], "localEnd": [0.075, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.004, "embedDepth": 0.0, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.7}, "transform": {"position": [0, 0.07299999999999995, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.7}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-cap", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cap-ring", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_collar_cap_31.add(mesh_collar_cap_31);
  meshes["collar-cap"] = mesh_collar_cap_31;
  colliders["collar-cap"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["collar-cap"] ??= [];
  destructionGroups["collar-cap"].push(node_collar_cap_31);

  const attachment_loop_handle_32 = {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.07, 0.0, 0.0], "localEnd": [0.07, 0.0, 0.0], "contactType": "embed", "overlap": 0.004, "embedDepth": 0.004, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."};
  const endpoint_loop_handle_32 = makeAttachmentEndpoint(attachment_loop_handle_32);
  const node_loop_handle_32 = new THREE.Group();
  node_loop_handle_32.name = "Top loop handle__pivot";
  node_loop_handle_32.scale.set(1, 1, 1);
  if (endpoint_loop_handle_32) {
    node_loop_handle_32.position.copy(endpoint_loop_handle_32.start);
    node_loop_handle_32.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_loop_handle_32.position.set(0.0, 0.127, 0.0);
    node_loop_handle_32.rotation.set(0.0, 0.0, 0.0);
  }
  node_loop_handle_32.userData.sculptComponent = {"id": "loop-handle", "name": "Top loop handle", "level": "macro", "role": "handle", "importance": 0.95, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Vertical closed loop (rattan) rising from the collar; hand-grip socket.", "geometryDescriptor": {"topologyIntent": "Vertical closed loop (rattan) rising from the collar; hand-grip socket.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.07, 0.0, 0.0], [0.06865, 0.01366, 0.0], [0.06467, 0.02679, 0.0], [0.0582, 0.03889, 0.0], [0.0495, 0.0495, 0.0], [0.03889, 0.0582, 0.0], [0.02679, 0.06467, 0.0], [0.01366, 0.06865, 0.0], [0.0, 0.07, 0.0], [-0.01366, 0.06865, 0.0], [-0.02679, 0.06467, 0.0], [-0.03889, 0.0582, 0.0], [-0.0495, 0.0495, 0.0], [-0.0582, 0.03889, 0.0], [-0.06467, 0.02679, 0.0], [-0.06865, 0.01366, 0.0], [-0.07, 0.0, 0.0], [-0.06865, -0.01366, 0.0], [-0.06467, -0.02679, 0.0], [-0.0582, -0.03889, 0.0], [-0.0495, -0.0495, 0.0], [-0.03889, -0.0582, 0.0], [-0.02679, -0.06467, 0.0], [-0.01366, -0.06865, 0.0], [-0.0, -0.07, 0.0], [0.01366, -0.06865, 0.0], [0.02679, -0.06467, 0.0], [0.03889, -0.0582, 0.0], [0.0495, -0.0495, 0.0], [0.0582, -0.03889, 0.0], [0.06467, -0.02679, 0.0], [0.06865, -0.01366, 0.0]], "radius": 0.017, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.07, 0.0, 0.0], "localEnd": [0.07, 0.0, 0.0], "contactType": "embed", "overlap": 0.004, "embedDepth": 0.004, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.127, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "grip", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "hand-grip", "localPosition": [0, 0.07, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "loop-handle", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "grip-loop", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_loop_handle_32.userData.actionProfile = {"animationRole": "grip", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "hand-grip", "localPosition": [0, 0.07, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "loop-handle", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["neck-collar"] ?? root).add(node_loop_handle_32);
  nodes["loop-handle"] = node_loop_handle_32;
  const mesh_loop_handle_32Geometry = endpoint_loop_handle_32
    ? new THREE.CylinderGeometry(endpoint_loop_handle_32.endRadius, endpoint_loop_handle_32.baseRadius, endpoint_loop_handle_32.length, 16, 6)
    : buildTubeGeometry({"points": [[0.07, 0.0, 0.0], [0.06865, 0.01366, 0.0], [0.06467, 0.02679, 0.0], [0.0582, 0.03889, 0.0], [0.0495, 0.0495, 0.0], [0.03889, 0.0582, 0.0], [0.02679, 0.06467, 0.0], [0.01366, 0.06865, 0.0], [0.0, 0.07, 0.0], [-0.01366, 0.06865, 0.0], [-0.02679, 0.06467, 0.0], [-0.03889, 0.0582, 0.0], [-0.0495, 0.0495, 0.0], [-0.0582, 0.03889, 0.0], [-0.06467, 0.02679, 0.0], [-0.06865, 0.01366, 0.0], [-0.07, 0.0, 0.0], [-0.06865, -0.01366, 0.0], [-0.06467, -0.02679, 0.0], [-0.0582, -0.03889, 0.0], [-0.0495, -0.0495, 0.0], [-0.03889, -0.0582, 0.0], [-0.02679, -0.06467, 0.0], [-0.01366, -0.06865, 0.0], [-0.0, -0.07, 0.0], [0.01366, -0.06865, 0.0], [0.02679, -0.06467, 0.0], [0.03889, -0.0582, 0.0], [0.0495, -0.0495, 0.0], [0.0582, -0.03889, 0.0], [0.06467, -0.02679, 0.0], [0.06865, -0.01366, 0.0]], "radius": 0.017, "radialSegments": 10, "closed": true});
  if (!endpoint_loop_handle_32) {
    mesh_loop_handle_32Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_loop_handle_32 = new THREE.Mesh(
    mesh_loop_handle_32Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_loop_handle_32.name = "Top loop handle";
  if (endpoint_loop_handle_32) {
    mesh_loop_handle_32.position.copy(endpoint_loop_handle_32.midpoint);
    mesh_loop_handle_32.quaternion.copy(endpoint_loop_handle_32.quaternion);
  }
  mesh_loop_handle_32.castShadow = options.castShadow ?? true;
  mesh_loop_handle_32.receiveShadow = options.receiveShadow ?? true;
  mesh_loop_handle_32.userData.sculptComponent = {"id": "loop-handle", "name": "Top loop handle", "level": "macro", "role": "handle", "importance": 0.95, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Vertical closed loop (rattan) rising from the collar; hand-grip socket.", "geometryDescriptor": {"topologyIntent": "Vertical closed loop (rattan) rising from the collar; hand-grip socket.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.07, 0.0, 0.0], [0.06865, 0.01366, 0.0], [0.06467, 0.02679, 0.0], [0.0582, 0.03889, 0.0], [0.0495, 0.0495, 0.0], [0.03889, 0.0582, 0.0], [0.02679, 0.06467, 0.0], [0.01366, 0.06865, 0.0], [0.0, 0.07, 0.0], [-0.01366, 0.06865, 0.0], [-0.02679, 0.06467, 0.0], [-0.03889, 0.0582, 0.0], [-0.0495, 0.0495, 0.0], [-0.0582, 0.03889, 0.0], [-0.06467, 0.02679, 0.0], [-0.06865, 0.01366, 0.0], [-0.07, 0.0, 0.0], [-0.06865, -0.01366, 0.0], [-0.06467, -0.02679, 0.0], [-0.0582, -0.03889, 0.0], [-0.0495, -0.0495, 0.0], [-0.03889, -0.0582, 0.0], [-0.02679, -0.06467, 0.0], [-0.01366, -0.06865, 0.0], [-0.0, -0.07, 0.0], [0.01366, -0.06865, 0.0], [0.02679, -0.06467, 0.0], [0.03889, -0.0582, 0.0], [0.0495, -0.0495, 0.0], [0.0582, -0.03889, 0.0], [0.06467, -0.02679, 0.0], [0.06865, -0.01366, 0.0]], "radius": 0.017, "radialSegments": 10, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.07, 0.0, 0.0], "localEnd": [0.07, 0.0, 0.0], "contactType": "embed", "overlap": 0.004, "embedDepth": 0.004, "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder."}, "dimensions": {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.127, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "grip", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "hand-grip", "localPosition": [0, 0.07, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "loop-handle", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "grip-loop", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 138, 60, 1.0)", "secondaryAlbedo": "rgba(168, 106, 38, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png", "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}};
  node_loop_handle_32.add(mesh_loop_handle_32);
  meshes["loop-handle"] = mesh_loop_handle_32;
  colliders["loop-handle"] = {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": false, "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."};
  destructionGroups["loop-handle"] ??= [];
  destructionGroups["loop-handle"].push(node_loop_handle_32);
  const socket_loop_handle_hand_grip_0 = new THREE.Object3D();
  socket_loop_handle_hand_grip_0.name = "hand-grip";
  socket_loop_handle_hand_grip_0.position.set(0.0, 0.07, 0.0);
  socket_loop_handle_hand_grip_0.rotation.set(0, 0, 0);
  socket_loop_handle_hand_grip_0.userData.socket = {"id": "hand-grip", "localPosition": [0, 0.07, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"};
  node_loop_handle_32.add(socket_loop_handle_hand_grip_0);
  sockets["loop-handle:hand-grip"] = socket_loop_handle_hand_grip_0;

  root.userData.sculptRuntime = { nodes, meshes, sockets, colliders, destructionGroups } satisfies ProceduralModelRuntime;
  root.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  root.userData.actionReadiness = {
    note: 'Use root.userData.sculptRuntime.nodes for transforms, sockets for attachments, colliders for physics proxies, and destructionGroups for breakable sets.',
  };
  return root;
}

export function createNomTreLookDevLights(
  mode: 'neutral' | 'grazing' | 'reference' = 'neutral',
): THREE.Group {
  const lights = new THREE.Group();
  lights.name = "Nom Tre look-dev lights";
  const hemi = new THREE.HemisphereLight(
    mode === 'reference' ? 0xfff0d6 : 0xf2f4ff,
    0x363b42,
    mode === 'grazing' ? 0.28 : mode === 'reference' ? 0.72 : 0.85,
  );
  lights.add(hemi);
  const key = new THREE.DirectionalLight(
    mode === 'reference' ? 0xffcf8a : 0xfff4e8,
    mode === 'grazing' ? 4.2 : mode === 'reference' ? 2.6 : 2.15,
  );
  if (mode === 'grazing') key.position.set(7.5, 1.1, 4.0);
  else if (mode === 'reference') key.position.set(-4.5, 7.5, 5.0);
  else key.position.set(-4.0, 6.0, 5.5);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 7;
  key.shadow.blurSamples = 24;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 30;
  key.shadow.camera.left = -2.6;
  key.shadow.camera.right = 2.6;
  key.shadow.camera.top = 2.6;
  key.shadow.camera.bottom = -2.6;
  key.shadow.camera.updateProjectionMatrix();
  lights.add(key);
  const fill = new THREE.DirectionalLight(0xa8c4ff, mode === 'grazing' ? 0.12 : 0.42);
  fill.position.set(4.0, 3.0, 3.5);
  lights.add(fill);
  const rim = new THREE.DirectionalLight(0xfff1c4, mode === 'grazing' ? 0.28 : 0.85);
  rim.position.set(0.5, 4.5, -6.0);
  lights.add(rim);
  lights.userData.reviewMode = mode;
  lights.userData.lightingFromPhoto = [{"id": "key", "type": "directional", "direction": [-0.5, 0.8, 0.6], "intensity": 2.4, "color": "#FFF4E2", "notes": "soft key from upper front-left (highlight streaks on rods face left)"}, {"id": "fill", "type": "hemisphere", "sky": "#FFF8EE", "ground": "#E8D9C0", "intensity": 0.9, "notes": "warm cream studio fill matching the background"}, {"id": "rim", "type": "directional", "direction": [0.6, 0.5, -0.7], "intensity": 0.8, "notes": "back rim separating rods from background"}, {"id": "tone", "toneMapping": "ACES filmic", "exposure": 1.0, "notes": "exposure and tone mapping for the soft render look"}, {"id": "ground", "notes": "soft contact shadow / ground shadow under the base rim, ambient occlusion at crossings"}];
  lights.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  return lights;
}

// PBR materials (clearcoat/iridescence/transmission/anisotropy) need an environment
// map to visually behave as intended — call this once per renderer and assign the
// result to scene.environment before rendering. No external HDR asset required.
export function createNomTreEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return texture;
}

// Plan 1.3 §3.2 — auto-framing by bounding box. The Divine Eye can only compare a
// render to the reference if the object is FRAMED consistently (an object framed
// differently scores as wrong even when its shape is right). This positions the camera
// deterministically from the object's bounding box so it fills the frame at a stable
// margin, and sets near/far to the object scale. Call after adding the model to the
// scene, and again on resize (after updating camera.aspect).
export function frameNomTreCamera(
  camera: THREE.PerspectiveCamera,
  object: THREE.Object3D,
  options: { margin?: number; azimuthDeg?: number; elevationDeg?: number } = {},
): void {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const margin = options.margin ?? 1.15;
  const maxDim = Math.max(size.x, size.y, size.z) * margin;
  const fov = (camera.fov * Math.PI) / 180;
  // distance so the largest object dimension fits vertically in the frame
  const distance = (maxDim / 2) / Math.tan(fov / 2);
  const az = ((options.azimuthDeg ?? 0) * Math.PI) / 180;
  const el = ((options.elevationDeg ?? 0) * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  );
  camera.position.copy(center).addScaledVector(dir, distance);
  camera.near = Math.max(0.01, distance - maxDim);
  camera.far = distance + maxDim * 2;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

// Plan 1.3 §3.2c — PRESENTATION composer (DOF + bloom). CRITICAL (R-POSTFX): this is
// for the showcase/hero render ONLY. The Divine Eye's EVALUATION render MUST use a
// plain renderer with NO composer — bloom blows highlights and DOF blurs edges, which
// would corrupt the deterministic IoU/DCD/edge/blowout signals. Enable dof/bloom ONLY
// when the reference photo actually exhibits them (detect_reference_effects.py authorizes).
export function createNomTrePresentationComposer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: { dof?: boolean; bloom?: boolean; bloomStrength?: number; dofFocus?: number; dofAperture?: number } = {},
): EffectComposer {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  if (options.dof) {
    composer.addPass(new BokehPass(scene, camera, {
      focus: options.dofFocus ?? 10.0,
      aperture: options.dofAperture ?? 0.0002,
      maxblur: 0.01,
    }));
  }
  if (options.bloom) {
    const size = new THREE.Vector2();
    renderer.getSize(size);
    composer.addPass(new UnrealBloomPass(size, options.bloomStrength ?? 0.4, 0.4, 0.85));
  }
  return composer;
}

export function configureNomTreRenderer(renderer: THREE.WebGLRenderer): void {
  // Load-bearing for view-dependent finishes (anodized / Doppler): without ACES + sRGB
  // the environment reflection reads flat/washed instead of a believable metal response.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

export function createNomTreInspectControls(
  camera: THREE.Camera,
  domElement: HTMLElement,
): OrbitControls {
  // View-dependent finishes only read correctly once the user orbits — their color
  // comes from the environment reflection, not albedo, so free rotation matters here.
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.minDistance = 1.0;
  controls.maxDistance = 8.0;
  controls.autoRotate = false;
  return controls;
}
