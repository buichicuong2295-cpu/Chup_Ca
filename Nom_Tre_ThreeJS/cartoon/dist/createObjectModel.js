import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

                                      
                      
                       
                          
                       
                             
                                                      
  

                                      
                                        
                                     
                                          
                                     
                                                      
  

                                              

function buildTubeGeometry(
  path                                                                                                    ,
)                     {
  const vectors = path.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(vectors, path.closed ?? false);
  const tubularSegments = Math.max(8, path.points.length * 6);
  return new THREE.TubeGeometry(curve, tubularSegments, path.radius ?? 0.05, path.radialSegments ?? 8, path.closed ?? false);
}

function hashString(value        )         {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function readLayerNumber(value         , keys          , fallback        )         {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const record = value                           ;
    for (const key of keys) {
      if (typeof record[key] === 'number') return record[key]          ;
    }
  }
  return fallback;
}

function hexToRgb(hex        )                           {
  const normalized = /^#[0-9a-f]{3}$/i.test(hex)
    ? '#' + hex.slice(1).split('').map((part) => part + part).join('')
    : hex;
  const value = /^#[0-9a-f]{6}$/i.test(normalized) ? Number.parseInt(normalized.slice(1), 16) : 0x8a7a5f;
  return [clampAlbedoChannel((value >> 16) & 255), clampAlbedoChannel((value >> 8) & 255), clampAlbedoChannel(value & 255)];
}

function materialPalette(spec                    )           {
  const palette = spec.colorVariation?.palette;
  if (Array.isArray(palette) && palette.length > 0) return palette.filter((value) => typeof value === 'string');
  const secondary = spec.albedo?.secondary;
  const colors = [spec.baseColor ?? spec.color ?? spec.albedo?.dominant, ...(Array.isArray(secondary) ? secondary : [])];
  return colors.filter((value)                  => typeof value === 'string' && value.startsWith('#'));
}

function clamp01(value        )         {
  return Math.max(0, Math.min(1, value));
}

function clampAlbedoChannel(value        )         {
  return Math.max(30, Math.min(240, Math.round(value)));
}

function clampPbrF0(value        )         {
  return Math.max(0.02, Math.min(1, value));
}

function clampPbrIor(value        )         {
  return Math.max(1, Math.min(2.5, value));
}

function clampPbrMetalness(value        )         {
  return value >= 0.5 ? 1 : 0;
}

function clampedAlbedoColor(spec                    )              {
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

function smoothCurve(value        )         {
  return value * value * (3 - 2 * value);
}

function periodicHash(x        , y        , seed        , periodX        , periodY        )         {
  const wrappedX = ((x % periodX) + periodX) % periodX;
  const wrappedY = ((y % periodY) + periodY) % periodY;
  let value = Math.imul(wrappedX + seed * 17, 374761393) ^ Math.imul(wrappedY + seed * 31, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u        , v        , seed        , periodX        , periodY        )         {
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

                    
                    
                    
                   
                   
                 
  

function surfaceBands(spec                    )                {
  const source = Array.isArray(spec.surfaceFrequencyBands) ? spec.surfaceFrequencyBands : [];
  const parsed = source.flatMap((item         ) => {
    if (!item || typeof item !== 'object') return [];
    const band = item                           ;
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

function sampleSurface(u        , v        , bands               , seed        )         {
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

function mixPalette(colors                            , value        )                           {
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

                                                           
                          
                            
                         
                             
  

function parseRgba(value        )                           {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value);
  if (!match) return [138, 122, 95];
  return [clampAlbedoChannel(Number(match[1])), clampAlbedoChannel(Number(match[2])), clampAlbedoChannel(Number(match[3]))];
}

// Analytical per-pixel gradient sample. The extraction schema's colorGradient carries
// exact rgba(...) stop colors (see extract_part_color_recipe.py), so this samples the
// same trend directly in JS math rather than round-tripping through a Canvas 2D
// createLinearGradient/createRadialGradient object — same visual result, and it composes
// directly with the existing noise/height-correlated colorVariation blend below.
function sampleColorGradient(gradient                   , u        , v        )                           {
  const stops = gradient.stops.length >= 2 ? gradient.stops : [{ offset: 0, color: 'rgba(138,122,95,1)' }, { offset: 1, color: 'rgba(138,122,95,1)' }];
  let t        ;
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

function writePixel(data                   , offset        , red        , green        , blue        )       {
  data[offset] = Math.max(0, Math.min(255, Math.round(red)));
  data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
  data[offset + 2] = Math.max(0, Math.min(255, Math.round(blue)));
  data[offset + 3] = 255;
}

function makeCanvas(size        )                    {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function createMapTexture(
  canvas                   ,
  colorSpace                  ,
  spec                    ,
  options                        ,
)                      {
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

                             
                        
                           
                        
                        
                    
                                                      
  

function referenceMapUrl(spec                    , channel        )                {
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
  const map = (maps                           )[channel];
  if (!map || typeof map !== 'object') return null;
  const record = map                           ;
  const url = typeof record.url === 'string' && record.url.trim() ? record.url : record.path;
  return typeof url === 'string' && url.trim() ? url : null;
}

function createLoadedMapTexture(
  url        ,
  colorSpace                  ,
  spec                    ,
  options                        ,
)                {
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

function makeReferenceTextureSet(spec                    , options                        )                              {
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
  id        ,
  spec                    ,
  options                        ,
)                              {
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
  const colorGradient                                = spec.colorGradient;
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
      let color                          ;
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

function createSculptMaterial(id        , spec                    , options                        , denseComponent = false)                             {
  // A material that declares -- with evidence -- that its subject carries no texture
  // detail gets NO texture set. Synthesising one anyway is not a harmless default: the
  // branch below then forces color to white and roughness to 1 and reads both from the
  // generated maps, so the authored albedo and the reference-derived roughness are both
  // discarded, and the model gains mottling the reference does not have. Measured on the
  // tuxedo cat, whose black fur rendered as speckled grey-and-white from a palette that
  // only ever described two flat regions.
  const textureless = (spec.textureless                                      )?.declared === true;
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

                           
                       
                          
                               
                 
                     
                    
  

function readVector3(value         , fallback                          )                {
  if (Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')) {
    return new THREE.Vector3(value[0], value[1], value[2]);
  }
  return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
}

function readNumber(value         , fallback        )         {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function makeAttachmentEndpoint(attachment         )                            {
  if (!attachment || typeof attachment !== 'object') return null;
  const record = attachment                           ;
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

// Generated from ObjectSculptSpec target: Nom Tre Cartoon
// Sculpt build pass: form-refinement
// This factory is intentionally pass-gated. Finish browser screenshot review before unlocking deeper passes.
export function createNomTreCartoonModel(options                         = {})              {
  const root = new THREE.Group();
  root.name = "Nom Tre Cartoon";
  root.userData.reconstructionEvidence = {"itemFamily": null, "subtype": null, "componentAdapter": null, "route": null, "exactnessTier": null, "referenceCamera": {"solved": false, "fovDegrees": 40.0, "aspect": 1.0, "orientation": {"yaw": 0.0, "pitch": 0.0, "roll": 0.0}, "positionHint": [0.0, 0.0, 3.0], "note": "For likeness work, solve the reference camera (forge/stage1_intake/solve_camera_pose.py) so the review render aligns with the photo and the reference can be projected. Confirm by overlay review."}, "approximationNotes": []};
  root.userData.materialPipeline = {};
  root.userData.materialReferenceRegistry = null;

  const materialMap                                 = {};
  materialMap["bamboo-rod"] = createSculptMaterial(
    "bamboo-rod",
    {"id": "bamboo-rod", "name": "Bamboo Rod (cartoon clay)", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#F2A43C", "color": "#F2A43C", "albedo": {"dominant": "#F2A43C", "secondary": ["#FFC468", "#C9761F"], "samplingNotes": "Cartoon palette derived from the reference palette (#D38735/#F4A84E), pushed brighter."}, "colorVariation": {"palette": ["#F2A43C", "#FFC468", "#C9761F"], "pattern": "flat two-tone", "amplitude": 0.04, "heightCorrelation": 0.0}, "roughness": {"base": 0.5, "variation": 0.04, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"base": 0.9, "map": "independent-procedural-field", "localResponse": "contact darkening at crossings and under coils"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "bamboo-rod-crossing-ao", "region": "rib x hoop crossings", "roughness": 0.65, "aoDarken": 0.15}, {"id": "bamboo-rod-fibre-streak", "region": "along rod length", "colorJitter": 0.03, "pattern": "soft longitudinal streak"}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "paletteEvidence": {"source": "material-evidence/crop-rim.png", "palette": ["#EA9B44", "#F7B764", "#C87C2F", "#A15A17", "#F0D3AD"], "confidence": 0.86}, "textureless": {"declared": true, "evidence": ["analysis/stylization-contract.md: user-approved flat two-tone clay finish for the cartoon version", "material-evidence/rim.json: crop palette is a narrow orange band (reference rods read as smooth satin, no visible grain at 328x390)"], "reason": "photo crop carries background between rods and renders as speckle"}},
    options
  );
  materialMap["rattan-lashing"] = createSculptMaterial(
    "rattan-lashing",
    {"id": "rattan-lashing", "name": "Rattan Lashing (cartoon clay)", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#CC7A30", "color": "#CC7A30", "albedo": {"dominant": "#CC7A30", "secondary": ["#DE8F44", "#A65E22"], "samplingNotes": "Cartoon palette derived from the reference palette (#D38735/#F4A84E), pushed brighter."}, "colorVariation": {"palette": ["#CC7A30", "#DE8F44", "#A65E22"], "pattern": "flat two-tone", "amplitude": 0.04, "heightCorrelation": 0.0}, "roughness": {"base": 0.65, "variation": 0.04, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"base": 0.9, "map": "independent-procedural-field", "localResponse": "contact darkening at crossings and under coils"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "rattan-lashing-crossing-ao", "region": "rib x hoop crossings", "roughness": 0.75, "aoDarken": 0.15}, {"id": "rattan-lashing-fibre-streak", "region": "along rod length", "colorJitter": 0.03, "pattern": "soft longitudinal streak"}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "paletteEvidence": {"source": "material-evidence/crop-rim.png", "palette": ["#EA9B44", "#F7B764", "#C87C2F", "#A15A17", "#F0D3AD"], "confidence": 0.86}, "textureless": {"declared": true, "evidence": ["analysis/stylization-contract.md: user-approved flat two-tone clay finish for the cartoon version", "material-evidence/rim.json: crop palette is a narrow orange band (reference rods read as smooth satin, no visible grain at 328x390)"], "reason": "photo crop carries background between rods and renders as speckle"}},
    options
  );
  materialMap["rattan-coil"] = createSculptMaterial(
    "rattan-coil",
    {"id": "rattan-coil", "name": "Rattan Coil (cartoon clay)", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#E89434", "color": "#E89434", "albedo": {"dominant": "#E89434", "secondary": ["#F8B456", "#B86A1E"], "samplingNotes": "Cartoon palette derived from the reference palette (#D38735/#F4A84E), pushed brighter."}, "colorVariation": {"palette": ["#E89434", "#F8B456", "#B86A1E"], "pattern": "flat two-tone", "amplitude": 0.04, "heightCorrelation": 0.0}, "roughness": {"base": 0.55, "variation": 0.04, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings"}, "metalness": {"base": 0.0, "variation": 0.0}, "ambientOcclusion": {"base": 0.9, "map": "independent-procedural-field", "localResponse": "contact darkening at crossings and under coils"}, "wear": {"edgeWear": 0.0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "rattan-coil-crossing-ao", "region": "rib x hoop crossings", "roughness": 0.7, "aoDarken": 0.15}, {"id": "rattan-coil-fibre-streak", "region": "along rod length", "colorJitter": 0.03, "pattern": "soft longitudinal streak"}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "paletteEvidence": {"source": "material-evidence/crop-collar.png", "palette": ["#DD913E", "#F3B25F", "#C37323", "#A6560C", "#FBD28D"], "confidence": 0.86}, "textureless": {"declared": true, "evidence": ["analysis/stylization-contract.md: user-approved flat two-tone clay finish for the cartoon version", "material-evidence/collar.json: crop palette is a narrow orange band (reference rods read as smooth satin, no visible grain at 328x390)"], "reason": "photo crop carries background between rods and renders as speckle"}},
    options
  );

  const nodes                                 = { root };
  const meshes                             = {};
  const sockets                                 = {};
  const colliders                          = {};
  const destructionGroups                                   = {};

  const attachment_base_rim_0 = null;
  const endpoint_base_rim_0 = makeAttachmentEndpoint(attachment_base_rim_0);
  const node_base_rim_0 = new THREE.Group();
  node_base_rim_0.name = "Base rim hoop__pivot";
  node_base_rim_0.scale.set(1, 1, 1);
  if (endpoint_base_rim_0) {
    node_base_rim_0.position.copy(endpoint_base_rim_0.start);
    node_base_rim_0.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_base_rim_0.position.set(0.0, 0.028, 0.0);
    node_base_rim_0.rotation.set(0.0, 0.0, 0.0);
  }
  node_base_rim_0.userData.sculptComponent = {"id": "base-rim", "name": "Base rim hoop", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.33, 0.0, 0.0], [0.32594, 0.0, 0.05162], [0.31385, 0.0, 0.10198], [0.29403, 0.0, 0.14982], [0.26698, 0.0, 0.19397], [0.23335, 0.0, 0.23335], [0.19397, 0.0, 0.26698], [0.14982, 0.0, 0.29403], [0.10198, 0.0, 0.31385], [0.05162, 0.0, 0.32594], [0.0, 0.0, 0.33], [-0.05162, 0.0, 0.32594], [-0.10198, 0.0, 0.31385], [-0.14982, 0.0, 0.29403], [-0.19397, 0.0, 0.26698], [-0.23335, 0.0, 0.23335], [-0.26698, 0.0, 0.19397], [-0.29403, 0.0, 0.14982], [-0.31385, 0.0, 0.10198], [-0.32594, 0.0, 0.05162], [-0.33, 0.0, 0.0], [-0.32594, 0.0, -0.05162], [-0.31385, 0.0, -0.10198], [-0.29403, 0.0, -0.14982], [-0.26698, 0.0, -0.19397], [-0.23335, 0.0, -0.23335], [-0.19397, 0.0, -0.26698], [-0.14982, 0.0, -0.29403], [-0.10198, 0.0, -0.31385], [-0.05162, 0.0, -0.32594], [-0.0, 0.0, -0.33], [0.05162, 0.0, -0.32594], [0.10198, 0.0, -0.31385], [0.14982, 0.0, -0.29403], [0.19397, 0.0, -0.26698], [0.23335, 0.0, -0.23335], [0.26698, 0.0, -0.19397], [0.29403, 0.0, -0.14982], [0.31385, 0.0, -0.10198], [0.32594, 0.0, -0.05162]], "radius": 0.028, "radialSegments": 12, "closed": true}}, "parent": null, "attachment": null, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.028, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "ground-contact", "localPosition": [0, -0.028, 0], "axis": [0, -1, 0], "notes": "rim touches the ground when slammed down"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "base-rim", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rim-hoop", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "rim-wraps", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "open-base", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_base_rim_0.userData.actionProfile = {"animationRole": "root", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "ground-contact", "localPosition": [0, -0.028, 0], "axis": [0, -1, 0], "notes": "rim touches the ground when slammed down"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "base-rim", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["root"] ?? root).add(node_base_rim_0);
  nodes["base-rim"] = node_base_rim_0;
  const mesh_base_rim_0Geometry = endpoint_base_rim_0
    ? new THREE.CylinderGeometry(endpoint_base_rim_0.endRadius, endpoint_base_rim_0.baseRadius, endpoint_base_rim_0.length, 16, 6)
    : buildTubeGeometry({"points": [[0.33, 0.0, 0.0], [0.32594, 0.0, 0.05162], [0.31385, 0.0, 0.10198], [0.29403, 0.0, 0.14982], [0.26698, 0.0, 0.19397], [0.23335, 0.0, 0.23335], [0.19397, 0.0, 0.26698], [0.14982, 0.0, 0.29403], [0.10198, 0.0, 0.31385], [0.05162, 0.0, 0.32594], [0.0, 0.0, 0.33], [-0.05162, 0.0, 0.32594], [-0.10198, 0.0, 0.31385], [-0.14982, 0.0, 0.29403], [-0.19397, 0.0, 0.26698], [-0.23335, 0.0, 0.23335], [-0.26698, 0.0, 0.19397], [-0.29403, 0.0, 0.14982], [-0.31385, 0.0, 0.10198], [-0.32594, 0.0, 0.05162], [-0.33, 0.0, 0.0], [-0.32594, 0.0, -0.05162], [-0.31385, 0.0, -0.10198], [-0.29403, 0.0, -0.14982], [-0.26698, 0.0, -0.19397], [-0.23335, 0.0, -0.23335], [-0.19397, 0.0, -0.26698], [-0.14982, 0.0, -0.29403], [-0.10198, 0.0, -0.31385], [-0.05162, 0.0, -0.32594], [-0.0, 0.0, -0.33], [0.05162, 0.0, -0.32594], [0.10198, 0.0, -0.31385], [0.14982, 0.0, -0.29403], [0.19397, 0.0, -0.26698], [0.23335, 0.0, -0.23335], [0.26698, 0.0, -0.19397], [0.29403, 0.0, -0.14982], [0.31385, 0.0, -0.10198], [0.32594, 0.0, -0.05162]], "radius": 0.028, "radialSegments": 12, "closed": true});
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
  mesh_base_rim_0.userData.sculptComponent = {"id": "base-rim", "name": "Base rim hoop", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.33, 0.0, 0.0], [0.32594, 0.0, 0.05162], [0.31385, 0.0, 0.10198], [0.29403, 0.0, 0.14982], [0.26698, 0.0, 0.19397], [0.23335, 0.0, 0.23335], [0.19397, 0.0, 0.26698], [0.14982, 0.0, 0.29403], [0.10198, 0.0, 0.31385], [0.05162, 0.0, 0.32594], [0.0, 0.0, 0.33], [-0.05162, 0.0, 0.32594], [-0.10198, 0.0, 0.31385], [-0.14982, 0.0, 0.29403], [-0.19397, 0.0, 0.26698], [-0.23335, 0.0, 0.23335], [-0.26698, 0.0, 0.19397], [-0.29403, 0.0, 0.14982], [-0.31385, 0.0, 0.10198], [-0.32594, 0.0, 0.05162], [-0.33, 0.0, 0.0], [-0.32594, 0.0, -0.05162], [-0.31385, 0.0, -0.10198], [-0.29403, 0.0, -0.14982], [-0.26698, 0.0, -0.19397], [-0.23335, 0.0, -0.23335], [-0.19397, 0.0, -0.26698], [-0.14982, 0.0, -0.29403], [-0.10198, 0.0, -0.31385], [-0.05162, 0.0, -0.32594], [-0.0, 0.0, -0.33], [0.05162, 0.0, -0.32594], [0.10198, 0.0, -0.31385], [0.14982, 0.0, -0.29403], [0.19397, 0.0, -0.26698], [0.23335, 0.0, -0.23335], [0.26698, 0.0, -0.19397], [0.29403, 0.0, -0.14982], [0.31385, 0.0, -0.10198], [0.32594, 0.0, -0.05162]], "radius": 0.028, "radialSegments": 12, "closed": true}}, "parent": null, "attachment": null, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.028, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "ground-contact", "localPosition": [0, -0.028, 0], "axis": [0, -1, 0], "notes": "rim touches the ground when slammed down"}], "collider": {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "base-rim", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rim-hoop", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "rim-wraps", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "open-base", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_base_rim_0.add(mesh_base_rim_0);
  meshes["base-rim"] = mesh_base_rim_0;
  colliders["base-rim"] = {"type": "cylinder", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["base-rim"] ??= [];
  destructionGroups["base-rim"].push(node_base_rim_0);
  const socket_base_rim_ground_contact_0 = new THREE.Object3D();
  socket_base_rim_ground_contact_0.name = "ground-contact";
  socket_base_rim_ground_contact_0.position.set(0.0, -0.028, 0.0);
  socket_base_rim_ground_contact_0.rotation.set(0, 0, 0);
  socket_base_rim_ground_contact_0.userData.socket = {"id": "ground-contact", "localPosition": [0, -0.028, 0], "axis": [0, -1, 0], "notes": "rim touches the ground when slammed down"};
  node_base_rim_0.add(socket_base_rim_ground_contact_0);
  sockets["base-rim:ground-contact"] = socket_base_rim_ground_contact_0;

  const attachment_rib_00_1 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.326, 0.0, 0.0], "localEnd": [0.326, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_00_1.userData.sculptComponent = {"id": "rib-00", "name": "Vertical rib 00", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.326, 0.0, 0.0], [0.312, 0.06, 0.0], [0.302, 0.15, 0.0], [0.292, 0.24, 0.0], [0.274, 0.31, 0.0], [0.244, 0.37, 0.0], [0.204, 0.425, 0.0], [0.165, 0.465, 0.0], [0.13, 0.495, 0.0], [0.112, 0.515, 0.0]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.326, 0.0, 0.0], "localEnd": [0.326, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-00", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rib-array", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "shoulder-curve", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_00_1.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-00", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_00_1);
  nodes["rib-00"] = node_rib_00_1;
  const mesh_rib_00_1Geometry = endpoint_rib_00_1
    ? new THREE.CylinderGeometry(endpoint_rib_00_1.endRadius, endpoint_rib_00_1.baseRadius, endpoint_rib_00_1.length, 16, 6)
    : buildTubeGeometry({"points": [[0.326, 0.0, 0.0], [0.312, 0.06, 0.0], [0.302, 0.15, 0.0], [0.292, 0.24, 0.0], [0.274, 0.31, 0.0], [0.244, 0.37, 0.0], [0.204, 0.425, 0.0], [0.165, 0.465, 0.0], [0.13, 0.495, 0.0], [0.112, 0.515, 0.0]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_00_1.userData.sculptComponent = {"id": "rib-00", "name": "Vertical rib 00", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.326, 0.0, 0.0], [0.312, 0.06, 0.0], [0.302, 0.15, 0.0], [0.292, 0.24, 0.0], [0.274, 0.31, 0.0], [0.244, 0.37, 0.0], [0.204, 0.425, 0.0], [0.165, 0.465, 0.0], [0.13, 0.495, 0.0], [0.112, 0.515, 0.0]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.326, 0.0, 0.0], "localEnd": [0.326, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-00", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "rib-array", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "shoulder-curve", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_00_1.add(mesh_rib_00_1);
  meshes["rib-00"] = mesh_rib_00_1;
  colliders["rib-00"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-00"] ??= [];
  destructionGroups["rib-00"].push(node_rib_00_1);

  const attachment_rib_01_2 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.30118, 0.0, 0.12475], "localEnd": [0.30118, 0.0, 0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_01_2.userData.sculptComponent = {"id": "rib-01", "name": "Vertical rib 01", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.30118, 0.0, 0.12475], [0.28825, 0.06, 0.1194], [0.27901, 0.15, 0.11557], [0.26977, 0.24, 0.11174], [0.25314, 0.31, 0.10486], [0.22543, 0.37, 0.09337], [0.18847, 0.425, 0.07807], [0.15244, 0.465, 0.06314], [0.1201, 0.495, 0.04975], [0.10347, 0.515, 0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.30118, 0.0, 0.12475], "localEnd": [0.30118, 0.0, 0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-01", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_01_2.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-01", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_01_2);
  nodes["rib-01"] = node_rib_01_2;
  const mesh_rib_01_2Geometry = endpoint_rib_01_2
    ? new THREE.CylinderGeometry(endpoint_rib_01_2.endRadius, endpoint_rib_01_2.baseRadius, endpoint_rib_01_2.length, 16, 6)
    : buildTubeGeometry({"points": [[0.30118, 0.0, 0.12475], [0.28825, 0.06, 0.1194], [0.27901, 0.15, 0.11557], [0.26977, 0.24, 0.11174], [0.25314, 0.31, 0.10486], [0.22543, 0.37, 0.09337], [0.18847, 0.425, 0.07807], [0.15244, 0.465, 0.06314], [0.1201, 0.495, 0.04975], [0.10347, 0.515, 0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_01_2.userData.sculptComponent = {"id": "rib-01", "name": "Vertical rib 01", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.30118, 0.0, 0.12475], [0.28825, 0.06, 0.1194], [0.27901, 0.15, 0.11557], [0.26977, 0.24, 0.11174], [0.25314, 0.31, 0.10486], [0.22543, 0.37, 0.09337], [0.18847, 0.425, 0.07807], [0.15244, 0.465, 0.06314], [0.1201, 0.495, 0.04975], [0.10347, 0.515, 0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.30118, 0.0, 0.12475], "localEnd": [0.30118, 0.0, 0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-01", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_01_2.add(mesh_rib_01_2);
  meshes["rib-01"] = mesh_rib_01_2;
  colliders["rib-01"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-01"] ??= [];
  destructionGroups["rib-01"].push(node_rib_01_2);

  const attachment_rib_02_3 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.23052, 0.0, 0.23052], "localEnd": [0.23052, 0.0, 0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_02_3.userData.sculptComponent = {"id": "rib-02", "name": "Vertical rib 02", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.23052, 0.0, 0.23052], [0.22062, 0.06, 0.22062], [0.21355, 0.15, 0.21355], [0.20648, 0.24, 0.20648], [0.19375, 0.31, 0.19375], [0.17253, 0.37, 0.17253], [0.14425, 0.425, 0.14425], [0.11667, 0.465, 0.11667], [0.09192, 0.495, 0.09192], [0.0792, 0.515, 0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.23052, 0.0, 0.23052], "localEnd": [0.23052, 0.0, 0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-02", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_02_3.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-02", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_02_3);
  nodes["rib-02"] = node_rib_02_3;
  const mesh_rib_02_3Geometry = endpoint_rib_02_3
    ? new THREE.CylinderGeometry(endpoint_rib_02_3.endRadius, endpoint_rib_02_3.baseRadius, endpoint_rib_02_3.length, 16, 6)
    : buildTubeGeometry({"points": [[0.23052, 0.0, 0.23052], [0.22062, 0.06, 0.22062], [0.21355, 0.15, 0.21355], [0.20648, 0.24, 0.20648], [0.19375, 0.31, 0.19375], [0.17253, 0.37, 0.17253], [0.14425, 0.425, 0.14425], [0.11667, 0.465, 0.11667], [0.09192, 0.495, 0.09192], [0.0792, 0.515, 0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_02_3.userData.sculptComponent = {"id": "rib-02", "name": "Vertical rib 02", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.23052, 0.0, 0.23052], [0.22062, 0.06, 0.22062], [0.21355, 0.15, 0.21355], [0.20648, 0.24, 0.20648], [0.19375, 0.31, 0.19375], [0.17253, 0.37, 0.17253], [0.14425, 0.425, 0.14425], [0.11667, 0.465, 0.11667], [0.09192, 0.495, 0.09192], [0.0792, 0.515, 0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.23052, 0.0, 0.23052], "localEnd": [0.23052, 0.0, 0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-02", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_02_3.add(mesh_rib_02_3);
  meshes["rib-02"] = mesh_rib_02_3;
  colliders["rib-02"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-02"] ??= [];
  destructionGroups["rib-02"].push(node_rib_02_3);

  const attachment_rib_03_4 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.12475, 0.0, 0.30118], "localEnd": [0.12475, 0.0, 0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_03_4.userData.sculptComponent = {"id": "rib-03", "name": "Vertical rib 03", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.12475, 0.0, 0.30118], [0.1194, 0.06, 0.28825], [0.11557, 0.15, 0.27901], [0.11174, 0.24, 0.26977], [0.10486, 0.31, 0.25314], [0.09337, 0.37, 0.22543], [0.07807, 0.425, 0.18847], [0.06314, 0.465, 0.15244], [0.04975, 0.495, 0.1201], [0.04286, 0.515, 0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.12475, 0.0, 0.30118], "localEnd": [0.12475, 0.0, 0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-03", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_03_4.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-03", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_03_4);
  nodes["rib-03"] = node_rib_03_4;
  const mesh_rib_03_4Geometry = endpoint_rib_03_4
    ? new THREE.CylinderGeometry(endpoint_rib_03_4.endRadius, endpoint_rib_03_4.baseRadius, endpoint_rib_03_4.length, 16, 6)
    : buildTubeGeometry({"points": [[0.12475, 0.0, 0.30118], [0.1194, 0.06, 0.28825], [0.11557, 0.15, 0.27901], [0.11174, 0.24, 0.26977], [0.10486, 0.31, 0.25314], [0.09337, 0.37, 0.22543], [0.07807, 0.425, 0.18847], [0.06314, 0.465, 0.15244], [0.04975, 0.495, 0.1201], [0.04286, 0.515, 0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_03_4.userData.sculptComponent = {"id": "rib-03", "name": "Vertical rib 03", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.12475, 0.0, 0.30118], [0.1194, 0.06, 0.28825], [0.11557, 0.15, 0.27901], [0.11174, 0.24, 0.26977], [0.10486, 0.31, 0.25314], [0.09337, 0.37, 0.22543], [0.07807, 0.425, 0.18847], [0.06314, 0.465, 0.15244], [0.04975, 0.495, 0.1201], [0.04286, 0.515, 0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.12475, 0.0, 0.30118], "localEnd": [0.12475, 0.0, 0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-03", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_03_4.add(mesh_rib_03_4);
  meshes["rib-03"] = mesh_rib_03_4;
  colliders["rib-03"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-03"] ??= [];
  destructionGroups["rib-03"].push(node_rib_03_4);

  const attachment_rib_04_5 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.0, 0.0, 0.326], "localEnd": [0.0, 0.0, 0.326], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_04_5.userData.sculptComponent = {"id": "rib-04", "name": "Vertical rib 04", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.0, 0.0, 0.326], [0.0, 0.06, 0.312], [0.0, 0.15, 0.302], [0.0, 0.24, 0.292], [0.0, 0.31, 0.274], [0.0, 0.37, 0.244], [0.0, 0.425, 0.204], [0.0, 0.465, 0.165], [0.0, 0.495, 0.13], [0.0, 0.515, 0.112]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.0, 0.0, 0.326], "localEnd": [0.0, 0.0, 0.326], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-04", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_04_5.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-04", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_04_5);
  nodes["rib-04"] = node_rib_04_5;
  const mesh_rib_04_5Geometry = endpoint_rib_04_5
    ? new THREE.CylinderGeometry(endpoint_rib_04_5.endRadius, endpoint_rib_04_5.baseRadius, endpoint_rib_04_5.length, 16, 6)
    : buildTubeGeometry({"points": [[0.0, 0.0, 0.326], [0.0, 0.06, 0.312], [0.0, 0.15, 0.302], [0.0, 0.24, 0.292], [0.0, 0.31, 0.274], [0.0, 0.37, 0.244], [0.0, 0.425, 0.204], [0.0, 0.465, 0.165], [0.0, 0.495, 0.13], [0.0, 0.515, 0.112]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_04_5.userData.sculptComponent = {"id": "rib-04", "name": "Vertical rib 04", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.0, 0.0, 0.326], [0.0, 0.06, 0.312], [0.0, 0.15, 0.302], [0.0, 0.24, 0.292], [0.0, 0.31, 0.274], [0.0, 0.37, 0.244], [0.0, 0.425, 0.204], [0.0, 0.465, 0.165], [0.0, 0.495, 0.13], [0.0, 0.515, 0.112]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.0, 0.0, 0.326], "localEnd": [0.0, 0.0, 0.326], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-04", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_04_5.add(mesh_rib_04_5);
  meshes["rib-04"] = mesh_rib_04_5;
  colliders["rib-04"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-04"] ??= [];
  destructionGroups["rib-04"].push(node_rib_04_5);

  const attachment_rib_05_6 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.12475, 0.0, 0.30118], "localEnd": [-0.12475, 0.0, 0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_05_6.userData.sculptComponent = {"id": "rib-05", "name": "Vertical rib 05", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.12475, 0.0, 0.30118], [-0.1194, 0.06, 0.28825], [-0.11557, 0.15, 0.27901], [-0.11174, 0.24, 0.26977], [-0.10486, 0.31, 0.25314], [-0.09337, 0.37, 0.22543], [-0.07807, 0.425, 0.18847], [-0.06314, 0.465, 0.15244], [-0.04975, 0.495, 0.1201], [-0.04286, 0.515, 0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.12475, 0.0, 0.30118], "localEnd": [-0.12475, 0.0, 0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-05", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_05_6.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-05", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_05_6);
  nodes["rib-05"] = node_rib_05_6;
  const mesh_rib_05_6Geometry = endpoint_rib_05_6
    ? new THREE.CylinderGeometry(endpoint_rib_05_6.endRadius, endpoint_rib_05_6.baseRadius, endpoint_rib_05_6.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.12475, 0.0, 0.30118], [-0.1194, 0.06, 0.28825], [-0.11557, 0.15, 0.27901], [-0.11174, 0.24, 0.26977], [-0.10486, 0.31, 0.25314], [-0.09337, 0.37, 0.22543], [-0.07807, 0.425, 0.18847], [-0.06314, 0.465, 0.15244], [-0.04975, 0.495, 0.1201], [-0.04286, 0.515, 0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_05_6.userData.sculptComponent = {"id": "rib-05", "name": "Vertical rib 05", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.12475, 0.0, 0.30118], [-0.1194, 0.06, 0.28825], [-0.11557, 0.15, 0.27901], [-0.11174, 0.24, 0.26977], [-0.10486, 0.31, 0.25314], [-0.09337, 0.37, 0.22543], [-0.07807, 0.425, 0.18847], [-0.06314, 0.465, 0.15244], [-0.04975, 0.495, 0.1201], [-0.04286, 0.515, 0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.12475, 0.0, 0.30118], "localEnd": [-0.12475, 0.0, 0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-05", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_05_6.add(mesh_rib_05_6);
  meshes["rib-05"] = mesh_rib_05_6;
  colliders["rib-05"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-05"] ??= [];
  destructionGroups["rib-05"].push(node_rib_05_6);

  const attachment_rib_06_7 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.23052, 0.0, 0.23052], "localEnd": [-0.23052, 0.0, 0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_06_7.userData.sculptComponent = {"id": "rib-06", "name": "Vertical rib 06", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.23052, 0.0, 0.23052], [-0.22062, 0.06, 0.22062], [-0.21355, 0.15, 0.21355], [-0.20648, 0.24, 0.20648], [-0.19375, 0.31, 0.19375], [-0.17253, 0.37, 0.17253], [-0.14425, 0.425, 0.14425], [-0.11667, 0.465, 0.11667], [-0.09192, 0.495, 0.09192], [-0.0792, 0.515, 0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.23052, 0.0, 0.23052], "localEnd": [-0.23052, 0.0, 0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-06", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_06_7.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-06", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_06_7);
  nodes["rib-06"] = node_rib_06_7;
  const mesh_rib_06_7Geometry = endpoint_rib_06_7
    ? new THREE.CylinderGeometry(endpoint_rib_06_7.endRadius, endpoint_rib_06_7.baseRadius, endpoint_rib_06_7.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.23052, 0.0, 0.23052], [-0.22062, 0.06, 0.22062], [-0.21355, 0.15, 0.21355], [-0.20648, 0.24, 0.20648], [-0.19375, 0.31, 0.19375], [-0.17253, 0.37, 0.17253], [-0.14425, 0.425, 0.14425], [-0.11667, 0.465, 0.11667], [-0.09192, 0.495, 0.09192], [-0.0792, 0.515, 0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_06_7.userData.sculptComponent = {"id": "rib-06", "name": "Vertical rib 06", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.23052, 0.0, 0.23052], [-0.22062, 0.06, 0.22062], [-0.21355, 0.15, 0.21355], [-0.20648, 0.24, 0.20648], [-0.19375, 0.31, 0.19375], [-0.17253, 0.37, 0.17253], [-0.14425, 0.425, 0.14425], [-0.11667, 0.465, 0.11667], [-0.09192, 0.495, 0.09192], [-0.0792, 0.515, 0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.23052, 0.0, 0.23052], "localEnd": [-0.23052, 0.0, 0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-06", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_06_7.add(mesh_rib_06_7);
  meshes["rib-06"] = mesh_rib_06_7;
  colliders["rib-06"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-06"] ??= [];
  destructionGroups["rib-06"].push(node_rib_06_7);

  const attachment_rib_07_8 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.30118, 0.0, 0.12475], "localEnd": [-0.30118, 0.0, 0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_07_8.userData.sculptComponent = {"id": "rib-07", "name": "Vertical rib 07", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.30118, 0.0, 0.12475], [-0.28825, 0.06, 0.1194], [-0.27901, 0.15, 0.11557], [-0.26977, 0.24, 0.11174], [-0.25314, 0.31, 0.10486], [-0.22543, 0.37, 0.09337], [-0.18847, 0.425, 0.07807], [-0.15244, 0.465, 0.06314], [-0.1201, 0.495, 0.04975], [-0.10347, 0.515, 0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.30118, 0.0, 0.12475], "localEnd": [-0.30118, 0.0, 0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-07", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_07_8.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-07", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_07_8);
  nodes["rib-07"] = node_rib_07_8;
  const mesh_rib_07_8Geometry = endpoint_rib_07_8
    ? new THREE.CylinderGeometry(endpoint_rib_07_8.endRadius, endpoint_rib_07_8.baseRadius, endpoint_rib_07_8.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.30118, 0.0, 0.12475], [-0.28825, 0.06, 0.1194], [-0.27901, 0.15, 0.11557], [-0.26977, 0.24, 0.11174], [-0.25314, 0.31, 0.10486], [-0.22543, 0.37, 0.09337], [-0.18847, 0.425, 0.07807], [-0.15244, 0.465, 0.06314], [-0.1201, 0.495, 0.04975], [-0.10347, 0.515, 0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_07_8.userData.sculptComponent = {"id": "rib-07", "name": "Vertical rib 07", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.30118, 0.0, 0.12475], [-0.28825, 0.06, 0.1194], [-0.27901, 0.15, 0.11557], [-0.26977, 0.24, 0.11174], [-0.25314, 0.31, 0.10486], [-0.22543, 0.37, 0.09337], [-0.18847, 0.425, 0.07807], [-0.15244, 0.465, 0.06314], [-0.1201, 0.495, 0.04975], [-0.10347, 0.515, 0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.30118, 0.0, 0.12475], "localEnd": [-0.30118, 0.0, 0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-07", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_07_8.add(mesh_rib_07_8);
  meshes["rib-07"] = mesh_rib_07_8;
  colliders["rib-07"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-07"] ??= [];
  destructionGroups["rib-07"].push(node_rib_07_8);

  const attachment_rib_08_9 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.326, 0.0, 0.0], "localEnd": [-0.326, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_08_9.userData.sculptComponent = {"id": "rib-08", "name": "Vertical rib 08", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.326, 0.0, 0.0], [-0.312, 0.06, 0.0], [-0.302, 0.15, 0.0], [-0.292, 0.24, 0.0], [-0.274, 0.31, 0.0], [-0.244, 0.37, 0.0], [-0.204, 0.425, 0.0], [-0.165, 0.465, 0.0], [-0.13, 0.495, 0.0], [-0.112, 0.515, 0.0]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.326, 0.0, 0.0], "localEnd": [-0.326, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-08", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_08_9.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-08", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_08_9);
  nodes["rib-08"] = node_rib_08_9;
  const mesh_rib_08_9Geometry = endpoint_rib_08_9
    ? new THREE.CylinderGeometry(endpoint_rib_08_9.endRadius, endpoint_rib_08_9.baseRadius, endpoint_rib_08_9.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.326, 0.0, 0.0], [-0.312, 0.06, 0.0], [-0.302, 0.15, 0.0], [-0.292, 0.24, 0.0], [-0.274, 0.31, 0.0], [-0.244, 0.37, 0.0], [-0.204, 0.425, 0.0], [-0.165, 0.465, 0.0], [-0.13, 0.495, 0.0], [-0.112, 0.515, 0.0]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_08_9.userData.sculptComponent = {"id": "rib-08", "name": "Vertical rib 08", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.326, 0.0, 0.0], [-0.312, 0.06, 0.0], [-0.302, 0.15, 0.0], [-0.292, 0.24, 0.0], [-0.274, 0.31, 0.0], [-0.244, 0.37, 0.0], [-0.204, 0.425, 0.0], [-0.165, 0.465, 0.0], [-0.13, 0.495, 0.0], [-0.112, 0.515, 0.0]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.326, 0.0, 0.0], "localEnd": [-0.326, 0.0, 0.0], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-08", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_08_9.add(mesh_rib_08_9);
  meshes["rib-08"] = mesh_rib_08_9;
  colliders["rib-08"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-08"] ??= [];
  destructionGroups["rib-08"].push(node_rib_08_9);

  const attachment_rib_09_10 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.30118, 0.0, -0.12475], "localEnd": [-0.30118, 0.0, -0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_09_10.userData.sculptComponent = {"id": "rib-09", "name": "Vertical rib 09", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.30118, 0.0, -0.12475], [-0.28825, 0.06, -0.1194], [-0.27901, 0.15, -0.11557], [-0.26977, 0.24, -0.11174], [-0.25314, 0.31, -0.10486], [-0.22543, 0.37, -0.09337], [-0.18847, 0.425, -0.07807], [-0.15244, 0.465, -0.06314], [-0.1201, 0.495, -0.04975], [-0.10347, 0.515, -0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.30118, 0.0, -0.12475], "localEnd": [-0.30118, 0.0, -0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-09", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_09_10.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-09", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_09_10);
  nodes["rib-09"] = node_rib_09_10;
  const mesh_rib_09_10Geometry = endpoint_rib_09_10
    ? new THREE.CylinderGeometry(endpoint_rib_09_10.endRadius, endpoint_rib_09_10.baseRadius, endpoint_rib_09_10.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.30118, 0.0, -0.12475], [-0.28825, 0.06, -0.1194], [-0.27901, 0.15, -0.11557], [-0.26977, 0.24, -0.11174], [-0.25314, 0.31, -0.10486], [-0.22543, 0.37, -0.09337], [-0.18847, 0.425, -0.07807], [-0.15244, 0.465, -0.06314], [-0.1201, 0.495, -0.04975], [-0.10347, 0.515, -0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_09_10.userData.sculptComponent = {"id": "rib-09", "name": "Vertical rib 09", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.30118, 0.0, -0.12475], [-0.28825, 0.06, -0.1194], [-0.27901, 0.15, -0.11557], [-0.26977, 0.24, -0.11174], [-0.25314, 0.31, -0.10486], [-0.22543, 0.37, -0.09337], [-0.18847, 0.425, -0.07807], [-0.15244, 0.465, -0.06314], [-0.1201, 0.495, -0.04975], [-0.10347, 0.515, -0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.30118, 0.0, -0.12475], "localEnd": [-0.30118, 0.0, -0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-09", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_09_10.add(mesh_rib_09_10);
  meshes["rib-09"] = mesh_rib_09_10;
  colliders["rib-09"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-09"] ??= [];
  destructionGroups["rib-09"].push(node_rib_09_10);

  const attachment_rib_10_11 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.23052, 0.0, -0.23052], "localEnd": [-0.23052, 0.0, -0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_10_11.userData.sculptComponent = {"id": "rib-10", "name": "Vertical rib 10", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.23052, 0.0, -0.23052], [-0.22062, 0.06, -0.22062], [-0.21355, 0.15, -0.21355], [-0.20648, 0.24, -0.20648], [-0.19375, 0.31, -0.19375], [-0.17253, 0.37, -0.17253], [-0.14425, 0.425, -0.14425], [-0.11667, 0.465, -0.11667], [-0.09192, 0.495, -0.09192], [-0.0792, 0.515, -0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.23052, 0.0, -0.23052], "localEnd": [-0.23052, 0.0, -0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-10", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_10_11.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-10", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_10_11);
  nodes["rib-10"] = node_rib_10_11;
  const mesh_rib_10_11Geometry = endpoint_rib_10_11
    ? new THREE.CylinderGeometry(endpoint_rib_10_11.endRadius, endpoint_rib_10_11.baseRadius, endpoint_rib_10_11.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.23052, 0.0, -0.23052], [-0.22062, 0.06, -0.22062], [-0.21355, 0.15, -0.21355], [-0.20648, 0.24, -0.20648], [-0.19375, 0.31, -0.19375], [-0.17253, 0.37, -0.17253], [-0.14425, 0.425, -0.14425], [-0.11667, 0.465, -0.11667], [-0.09192, 0.495, -0.09192], [-0.0792, 0.515, -0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_10_11.userData.sculptComponent = {"id": "rib-10", "name": "Vertical rib 10", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.23052, 0.0, -0.23052], [-0.22062, 0.06, -0.22062], [-0.21355, 0.15, -0.21355], [-0.20648, 0.24, -0.20648], [-0.19375, 0.31, -0.19375], [-0.17253, 0.37, -0.17253], [-0.14425, 0.425, -0.14425], [-0.11667, 0.465, -0.11667], [-0.09192, 0.495, -0.09192], [-0.0792, 0.515, -0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.23052, 0.0, -0.23052], "localEnd": [-0.23052, 0.0, -0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-10", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_10_11.add(mesh_rib_10_11);
  meshes["rib-10"] = mesh_rib_10_11;
  colliders["rib-10"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-10"] ??= [];
  destructionGroups["rib-10"].push(node_rib_10_11);

  const attachment_rib_11_12 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.12475, 0.0, -0.30118], "localEnd": [-0.12475, 0.0, -0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_11_12.userData.sculptComponent = {"id": "rib-11", "name": "Vertical rib 11", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.12475, 0.0, -0.30118], [-0.1194, 0.06, -0.28825], [-0.11557, 0.15, -0.27901], [-0.11174, 0.24, -0.26977], [-0.10486, 0.31, -0.25314], [-0.09337, 0.37, -0.22543], [-0.07807, 0.425, -0.18847], [-0.06314, 0.465, -0.15244], [-0.04975, 0.495, -0.1201], [-0.04286, 0.515, -0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.12475, 0.0, -0.30118], "localEnd": [-0.12475, 0.0, -0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-11", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_11_12.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-11", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_11_12);
  nodes["rib-11"] = node_rib_11_12;
  const mesh_rib_11_12Geometry = endpoint_rib_11_12
    ? new THREE.CylinderGeometry(endpoint_rib_11_12.endRadius, endpoint_rib_11_12.baseRadius, endpoint_rib_11_12.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.12475, 0.0, -0.30118], [-0.1194, 0.06, -0.28825], [-0.11557, 0.15, -0.27901], [-0.11174, 0.24, -0.26977], [-0.10486, 0.31, -0.25314], [-0.09337, 0.37, -0.22543], [-0.07807, 0.425, -0.18847], [-0.06314, 0.465, -0.15244], [-0.04975, 0.495, -0.1201], [-0.04286, 0.515, -0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_11_12.userData.sculptComponent = {"id": "rib-11", "name": "Vertical rib 11", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.12475, 0.0, -0.30118], [-0.1194, 0.06, -0.28825], [-0.11557, 0.15, -0.27901], [-0.11174, 0.24, -0.26977], [-0.10486, 0.31, -0.25314], [-0.09337, 0.37, -0.22543], [-0.07807, 0.425, -0.18847], [-0.06314, 0.465, -0.15244], [-0.04975, 0.495, -0.1201], [-0.04286, 0.515, -0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.12475, 0.0, -0.30118], "localEnd": [-0.12475, 0.0, -0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-11", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_11_12.add(mesh_rib_11_12);
  meshes["rib-11"] = mesh_rib_11_12;
  colliders["rib-11"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-11"] ??= [];
  destructionGroups["rib-11"].push(node_rib_11_12);

  const attachment_rib_12_13 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.0, 0.0, -0.326], "localEnd": [-0.0, 0.0, -0.326], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_12_13.userData.sculptComponent = {"id": "rib-12", "name": "Vertical rib 12", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.0, 0.0, -0.326], [-0.0, 0.06, -0.312], [-0.0, 0.15, -0.302], [-0.0, 0.24, -0.292], [-0.0, 0.31, -0.274], [-0.0, 0.37, -0.244], [-0.0, 0.425, -0.204], [-0.0, 0.465, -0.165], [-0.0, 0.495, -0.13], [-0.0, 0.515, -0.112]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.0, 0.0, -0.326], "localEnd": [-0.0, 0.0, -0.326], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-12", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_12_13.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-12", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_12_13);
  nodes["rib-12"] = node_rib_12_13;
  const mesh_rib_12_13Geometry = endpoint_rib_12_13
    ? new THREE.CylinderGeometry(endpoint_rib_12_13.endRadius, endpoint_rib_12_13.baseRadius, endpoint_rib_12_13.length, 16, 6)
    : buildTubeGeometry({"points": [[-0.0, 0.0, -0.326], [-0.0, 0.06, -0.312], [-0.0, 0.15, -0.302], [-0.0, 0.24, -0.292], [-0.0, 0.31, -0.274], [-0.0, 0.37, -0.244], [-0.0, 0.425, -0.204], [-0.0, 0.465, -0.165], [-0.0, 0.495, -0.13], [-0.0, 0.515, -0.112]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_12_13.userData.sculptComponent = {"id": "rib-12", "name": "Vertical rib 12", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[-0.0, 0.0, -0.326], [-0.0, 0.06, -0.312], [-0.0, 0.15, -0.302], [-0.0, 0.24, -0.292], [-0.0, 0.31, -0.274], [-0.0, 0.37, -0.244], [-0.0, 0.425, -0.204], [-0.0, 0.465, -0.165], [-0.0, 0.495, -0.13], [-0.0, 0.515, -0.112]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [-0.0, 0.0, -0.326], "localEnd": [-0.0, 0.0, -0.326], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-12", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_12_13.add(mesh_rib_12_13);
  meshes["rib-12"] = mesh_rib_12_13;
  colliders["rib-12"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-12"] ??= [];
  destructionGroups["rib-12"].push(node_rib_12_13);

  const attachment_rib_13_14 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.12475, 0.0, -0.30118], "localEnd": [0.12475, 0.0, -0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_13_14.userData.sculptComponent = {"id": "rib-13", "name": "Vertical rib 13", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.12475, 0.0, -0.30118], [0.1194, 0.06, -0.28825], [0.11557, 0.15, -0.27901], [0.11174, 0.24, -0.26977], [0.10486, 0.31, -0.25314], [0.09337, 0.37, -0.22543], [0.07807, 0.425, -0.18847], [0.06314, 0.465, -0.15244], [0.04975, 0.495, -0.1201], [0.04286, 0.515, -0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.12475, 0.0, -0.30118], "localEnd": [0.12475, 0.0, -0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-13", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_13_14.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-13", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_13_14);
  nodes["rib-13"] = node_rib_13_14;
  const mesh_rib_13_14Geometry = endpoint_rib_13_14
    ? new THREE.CylinderGeometry(endpoint_rib_13_14.endRadius, endpoint_rib_13_14.baseRadius, endpoint_rib_13_14.length, 16, 6)
    : buildTubeGeometry({"points": [[0.12475, 0.0, -0.30118], [0.1194, 0.06, -0.28825], [0.11557, 0.15, -0.27901], [0.11174, 0.24, -0.26977], [0.10486, 0.31, -0.25314], [0.09337, 0.37, -0.22543], [0.07807, 0.425, -0.18847], [0.06314, 0.465, -0.15244], [0.04975, 0.495, -0.1201], [0.04286, 0.515, -0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_13_14.userData.sculptComponent = {"id": "rib-13", "name": "Vertical rib 13", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.12475, 0.0, -0.30118], [0.1194, 0.06, -0.28825], [0.11557, 0.15, -0.27901], [0.11174, 0.24, -0.26977], [0.10486, 0.31, -0.25314], [0.09337, 0.37, -0.22543], [0.07807, 0.425, -0.18847], [0.06314, 0.465, -0.15244], [0.04975, 0.495, -0.1201], [0.04286, 0.515, -0.10347]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.12475, 0.0, -0.30118], "localEnd": [0.12475, 0.0, -0.30118], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-13", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_13_14.add(mesh_rib_13_14);
  meshes["rib-13"] = mesh_rib_13_14;
  colliders["rib-13"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-13"] ??= [];
  destructionGroups["rib-13"].push(node_rib_13_14);

  const attachment_rib_14_15 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.23052, 0.0, -0.23052], "localEnd": [0.23052, 0.0, -0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_14_15.userData.sculptComponent = {"id": "rib-14", "name": "Vertical rib 14", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.23052, 0.0, -0.23052], [0.22062, 0.06, -0.22062], [0.21355, 0.15, -0.21355], [0.20648, 0.24, -0.20648], [0.19375, 0.31, -0.19375], [0.17253, 0.37, -0.17253], [0.14425, 0.425, -0.14425], [0.11667, 0.465, -0.11667], [0.09192, 0.495, -0.09192], [0.0792, 0.515, -0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.23052, 0.0, -0.23052], "localEnd": [0.23052, 0.0, -0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-14", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_14_15.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-14", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_14_15);
  nodes["rib-14"] = node_rib_14_15;
  const mesh_rib_14_15Geometry = endpoint_rib_14_15
    ? new THREE.CylinderGeometry(endpoint_rib_14_15.endRadius, endpoint_rib_14_15.baseRadius, endpoint_rib_14_15.length, 16, 6)
    : buildTubeGeometry({"points": [[0.23052, 0.0, -0.23052], [0.22062, 0.06, -0.22062], [0.21355, 0.15, -0.21355], [0.20648, 0.24, -0.20648], [0.19375, 0.31, -0.19375], [0.17253, 0.37, -0.17253], [0.14425, 0.425, -0.14425], [0.11667, 0.465, -0.11667], [0.09192, 0.495, -0.09192], [0.0792, 0.515, -0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_14_15.userData.sculptComponent = {"id": "rib-14", "name": "Vertical rib 14", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.23052, 0.0, -0.23052], [0.22062, 0.06, -0.22062], [0.21355, 0.15, -0.21355], [0.20648, 0.24, -0.20648], [0.19375, 0.31, -0.19375], [0.17253, 0.37, -0.17253], [0.14425, 0.425, -0.14425], [0.11667, 0.465, -0.11667], [0.09192, 0.495, -0.09192], [0.0792, 0.515, -0.0792]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.23052, 0.0, -0.23052], "localEnd": [0.23052, 0.0, -0.23052], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-14", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_14_15.add(mesh_rib_14_15);
  meshes["rib-14"] = mesh_rib_14_15;
  colliders["rib-14"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-14"] ??= [];
  destructionGroups["rib-14"].push(node_rib_14_15);

  const attachment_rib_15_16 = {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.30118, 0.0, -0.12475], "localEnd": [0.30118, 0.0, -0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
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
  node_rib_15_16.userData.sculptComponent = {"id": "rib-15", "name": "Vertical rib 15", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.30118, 0.0, -0.12475], [0.28825, 0.06, -0.1194], [0.27901, 0.15, -0.11557], [0.26977, 0.24, -0.11174], [0.25314, 0.31, -0.10486], [0.22543, 0.37, -0.09337], [0.18847, 0.425, -0.07807], [0.15244, 0.465, -0.06314], [0.1201, 0.495, -0.04975], [0.10347, 0.515, -0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.30118, 0.0, -0.12475], "localEnd": [0.30118, 0.0, -0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-15", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_15_16.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-15", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_rib_15_16);
  nodes["rib-15"] = node_rib_15_16;
  const mesh_rib_15_16Geometry = endpoint_rib_15_16
    ? new THREE.CylinderGeometry(endpoint_rib_15_16.endRadius, endpoint_rib_15_16.baseRadius, endpoint_rib_15_16.length, 16, 6)
    : buildTubeGeometry({"points": [[0.30118, 0.0, -0.12475], [0.28825, 0.06, -0.1194], [0.27901, 0.15, -0.11557], [0.26977, 0.24, -0.11174], [0.25314, 0.31, -0.10486], [0.22543, 0.37, -0.09337], [0.18847, 0.425, -0.07807], [0.15244, 0.465, -0.06314], [0.1201, 0.495, -0.04975], [0.10347, 0.515, -0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false});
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
  mesh_rib_15_16.userData.sculptComponent = {"id": "rib-15", "name": "Vertical rib 15", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.30118, 0.0, -0.12475], [0.28825, 0.06, -0.1194], [0.27901, 0.15, -0.11557], [0.26977, 0.24, -0.11174], [0.25314, 0.31, -0.10486], [0.22543, 0.37, -0.09337], [0.18847, 0.425, -0.07807], [0.15244, 0.465, -0.06314], [0.1201, 0.495, -0.04975], [0.10347, 0.515, -0.04286]], "radius": 0.018, "radialSegments": 10, "closed": false}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rim-top", "localStart": [0.30118, 0.0, -0.12475], "localEnd": [0.30118, 0.0, -0.12475], "contactType": "lashed-overlap", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "rib-15", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_rib_15_16.add(mesh_rib_15_16);
  meshes["rib-15"] = mesh_rib_15_16;
  colliders["rib-15"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["rib-15"] ??= [];
  destructionGroups["rib-15"].push(node_rib_15_16);

  const attachment_hoop_1_17 = {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.32753, 0.0, 0.0], "localEnd": [0.32753, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
  const endpoint_hoop_1_17 = makeAttachmentEndpoint(attachment_hoop_1_17);
  const node_hoop_1_17 = new THREE.Group();
  node_hoop_1_17.name = "Horizontal hoop 1__pivot";
  node_hoop_1_17.scale.set(1, 1, 1);
  if (endpoint_hoop_1_17) {
    node_hoop_1_17.position.copy(endpoint_hoop_1_17.start);
    node_hoop_1_17.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_hoop_1_17.position.set(0.0, 0.12, 0.0);
    node_hoop_1_17.rotation.set(0.0, 0.0, 0.0);
  }
  node_hoop_1_17.userData.sculptComponent = {"id": "hoop-1", "name": "Horizontal hoop 1", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.32753, 0.0, 0.0], [0.32256, 0.0, 0.05688], [0.30778, 0.0, 0.11202], [0.28365, 0.0, 0.16377], [0.25091, 0.0, 0.21053], [0.21053, 0.0, 0.25091], [0.16377, 0.0, 0.28365], [0.11202, 0.0, 0.30778], [0.05688, 0.0, 0.32256], [0.0, 0.0, 0.32753], [-0.05688, 0.0, 0.32256], [-0.11202, 0.0, 0.30778], [-0.16377, 0.0, 0.28365], [-0.21053, 0.0, 0.25091], [-0.25091, 0.0, 0.21053], [-0.28365, 0.0, 0.16377], [-0.30778, 0.0, 0.11202], [-0.32256, 0.0, 0.05688], [-0.32753, 0.0, 0.0], [-0.32256, 0.0, -0.05688], [-0.30778, 0.0, -0.11202], [-0.28365, 0.0, -0.16377], [-0.25091, 0.0, -0.21053], [-0.21053, 0.0, -0.25091], [-0.16377, 0.0, -0.28365], [-0.11202, 0.0, -0.30778], [-0.05688, 0.0, -0.32256], [-0.0, 0.0, -0.32753], [0.05688, 0.0, -0.32256], [0.11202, 0.0, -0.30778], [0.16377, 0.0, -0.28365], [0.21053, 0.0, -0.25091], [0.25091, 0.0, -0.21053], [0.28365, 0.0, -0.16377], [0.30778, 0.0, -0.11202], [0.32256, 0.0, -0.05688]], "radius": 0.019, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.32753, 0.0, 0.0], "localEnd": [0.32753, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.12, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-1", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "hoop-ring", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "cross-lashing", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_hoop_1_17.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-1", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_hoop_1_17);
  nodes["hoop-1"] = node_hoop_1_17;
  const mesh_hoop_1_17Geometry = endpoint_hoop_1_17
    ? new THREE.CylinderGeometry(endpoint_hoop_1_17.endRadius, endpoint_hoop_1_17.baseRadius, endpoint_hoop_1_17.length, 16, 6)
    : buildTubeGeometry({"points": [[0.32753, 0.0, 0.0], [0.32256, 0.0, 0.05688], [0.30778, 0.0, 0.11202], [0.28365, 0.0, 0.16377], [0.25091, 0.0, 0.21053], [0.21053, 0.0, 0.25091], [0.16377, 0.0, 0.28365], [0.11202, 0.0, 0.30778], [0.05688, 0.0, 0.32256], [0.0, 0.0, 0.32753], [-0.05688, 0.0, 0.32256], [-0.11202, 0.0, 0.30778], [-0.16377, 0.0, 0.28365], [-0.21053, 0.0, 0.25091], [-0.25091, 0.0, 0.21053], [-0.28365, 0.0, 0.16377], [-0.30778, 0.0, 0.11202], [-0.32256, 0.0, 0.05688], [-0.32753, 0.0, 0.0], [-0.32256, 0.0, -0.05688], [-0.30778, 0.0, -0.11202], [-0.28365, 0.0, -0.16377], [-0.25091, 0.0, -0.21053], [-0.21053, 0.0, -0.25091], [-0.16377, 0.0, -0.28365], [-0.11202, 0.0, -0.30778], [-0.05688, 0.0, -0.32256], [-0.0, 0.0, -0.32753], [0.05688, 0.0, -0.32256], [0.11202, 0.0, -0.30778], [0.16377, 0.0, -0.28365], [0.21053, 0.0, -0.25091], [0.25091, 0.0, -0.21053], [0.28365, 0.0, -0.16377], [0.30778, 0.0, -0.11202], [0.32256, 0.0, -0.05688]], "radius": 0.019, "radialSegments": 10, "closed": true});
  if (!endpoint_hoop_1_17) {
    mesh_hoop_1_17Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_hoop_1_17 = new THREE.Mesh(
    mesh_hoop_1_17Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_hoop_1_17.name = "Horizontal hoop 1";
  if (endpoint_hoop_1_17) {
    mesh_hoop_1_17.position.copy(endpoint_hoop_1_17.midpoint);
    mesh_hoop_1_17.quaternion.copy(endpoint_hoop_1_17.quaternion);
  }
  mesh_hoop_1_17.castShadow = options.castShadow ?? true;
  mesh_hoop_1_17.receiveShadow = options.receiveShadow ?? true;
  mesh_hoop_1_17.userData.sculptComponent = {"id": "hoop-1", "name": "Horizontal hoop 1", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.32753, 0.0, 0.0], [0.32256, 0.0, 0.05688], [0.30778, 0.0, 0.11202], [0.28365, 0.0, 0.16377], [0.25091, 0.0, 0.21053], [0.21053, 0.0, 0.25091], [0.16377, 0.0, 0.28365], [0.11202, 0.0, 0.30778], [0.05688, 0.0, 0.32256], [0.0, 0.0, 0.32753], [-0.05688, 0.0, 0.32256], [-0.11202, 0.0, 0.30778], [-0.16377, 0.0, 0.28365], [-0.21053, 0.0, 0.25091], [-0.25091, 0.0, 0.21053], [-0.28365, 0.0, 0.16377], [-0.30778, 0.0, 0.11202], [-0.32256, 0.0, 0.05688], [-0.32753, 0.0, 0.0], [-0.32256, 0.0, -0.05688], [-0.30778, 0.0, -0.11202], [-0.28365, 0.0, -0.16377], [-0.25091, 0.0, -0.21053], [-0.21053, 0.0, -0.25091], [-0.16377, 0.0, -0.28365], [-0.11202, 0.0, -0.30778], [-0.05688, 0.0, -0.32256], [-0.0, 0.0, -0.32753], [0.05688, 0.0, -0.32256], [0.11202, 0.0, -0.30778], [0.16377, 0.0, -0.28365], [0.21053, 0.0, -0.25091], [0.25091, 0.0, -0.21053], [0.28365, 0.0, -0.16377], [0.30778, 0.0, -0.11202], [0.32256, 0.0, -0.05688]], "radius": 0.019, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.32753, 0.0, 0.0], "localEnd": [0.32753, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.12, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-1", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "hoop-ring", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "cross-lashing", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_hoop_1_17.add(mesh_hoop_1_17);
  meshes["hoop-1"] = mesh_hoop_1_17;
  colliders["hoop-1"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["hoop-1"] ??= [];
  destructionGroups["hoop-1"].push(node_hoop_1_17);

  const attachment_hoop_2_18 = {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.3142, 0.0, 0.0], "localEnd": [0.3142, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
  const endpoint_hoop_2_18 = makeAttachmentEndpoint(attachment_hoop_2_18);
  const node_hoop_2_18 = new THREE.Group();
  node_hoop_2_18.name = "Horizontal hoop 2__pivot";
  node_hoop_2_18.scale.set(1, 1, 1);
  if (endpoint_hoop_2_18) {
    node_hoop_2_18.position.copy(endpoint_hoop_2_18.start);
    node_hoop_2_18.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_hoop_2_18.position.set(0.0, 0.24, 0.0);
    node_hoop_2_18.rotation.set(0.0, 0.0, 0.0);
  }
  node_hoop_2_18.userData.sculptComponent = {"id": "hoop-2", "name": "Horizontal hoop 2", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.3142, 0.0, 0.0], [0.30943, 0.0, 0.05456], [0.29525, 0.0, 0.10746], [0.27211, 0.0, 0.1571], [0.24069, 0.0, 0.20196], [0.20196, 0.0, 0.24069], [0.1571, 0.0, 0.27211], [0.10746, 0.0, 0.29525], [0.05456, 0.0, 0.30943], [0.0, 0.0, 0.3142], [-0.05456, 0.0, 0.30943], [-0.10746, 0.0, 0.29525], [-0.1571, 0.0, 0.27211], [-0.20196, 0.0, 0.24069], [-0.24069, 0.0, 0.20196], [-0.27211, 0.0, 0.1571], [-0.29525, 0.0, 0.10746], [-0.30943, 0.0, 0.05456], [-0.3142, 0.0, 0.0], [-0.30943, 0.0, -0.05456], [-0.29525, 0.0, -0.10746], [-0.27211, 0.0, -0.1571], [-0.24069, 0.0, -0.20196], [-0.20196, 0.0, -0.24069], [-0.1571, 0.0, -0.27211], [-0.10746, 0.0, -0.29525], [-0.05456, 0.0, -0.30943], [-0.0, 0.0, -0.3142], [0.05456, 0.0, -0.30943], [0.10746, 0.0, -0.29525], [0.1571, 0.0, -0.27211], [0.20196, 0.0, -0.24069], [0.24069, 0.0, -0.20196], [0.27211, 0.0, -0.1571], [0.29525, 0.0, -0.10746], [0.30943, 0.0, -0.05456]], "radius": 0.019, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.3142, 0.0, 0.0], "localEnd": [0.3142, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.24, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_hoop_2_18.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_hoop_2_18);
  nodes["hoop-2"] = node_hoop_2_18;
  const mesh_hoop_2_18Geometry = endpoint_hoop_2_18
    ? new THREE.CylinderGeometry(endpoint_hoop_2_18.endRadius, endpoint_hoop_2_18.baseRadius, endpoint_hoop_2_18.length, 16, 6)
    : buildTubeGeometry({"points": [[0.3142, 0.0, 0.0], [0.30943, 0.0, 0.05456], [0.29525, 0.0, 0.10746], [0.27211, 0.0, 0.1571], [0.24069, 0.0, 0.20196], [0.20196, 0.0, 0.24069], [0.1571, 0.0, 0.27211], [0.10746, 0.0, 0.29525], [0.05456, 0.0, 0.30943], [0.0, 0.0, 0.3142], [-0.05456, 0.0, 0.30943], [-0.10746, 0.0, 0.29525], [-0.1571, 0.0, 0.27211], [-0.20196, 0.0, 0.24069], [-0.24069, 0.0, 0.20196], [-0.27211, 0.0, 0.1571], [-0.29525, 0.0, 0.10746], [-0.30943, 0.0, 0.05456], [-0.3142, 0.0, 0.0], [-0.30943, 0.0, -0.05456], [-0.29525, 0.0, -0.10746], [-0.27211, 0.0, -0.1571], [-0.24069, 0.0, -0.20196], [-0.20196, 0.0, -0.24069], [-0.1571, 0.0, -0.27211], [-0.10746, 0.0, -0.29525], [-0.05456, 0.0, -0.30943], [-0.0, 0.0, -0.3142], [0.05456, 0.0, -0.30943], [0.10746, 0.0, -0.29525], [0.1571, 0.0, -0.27211], [0.20196, 0.0, -0.24069], [0.24069, 0.0, -0.20196], [0.27211, 0.0, -0.1571], [0.29525, 0.0, -0.10746], [0.30943, 0.0, -0.05456]], "radius": 0.019, "radialSegments": 10, "closed": true});
  if (!endpoint_hoop_2_18) {
    mesh_hoop_2_18Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_hoop_2_18 = new THREE.Mesh(
    mesh_hoop_2_18Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_hoop_2_18.name = "Horizontal hoop 2";
  if (endpoint_hoop_2_18) {
    mesh_hoop_2_18.position.copy(endpoint_hoop_2_18.midpoint);
    mesh_hoop_2_18.quaternion.copy(endpoint_hoop_2_18.quaternion);
  }
  mesh_hoop_2_18.castShadow = options.castShadow ?? true;
  mesh_hoop_2_18.receiveShadow = options.receiveShadow ?? true;
  mesh_hoop_2_18.userData.sculptComponent = {"id": "hoop-2", "name": "Horizontal hoop 2", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.3142, 0.0, 0.0], [0.30943, 0.0, 0.05456], [0.29525, 0.0, 0.10746], [0.27211, 0.0, 0.1571], [0.24069, 0.0, 0.20196], [0.20196, 0.0, 0.24069], [0.1571, 0.0, 0.27211], [0.10746, 0.0, 0.29525], [0.05456, 0.0, 0.30943], [0.0, 0.0, 0.3142], [-0.05456, 0.0, 0.30943], [-0.10746, 0.0, 0.29525], [-0.1571, 0.0, 0.27211], [-0.20196, 0.0, 0.24069], [-0.24069, 0.0, 0.20196], [-0.27211, 0.0, 0.1571], [-0.29525, 0.0, 0.10746], [-0.30943, 0.0, 0.05456], [-0.3142, 0.0, 0.0], [-0.30943, 0.0, -0.05456], [-0.29525, 0.0, -0.10746], [-0.27211, 0.0, -0.1571], [-0.24069, 0.0, -0.20196], [-0.20196, 0.0, -0.24069], [-0.1571, 0.0, -0.27211], [-0.10746, 0.0, -0.29525], [-0.05456, 0.0, -0.30943], [-0.0, 0.0, -0.3142], [0.05456, 0.0, -0.30943], [0.10746, 0.0, -0.29525], [0.1571, 0.0, -0.27211], [0.20196, 0.0, -0.24069], [0.24069, 0.0, -0.20196], [0.27211, 0.0, -0.1571], [0.29525, 0.0, -0.10746], [0.30943, 0.0, -0.05456]], "radius": 0.019, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.3142, 0.0, 0.0], "localEnd": [0.3142, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.24, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_hoop_2_18.add(mesh_hoop_2_18);
  meshes["hoop-2"] = mesh_hoop_2_18;
  colliders["hoop-2"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["hoop-2"] ??= [];
  destructionGroups["hoop-2"].push(node_hoop_2_18);

  const attachment_hoop_3_19 = {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2762, 0.0, 0.0], "localEnd": [0.2762, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
  const endpoint_hoop_3_19 = makeAttachmentEndpoint(attachment_hoop_3_19);
  const node_hoop_3_19 = new THREE.Group();
  node_hoop_3_19.name = "Horizontal hoop 3__pivot";
  node_hoop_3_19.scale.set(1, 1, 1);
  if (endpoint_hoop_3_19) {
    node_hoop_3_19.position.copy(endpoint_hoop_3_19.start);
    node_hoop_3_19.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_hoop_3_19.position.set(0.0, 0.35, 0.0);
    node_hoop_3_19.rotation.set(0.0, 0.0, 0.0);
  }
  node_hoop_3_19.userData.sculptComponent = {"id": "hoop-3", "name": "Horizontal hoop 3", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.2762, 0.0, 0.0], [0.272, 0.0, 0.04796], [0.25954, 0.0, 0.09447], [0.2392, 0.0, 0.1381], [0.21158, 0.0, 0.17754], [0.17754, 0.0, 0.21158], [0.1381, 0.0, 0.2392], [0.09447, 0.0, 0.25954], [0.04796, 0.0, 0.272], [0.0, 0.0, 0.2762], [-0.04796, 0.0, 0.272], [-0.09447, 0.0, 0.25954], [-0.1381, 0.0, 0.2392], [-0.17754, 0.0, 0.21158], [-0.21158, 0.0, 0.17754], [-0.2392, 0.0, 0.1381], [-0.25954, 0.0, 0.09447], [-0.272, 0.0, 0.04796], [-0.2762, 0.0, 0.0], [-0.272, 0.0, -0.04796], [-0.25954, 0.0, -0.09447], [-0.2392, 0.0, -0.1381], [-0.21158, 0.0, -0.17754], [-0.17754, 0.0, -0.21158], [-0.1381, 0.0, -0.2392], [-0.09447, 0.0, -0.25954], [-0.04796, 0.0, -0.272], [-0.0, 0.0, -0.2762], [0.04796, 0.0, -0.272], [0.09447, 0.0, -0.25954], [0.1381, 0.0, -0.2392], [0.17754, 0.0, -0.21158], [0.21158, 0.0, -0.17754], [0.2392, 0.0, -0.1381], [0.25954, 0.0, -0.09447], [0.272, 0.0, -0.04796]], "radius": 0.019, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2762, 0.0, 0.0], "localEnd": [0.2762, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.35, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_hoop_3_19.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_hoop_3_19);
  nodes["hoop-3"] = node_hoop_3_19;
  const mesh_hoop_3_19Geometry = endpoint_hoop_3_19
    ? new THREE.CylinderGeometry(endpoint_hoop_3_19.endRadius, endpoint_hoop_3_19.baseRadius, endpoint_hoop_3_19.length, 16, 6)
    : buildTubeGeometry({"points": [[0.2762, 0.0, 0.0], [0.272, 0.0, 0.04796], [0.25954, 0.0, 0.09447], [0.2392, 0.0, 0.1381], [0.21158, 0.0, 0.17754], [0.17754, 0.0, 0.21158], [0.1381, 0.0, 0.2392], [0.09447, 0.0, 0.25954], [0.04796, 0.0, 0.272], [0.0, 0.0, 0.2762], [-0.04796, 0.0, 0.272], [-0.09447, 0.0, 0.25954], [-0.1381, 0.0, 0.2392], [-0.17754, 0.0, 0.21158], [-0.21158, 0.0, 0.17754], [-0.2392, 0.0, 0.1381], [-0.25954, 0.0, 0.09447], [-0.272, 0.0, 0.04796], [-0.2762, 0.0, 0.0], [-0.272, 0.0, -0.04796], [-0.25954, 0.0, -0.09447], [-0.2392, 0.0, -0.1381], [-0.21158, 0.0, -0.17754], [-0.17754, 0.0, -0.21158], [-0.1381, 0.0, -0.2392], [-0.09447, 0.0, -0.25954], [-0.04796, 0.0, -0.272], [-0.0, 0.0, -0.2762], [0.04796, 0.0, -0.272], [0.09447, 0.0, -0.25954], [0.1381, 0.0, -0.2392], [0.17754, 0.0, -0.21158], [0.21158, 0.0, -0.17754], [0.2392, 0.0, -0.1381], [0.25954, 0.0, -0.09447], [0.272, 0.0, -0.04796]], "radius": 0.019, "radialSegments": 10, "closed": true});
  if (!endpoint_hoop_3_19) {
    mesh_hoop_3_19Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_hoop_3_19 = new THREE.Mesh(
    mesh_hoop_3_19Geometry,
    materialMap["bamboo-rod"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_hoop_3_19.name = "Horizontal hoop 3";
  if (endpoint_hoop_3_19) {
    mesh_hoop_3_19.position.copy(endpoint_hoop_3_19.midpoint);
    mesh_hoop_3_19.quaternion.copy(endpoint_hoop_3_19.quaternion);
  }
  mesh_hoop_3_19.castShadow = options.castShadow ?? true;
  mesh_hoop_3_19.receiveShadow = options.receiveShadow ?? true;
  mesh_hoop_3_19.userData.sculptComponent = {"id": "hoop-3", "name": "Horizontal hoop 3", "level": "meso", "role": "structure", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.2762, 0.0, 0.0], [0.272, 0.0, 0.04796], [0.25954, 0.0, 0.09447], [0.2392, 0.0, 0.1381], [0.21158, 0.0, 0.17754], [0.17754, 0.0, 0.21158], [0.1381, 0.0, 0.2392], [0.09447, 0.0, 0.25954], [0.04796, 0.0, 0.272], [0.0, 0.0, 0.2762], [-0.04796, 0.0, 0.272], [-0.09447, 0.0, 0.25954], [-0.1381, 0.0, 0.2392], [-0.17754, 0.0, 0.21158], [-0.21158, 0.0, 0.17754], [-0.2392, 0.0, 0.1381], [-0.25954, 0.0, 0.09447], [-0.272, 0.0, 0.04796], [-0.2762, 0.0, 0.0], [-0.272, 0.0, -0.04796], [-0.25954, 0.0, -0.09447], [-0.2392, 0.0, -0.1381], [-0.21158, 0.0, -0.17754], [-0.17754, 0.0, -0.21158], [-0.1381, 0.0, -0.2392], [-0.09447, 0.0, -0.25954], [-0.04796, 0.0, -0.272], [-0.0, 0.0, -0.2762], [0.04796, 0.0, -0.272], [0.09447, 0.0, -0.25954], [0.1381, 0.0, -0.2392], [0.17754, 0.0, -0.21158], [0.21158, 0.0, -0.17754], [0.2392, 0.0, -0.1381], [0.25954, 0.0, -0.09447], [0.272, 0.0, -0.04796]], "radius": 0.019, "radialSegments": 10, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-outer-face", "localStart": [0.2762, 0.0, 0.0], "localEnd": [0.2762, 0.0, 0.0], "contactType": "lashed-outside-ribs", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.35, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "hoop-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bamboo-rod", "materialLayers": ["bamboo-rod"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(242, 164, 60, 1.0)", "secondaryAlbedo": "rgba(201, 118, 31, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-rim.png"}};
  node_hoop_3_19.add(mesh_hoop_3_19);
  meshes["hoop-3"] = mesh_hoop_3_19;
  colliders["hoop-3"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["hoop-3"] ??= [];
  destructionGroups["hoop-3"].push(node_hoop_3_19);

  const attachment_neck_collar_20 = {"parentId": "base-rim", "parentSocket": "rib-tops", "localStart": [0.132, 0.0, 0.0], "localEnd": [0.132, 0.0, 0.0], "contactType": "coil-binding", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
  const endpoint_neck_collar_20 = makeAttachmentEndpoint(attachment_neck_collar_20);
  const node_neck_collar_20 = new THREE.Group();
  node_neck_collar_20.name = "Neck collar coil (lower)__pivot";
  node_neck_collar_20.scale.set(1, 1, 1);
  if (endpoint_neck_collar_20) {
    node_neck_collar_20.position.copy(endpoint_neck_collar_20.start);
    node_neck_collar_20.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_neck_collar_20.position.set(0.0, 0.525, 0.0);
    node_neck_collar_20.rotation.set(0.0, 0.0, 0.0);
  }
  node_neck_collar_20.userData.sculptComponent = {"id": "neck-collar", "name": "Neck collar coil (lower)", "level": "macro", "role": "connector", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.132, 0.0, 0.0], [0.12946, 0.0, 0.02575], [0.12195, 0.0, 0.05051], [0.10975, 0.0, 0.07334], [0.09334, 0.0, 0.09334], [0.07334, 0.0, 0.10975], [0.05051, 0.0, 0.12195], [0.02575, 0.0, 0.12946], [0.0, 0.0, 0.132], [-0.02575, 0.0, 0.12946], [-0.05051, 0.0, 0.12195], [-0.07334, 0.0, 0.10975], [-0.09334, 0.0, 0.09334], [-0.10975, 0.0, 0.07334], [-0.12195, 0.0, 0.05051], [-0.12946, 0.0, 0.02575], [-0.132, 0.0, 0.0], [-0.12946, 0.0, -0.02575], [-0.12195, 0.0, -0.05051], [-0.10975, 0.0, -0.07334], [-0.09334, 0.0, -0.09334], [-0.07334, 0.0, -0.10975], [-0.05051, 0.0, -0.12195], [-0.02575, 0.0, -0.12946], [-0.0, 0.0, -0.132], [0.02575, 0.0, -0.12946], [0.05051, 0.0, -0.12195], [0.07334, 0.0, -0.10975], [0.09334, 0.0, -0.09334], [0.10975, 0.0, -0.07334], [0.12195, 0.0, -0.05051], [0.12946, 0.0, -0.02575]], "radius": 0.025, "radialSegments": 12, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-tops", "localStart": [0.132, 0.0, 0.0], "localEnd": [0.132, 0.0, 0.0], "contactType": "coil-binding", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.525, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "neck-collar", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "coil-grooves", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "cap-ring", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_neck_collar_20.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "neck-collar", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["base-rim"] ?? root).add(node_neck_collar_20);
  nodes["neck-collar"] = node_neck_collar_20;
  const mesh_neck_collar_20Geometry = endpoint_neck_collar_20
    ? new THREE.CylinderGeometry(endpoint_neck_collar_20.endRadius, endpoint_neck_collar_20.baseRadius, endpoint_neck_collar_20.length, 16, 6)
    : buildTubeGeometry({"points": [[0.132, 0.0, 0.0], [0.12946, 0.0, 0.02575], [0.12195, 0.0, 0.05051], [0.10975, 0.0, 0.07334], [0.09334, 0.0, 0.09334], [0.07334, 0.0, 0.10975], [0.05051, 0.0, 0.12195], [0.02575, 0.0, 0.12946], [0.0, 0.0, 0.132], [-0.02575, 0.0, 0.12946], [-0.05051, 0.0, 0.12195], [-0.07334, 0.0, 0.10975], [-0.09334, 0.0, 0.09334], [-0.10975, 0.0, 0.07334], [-0.12195, 0.0, 0.05051], [-0.12946, 0.0, 0.02575], [-0.132, 0.0, 0.0], [-0.12946, 0.0, -0.02575], [-0.12195, 0.0, -0.05051], [-0.10975, 0.0, -0.07334], [-0.09334, 0.0, -0.09334], [-0.07334, 0.0, -0.10975], [-0.05051, 0.0, -0.12195], [-0.02575, 0.0, -0.12946], [-0.0, 0.0, -0.132], [0.02575, 0.0, -0.12946], [0.05051, 0.0, -0.12195], [0.07334, 0.0, -0.10975], [0.09334, 0.0, -0.09334], [0.10975, 0.0, -0.07334], [0.12195, 0.0, -0.05051], [0.12946, 0.0, -0.02575]], "radius": 0.025, "radialSegments": 12, "closed": true});
  if (!endpoint_neck_collar_20) {
    mesh_neck_collar_20Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_neck_collar_20 = new THREE.Mesh(
    mesh_neck_collar_20Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_neck_collar_20.name = "Neck collar coil (lower)";
  if (endpoint_neck_collar_20) {
    mesh_neck_collar_20.position.copy(endpoint_neck_collar_20.midpoint);
    mesh_neck_collar_20.quaternion.copy(endpoint_neck_collar_20.quaternion);
  }
  mesh_neck_collar_20.castShadow = options.castShadow ?? true;
  mesh_neck_collar_20.receiveShadow = options.receiveShadow ?? true;
  mesh_neck_collar_20.userData.sculptComponent = {"id": "neck-collar", "name": "Neck collar coil (lower)", "level": "macro", "role": "connector", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.132, 0.0, 0.0], [0.12946, 0.0, 0.02575], [0.12195, 0.0, 0.05051], [0.10975, 0.0, 0.07334], [0.09334, 0.0, 0.09334], [0.07334, 0.0, 0.10975], [0.05051, 0.0, 0.12195], [0.02575, 0.0, 0.12946], [0.0, 0.0, 0.132], [-0.02575, 0.0, 0.12946], [-0.05051, 0.0, 0.12195], [-0.07334, 0.0, 0.10975], [-0.09334, 0.0, 0.09334], [-0.10975, 0.0, 0.07334], [-0.12195, 0.0, 0.05051], [-0.12946, 0.0, 0.02575], [-0.132, 0.0, 0.0], [-0.12946, 0.0, -0.02575], [-0.12195, 0.0, -0.05051], [-0.10975, 0.0, -0.07334], [-0.09334, 0.0, -0.09334], [-0.07334, 0.0, -0.10975], [-0.05051, 0.0, -0.12195], [-0.02575, 0.0, -0.12946], [-0.0, 0.0, -0.132], [0.02575, 0.0, -0.12946], [0.05051, 0.0, -0.12195], [0.07334, 0.0, -0.10975], [0.09334, 0.0, -0.09334], [0.10975, 0.0, -0.07334], [0.12195, 0.0, -0.05051], [0.12946, 0.0, -0.02575]], "radius": 0.025, "radialSegments": 12, "closed": true}}, "parent": "base-rim", "attachment": {"parentId": "base-rim", "parentSocket": "rib-tops", "localStart": [0.132, 0.0, 0.0], "localEnd": [0.132, 0.0, 0.0], "contactType": "coil-binding", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.525, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "neck-collar", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "coil-grooves", "kind": "geometry-feature", "notes": "see detailInventory"}, {"id": "cap-ring", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_neck_collar_20.add(mesh_neck_collar_20);
  meshes["neck-collar"] = mesh_neck_collar_20;
  colliders["neck-collar"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["neck-collar"] ??= [];
  destructionGroups["neck-collar"].push(node_neck_collar_20);

  const attachment_collar_coil_2_21 = {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.127, 0.0, 0.0], "localEnd": [0.127, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
  const endpoint_collar_coil_2_21 = makeAttachmentEndpoint(attachment_collar_coil_2_21);
  const node_collar_coil_2_21 = new THREE.Group();
  node_collar_coil_2_21.name = "Neck collar coil 2__pivot";
  node_collar_coil_2_21.scale.set(1, 1, 1);
  if (endpoint_collar_coil_2_21) {
    node_collar_coil_2_21.position.copy(endpoint_collar_coil_2_21.start);
    node_collar_coil_2_21.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_collar_coil_2_21.position.set(0.0, 0.04499999999999993, 0.0);
    node_collar_coil_2_21.rotation.set(0.0, 0.0, 0.0);
  }
  node_collar_coil_2_21.userData.sculptComponent = {"id": "collar-coil-2", "name": "Neck collar coil 2", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.127, 0.0, 0.0], [0.12456, 0.0, 0.02478], [0.11733, 0.0, 0.0486], [0.1056, 0.0, 0.07056], [0.0898, 0.0, 0.0898], [0.07056, 0.0, 0.1056], [0.0486, 0.0, 0.11733], [0.02478, 0.0, 0.12456], [0.0, 0.0, 0.127], [-0.02478, 0.0, 0.12456], [-0.0486, 0.0, 0.11733], [-0.07056, 0.0, 0.1056], [-0.0898, 0.0, 0.0898], [-0.1056, 0.0, 0.07056], [-0.11733, 0.0, 0.0486], [-0.12456, 0.0, 0.02478], [-0.127, 0.0, 0.0], [-0.12456, 0.0, -0.02478], [-0.11733, 0.0, -0.0486], [-0.1056, 0.0, -0.07056], [-0.0898, 0.0, -0.0898], [-0.07056, 0.0, -0.1056], [-0.0486, 0.0, -0.11733], [-0.02478, 0.0, -0.12456], [-0.0, 0.0, -0.127], [0.02478, 0.0, -0.12456], [0.0486, 0.0, -0.11733], [0.07056, 0.0, -0.1056], [0.0898, 0.0, -0.0898], [0.1056, 0.0, -0.07056], [0.11733, 0.0, -0.0486], [0.12456, 0.0, -0.02478]], "radius": 0.025, "radialSegments": 12, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.127, 0.0, 0.0], "localEnd": [0.127, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.04499999999999993, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_collar_coil_2_21.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["neck-collar"] ?? root).add(node_collar_coil_2_21);
  nodes["collar-coil-2"] = node_collar_coil_2_21;
  const mesh_collar_coil_2_21Geometry = endpoint_collar_coil_2_21
    ? new THREE.CylinderGeometry(endpoint_collar_coil_2_21.endRadius, endpoint_collar_coil_2_21.baseRadius, endpoint_collar_coil_2_21.length, 16, 6)
    : buildTubeGeometry({"points": [[0.127, 0.0, 0.0], [0.12456, 0.0, 0.02478], [0.11733, 0.0, 0.0486], [0.1056, 0.0, 0.07056], [0.0898, 0.0, 0.0898], [0.07056, 0.0, 0.1056], [0.0486, 0.0, 0.11733], [0.02478, 0.0, 0.12456], [0.0, 0.0, 0.127], [-0.02478, 0.0, 0.12456], [-0.0486, 0.0, 0.11733], [-0.07056, 0.0, 0.1056], [-0.0898, 0.0, 0.0898], [-0.1056, 0.0, 0.07056], [-0.11733, 0.0, 0.0486], [-0.12456, 0.0, 0.02478], [-0.127, 0.0, 0.0], [-0.12456, 0.0, -0.02478], [-0.11733, 0.0, -0.0486], [-0.1056, 0.0, -0.07056], [-0.0898, 0.0, -0.0898], [-0.07056, 0.0, -0.1056], [-0.0486, 0.0, -0.11733], [-0.02478, 0.0, -0.12456], [-0.0, 0.0, -0.127], [0.02478, 0.0, -0.12456], [0.0486, 0.0, -0.11733], [0.07056, 0.0, -0.1056], [0.0898, 0.0, -0.0898], [0.1056, 0.0, -0.07056], [0.11733, 0.0, -0.0486], [0.12456, 0.0, -0.02478]], "radius": 0.025, "radialSegments": 12, "closed": true});
  if (!endpoint_collar_coil_2_21) {
    mesh_collar_coil_2_21Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_collar_coil_2_21 = new THREE.Mesh(
    mesh_collar_coil_2_21Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_collar_coil_2_21.name = "Neck collar coil 2";
  if (endpoint_collar_coil_2_21) {
    mesh_collar_coil_2_21.position.copy(endpoint_collar_coil_2_21.midpoint);
    mesh_collar_coil_2_21.quaternion.copy(endpoint_collar_coil_2_21.quaternion);
  }
  mesh_collar_coil_2_21.castShadow = options.castShadow ?? true;
  mesh_collar_coil_2_21.receiveShadow = options.receiveShadow ?? true;
  mesh_collar_coil_2_21.userData.sculptComponent = {"id": "collar-coil-2", "name": "Neck collar coil 2", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.127, 0.0, 0.0], [0.12456, 0.0, 0.02478], [0.11733, 0.0, 0.0486], [0.1056, 0.0, 0.07056], [0.0898, 0.0, 0.0898], [0.07056, 0.0, 0.1056], [0.0486, 0.0, 0.11733], [0.02478, 0.0, 0.12456], [0.0, 0.0, 0.127], [-0.02478, 0.0, 0.12456], [-0.0486, 0.0, 0.11733], [-0.07056, 0.0, 0.1056], [-0.0898, 0.0, 0.0898], [-0.1056, 0.0, 0.07056], [-0.11733, 0.0, 0.0486], [-0.12456, 0.0, 0.02478], [-0.127, 0.0, 0.0], [-0.12456, 0.0, -0.02478], [-0.11733, 0.0, -0.0486], [-0.1056, 0.0, -0.07056], [-0.0898, 0.0, -0.0898], [-0.07056, 0.0, -0.1056], [-0.0486, 0.0, -0.11733], [-0.02478, 0.0, -0.12456], [-0.0, 0.0, -0.127], [0.02478, 0.0, -0.12456], [0.0486, 0.0, -0.11733], [0.07056, 0.0, -0.1056], [0.0898, 0.0, -0.0898], [0.1056, 0.0, -0.07056], [0.11733, 0.0, -0.0486], [0.12456, 0.0, -0.02478]], "radius": 0.025, "radialSegments": 12, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.127, 0.0, 0.0], "localEnd": [0.127, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.04499999999999993, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-2", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_collar_coil_2_21.add(mesh_collar_coil_2_21);
  meshes["collar-coil-2"] = mesh_collar_coil_2_21;
  colliders["collar-coil-2"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["collar-coil-2"] ??= [];
  destructionGroups["collar-coil-2"].push(node_collar_coil_2_21);

  const attachment_collar_coil_3_22 = {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.117, 0.0, 0.0], "localEnd": [0.117, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
  const endpoint_collar_coil_3_22 = makeAttachmentEndpoint(attachment_collar_coil_3_22);
  const node_collar_coil_3_22 = new THREE.Group();
  node_collar_coil_3_22.name = "Neck collar coil 3__pivot";
  node_collar_coil_3_22.scale.set(1, 1, 1);
  if (endpoint_collar_coil_3_22) {
    node_collar_coil_3_22.position.copy(endpoint_collar_coil_3_22.start);
    node_collar_coil_3_22.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_collar_coil_3_22.position.set(0.0, 0.08799999999999997, 0.0);
    node_collar_coil_3_22.rotation.set(0.0, 0.0, 0.0);
  }
  node_collar_coil_3_22.userData.sculptComponent = {"id": "collar-coil-3", "name": "Neck collar coil 3", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.117, 0.0, 0.0], [0.11475, 0.0, 0.02283], [0.10809, 0.0, 0.04477], [0.09728, 0.0, 0.065], [0.08273, 0.0, 0.08273], [0.065, 0.0, 0.09728], [0.04477, 0.0, 0.10809], [0.02283, 0.0, 0.11475], [0.0, 0.0, 0.117], [-0.02283, 0.0, 0.11475], [-0.04477, 0.0, 0.10809], [-0.065, 0.0, 0.09728], [-0.08273, 0.0, 0.08273], [-0.09728, 0.0, 0.065], [-0.10809, 0.0, 0.04477], [-0.11475, 0.0, 0.02283], [-0.117, 0.0, 0.0], [-0.11475, 0.0, -0.02283], [-0.10809, 0.0, -0.04477], [-0.09728, 0.0, -0.065], [-0.08273, 0.0, -0.08273], [-0.065, 0.0, -0.09728], [-0.04477, 0.0, -0.10809], [-0.02283, 0.0, -0.11475], [-0.0, 0.0, -0.117], [0.02283, 0.0, -0.11475], [0.04477, 0.0, -0.10809], [0.065, 0.0, -0.09728], [0.08273, 0.0, -0.08273], [0.09728, 0.0, -0.065], [0.10809, 0.0, -0.04477], [0.11475, 0.0, -0.02283]], "radius": 0.024, "radialSegments": 12, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.117, 0.0, 0.0], "localEnd": [0.117, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.08799999999999997, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_collar_coil_3_22.userData.actionProfile = {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["neck-collar"] ?? root).add(node_collar_coil_3_22);
  nodes["collar-coil-3"] = node_collar_coil_3_22;
  const mesh_collar_coil_3_22Geometry = endpoint_collar_coil_3_22
    ? new THREE.CylinderGeometry(endpoint_collar_coil_3_22.endRadius, endpoint_collar_coil_3_22.baseRadius, endpoint_collar_coil_3_22.length, 16, 6)
    : buildTubeGeometry({"points": [[0.117, 0.0, 0.0], [0.11475, 0.0, 0.02283], [0.10809, 0.0, 0.04477], [0.09728, 0.0, 0.065], [0.08273, 0.0, 0.08273], [0.065, 0.0, 0.09728], [0.04477, 0.0, 0.10809], [0.02283, 0.0, 0.11475], [0.0, 0.0, 0.117], [-0.02283, 0.0, 0.11475], [-0.04477, 0.0, 0.10809], [-0.065, 0.0, 0.09728], [-0.08273, 0.0, 0.08273], [-0.09728, 0.0, 0.065], [-0.10809, 0.0, 0.04477], [-0.11475, 0.0, 0.02283], [-0.117, 0.0, 0.0], [-0.11475, 0.0, -0.02283], [-0.10809, 0.0, -0.04477], [-0.09728, 0.0, -0.065], [-0.08273, 0.0, -0.08273], [-0.065, 0.0, -0.09728], [-0.04477, 0.0, -0.10809], [-0.02283, 0.0, -0.11475], [-0.0, 0.0, -0.117], [0.02283, 0.0, -0.11475], [0.04477, 0.0, -0.10809], [0.065, 0.0, -0.09728], [0.08273, 0.0, -0.08273], [0.09728, 0.0, -0.065], [0.10809, 0.0, -0.04477], [0.11475, 0.0, -0.02283]], "radius": 0.024, "radialSegments": 12, "closed": true});
  if (!endpoint_collar_coil_3_22) {
    mesh_collar_coil_3_22Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_collar_coil_3_22 = new THREE.Mesh(
    mesh_collar_coil_3_22Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_collar_coil_3_22.name = "Neck collar coil 3";
  if (endpoint_collar_coil_3_22) {
    mesh_collar_coil_3_22.position.copy(endpoint_collar_coil_3_22.midpoint);
    mesh_collar_coil_3_22.quaternion.copy(endpoint_collar_coil_3_22.quaternion);
  }
  mesh_collar_coil_3_22.castShadow = options.castShadow ?? true;
  mesh_collar_coil_3_22.receiveShadow = options.receiveShadow ?? true;
  mesh_collar_coil_3_22.userData.sculptComponent = {"id": "collar-coil-3", "name": "Neck collar coil 3", "level": "meso", "role": "connector", "importance": 0.85, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.117, 0.0, 0.0], [0.11475, 0.0, 0.02283], [0.10809, 0.0, 0.04477], [0.09728, 0.0, 0.065], [0.08273, 0.0, 0.08273], [0.065, 0.0, 0.09728], [0.04477, 0.0, 0.10809], [0.02283, 0.0, 0.11475], [0.0, 0.0, 0.117], [-0.02283, 0.0, 0.11475], [-0.04477, 0.0, 0.10809], [-0.065, 0.0, 0.09728], [-0.08273, 0.0, 0.08273], [-0.09728, 0.0, 0.065], [-0.10809, 0.0, 0.04477], [-0.11475, 0.0, 0.02283], [-0.117, 0.0, 0.0], [-0.11475, 0.0, -0.02283], [-0.10809, 0.0, -0.04477], [-0.09728, 0.0, -0.065], [-0.08273, 0.0, -0.08273], [-0.065, 0.0, -0.09728], [-0.04477, 0.0, -0.10809], [-0.02283, 0.0, -0.11475], [-0.0, 0.0, -0.117], [0.02283, 0.0, -0.11475], [0.04477, 0.0, -0.10809], [0.065, 0.0, -0.09728], [0.08273, 0.0, -0.08273], [0.09728, 0.0, -0.065], [0.10809, 0.0, -0.04477], [0.11475, 0.0, -0.02283]], "radius": 0.024, "radialSegments": 12, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.117, 0.0, 0.0], "localEnd": [0.117, 0.0, 0.0], "contactType": "stacked-coil", "overlap": 0.006, "embedDepth": 0.0, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.08799999999999997, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "static-part", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "collar-coil-3", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_collar_coil_3_22.add(mesh_collar_coil_3_22);
  meshes["collar-coil-3"] = mesh_collar_coil_3_22;
  colliders["collar-coil-3"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["collar-coil-3"] ??= [];
  destructionGroups["collar-coil-3"].push(node_collar_coil_3_22);

  const attachment_loop_handle_23 = {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.08, 0.0, 0.0], "localEnd": [0.08, 0.0, 0.0], "contactType": "embed", "overlap": 0.006, "embedDepth": 0.006, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."};
  const endpoint_loop_handle_23 = makeAttachmentEndpoint(attachment_loop_handle_23);
  const node_loop_handle_23 = new THREE.Group();
  node_loop_handle_23.name = "Top loop handle__pivot";
  node_loop_handle_23.scale.set(1, 1, 1);
  if (endpoint_loop_handle_23) {
    node_loop_handle_23.position.copy(endpoint_loop_handle_23.start);
    node_loop_handle_23.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_loop_handle_23.position.set(0.0, 0.18999999999999995, 0.0);
    node_loop_handle_23.rotation.set(0.0, 0.0, 0.0);
  }
  node_loop_handle_23.userData.sculptComponent = {"id": "loop-handle", "name": "Top loop handle", "level": "macro", "role": "handle", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.08, 0.0, 0.0], [0.07846, 0.01561, 0.0], [0.07391, 0.03061, 0.0], [0.06652, 0.04445, 0.0], [0.05657, 0.05657, 0.0], [0.04445, 0.06652, 0.0], [0.03061, 0.07391, 0.0], [0.01561, 0.07846, 0.0], [0.0, 0.08, 0.0], [-0.01561, 0.07846, 0.0], [-0.03061, 0.07391, 0.0], [-0.04445, 0.06652, 0.0], [-0.05657, 0.05657, 0.0], [-0.06652, 0.04445, 0.0], [-0.07391, 0.03061, 0.0], [-0.07846, 0.01561, 0.0], [-0.08, 0.0, 0.0], [-0.07846, -0.01561, 0.0], [-0.07391, -0.03061, 0.0], [-0.06652, -0.04445, 0.0], [-0.05657, -0.05657, 0.0], [-0.04445, -0.06652, 0.0], [-0.03061, -0.07391, 0.0], [-0.01561, -0.07846, 0.0], [-0.0, -0.08, 0.0], [0.01561, -0.07846, 0.0], [0.03061, -0.07391, 0.0], [0.04445, -0.06652, 0.0], [0.05657, -0.05657, 0.0], [0.06652, -0.04445, 0.0], [0.07391, -0.03061, 0.0], [0.07846, -0.01561, 0.0]], "radius": 0.027, "radialSegments": 12, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.08, 0.0, 0.0], "localEnd": [0.08, 0.0, 0.0], "contactType": "embed", "overlap": 0.006, "embedDepth": 0.006, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.18999999999999995, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "grip", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "hand-grip", "localPosition": [0, 0.08, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "loop-handle", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "grip-loop", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_loop_handle_23.userData.actionProfile = {"animationRole": "grip", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "hand-grip", "localPosition": [0, 0.08, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "loop-handle", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["neck-collar"] ?? root).add(node_loop_handle_23);
  nodes["loop-handle"] = node_loop_handle_23;
  const mesh_loop_handle_23Geometry = endpoint_loop_handle_23
    ? new THREE.CylinderGeometry(endpoint_loop_handle_23.endRadius, endpoint_loop_handle_23.baseRadius, endpoint_loop_handle_23.length, 16, 6)
    : buildTubeGeometry({"points": [[0.08, 0.0, 0.0], [0.07846, 0.01561, 0.0], [0.07391, 0.03061, 0.0], [0.06652, 0.04445, 0.0], [0.05657, 0.05657, 0.0], [0.04445, 0.06652, 0.0], [0.03061, 0.07391, 0.0], [0.01561, 0.07846, 0.0], [0.0, 0.08, 0.0], [-0.01561, 0.07846, 0.0], [-0.03061, 0.07391, 0.0], [-0.04445, 0.06652, 0.0], [-0.05657, 0.05657, 0.0], [-0.06652, 0.04445, 0.0], [-0.07391, 0.03061, 0.0], [-0.07846, 0.01561, 0.0], [-0.08, 0.0, 0.0], [-0.07846, -0.01561, 0.0], [-0.07391, -0.03061, 0.0], [-0.06652, -0.04445, 0.0], [-0.05657, -0.05657, 0.0], [-0.04445, -0.06652, 0.0], [-0.03061, -0.07391, 0.0], [-0.01561, -0.07846, 0.0], [-0.0, -0.08, 0.0], [0.01561, -0.07846, 0.0], [0.03061, -0.07391, 0.0], [0.04445, -0.06652, 0.0], [0.05657, -0.05657, 0.0], [0.06652, -0.04445, 0.0], [0.07391, -0.03061, 0.0], [0.07846, -0.01561, 0.0]], "radius": 0.027, "radialSegments": 12, "closed": true});
  if (!endpoint_loop_handle_23) {
    mesh_loop_handle_23Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_loop_handle_23 = new THREE.Mesh(
    mesh_loop_handle_23Geometry,
    materialMap["rattan-coil"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_loop_handle_23.name = "Top loop handle";
  if (endpoint_loop_handle_23) {
    mesh_loop_handle_23.position.copy(endpoint_loop_handle_23.midpoint);
    mesh_loop_handle_23.quaternion.copy(endpoint_loop_handle_23.quaternion);
  }
  mesh_loop_handle_23.castShadow = options.castShadow ?? true;
  mesh_loop_handle_23.receiveShadow = options.receiveShadow ?? true;
  mesh_loop_handle_23.userData.sculptComponent = {"id": "loop-handle", "name": "Top loop handle", "level": "macro", "role": "handle", "importance": 1.0, "confidence": 0.8, "primitive": "tube", "topologyClass": "assembled-solid", "topologyRationale": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "geometryDescriptor": {"topologyIntent": "Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.", "edgeTreatment": {"type": "none", "bevelRadius": 0.0, "segments": 1}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry", "tubePath": {"points": [[0.08, 0.0, 0.0], [0.07846, 0.01561, 0.0], [0.07391, 0.03061, 0.0], [0.06652, 0.04445, 0.0], [0.05657, 0.05657, 0.0], [0.04445, 0.06652, 0.0], [0.03061, 0.07391, 0.0], [0.01561, 0.07846, 0.0], [0.0, 0.08, 0.0], [-0.01561, 0.07846, 0.0], [-0.03061, 0.07391, 0.0], [-0.04445, 0.06652, 0.0], [-0.05657, 0.05657, 0.0], [-0.06652, 0.04445, 0.0], [-0.07391, 0.03061, 0.0], [-0.07846, 0.01561, 0.0], [-0.08, 0.0, 0.0], [-0.07846, -0.01561, 0.0], [-0.07391, -0.03061, 0.0], [-0.06652, -0.04445, 0.0], [-0.05657, -0.05657, 0.0], [-0.04445, -0.06652, 0.0], [-0.03061, -0.07391, 0.0], [-0.01561, -0.07846, 0.0], [-0.0, -0.08, 0.0], [0.01561, -0.07846, 0.0], [0.03061, -0.07391, 0.0], [0.04445, -0.06652, 0.0], [0.05657, -0.05657, 0.0], [0.06652, -0.04445, 0.0], [0.07391, -0.03061, 0.0], [0.07846, -0.01561, 0.0]], "radius": 0.027, "radialSegments": 12, "closed": true}}, "parent": "neck-collar", "attachment": {"parentId": "neck-collar", "parentSocket": "collar-top", "localStart": [0.08, 0.0, 0.0], "localEnd": [0.08, 0.0, 0.0], "contactType": "embed", "overlap": 0.006, "embedDepth": 0.006, "gapTolerance": 0.004, "evidenceRefs": ["ref/nom_front.png"], "notes": "Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the generator keeps the curved tubePath instead of substituting a straight endpoint cylinder."}, "dimensions": {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}, "transform": {"position": [0, 0.18999999999999995, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "grip", "pivot": {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [{"id": "hand-grip", "localPosition": [0, 0.08, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}], "collider": {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "loop-handle", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rattan-coil", "materialLayers": ["rattan-coil"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "grip-loop", "kind": "geometry-feature", "notes": "see detailInventory"}], "surfaceDetail": {"macroRoughness": 0.0, "microRoughness": 0.0, "bumpAmplitude": 0.0, "normalPattern": "", "displacementPattern": "", "occlusionPattern": "", "edgeWearPattern": "", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 148, 52, 1.0)", "secondaryAlbedo": "rgba(184, 106, 30, 1.0)", "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": "material-evidence/crop-collar.png"}};
  node_loop_handle_23.add(mesh_loop_handle_23);
  meshes["loop-handle"] = mesh_loop_handle_23;
  colliders["loop-handle"] = {"type": "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": false, "notes": "One cylinder proxy on the rim covers the open cage."};
  destructionGroups["loop-handle"] ??= [];
  destructionGroups["loop-handle"].push(node_loop_handle_23);
  const socket_loop_handle_hand_grip_0 = new THREE.Object3D();
  socket_loop_handle_hand_grip_0.name = "hand-grip";
  socket_loop_handle_hand_grip_0.position.set(0.0, 0.08, 0.0);
  socket_loop_handle_hand_grip_0.rotation.set(0, 0, 0);
  socket_loop_handle_hand_grip_0.userData.socket = {"id": "hand-grip", "localPosition": [0, 0.08, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"};
  node_loop_handle_23.add(socket_loop_handle_hand_grip_0);
  sockets["loop-handle:hand-grip"] = socket_loop_handle_hand_grip_0;

  // repetition system: lashing-hoop-1 (InstancedMesh, radial, count=16, level=micro)
  {
    const parent = nodes["hoop-1"] ?? root;
    const geo = new THREE.SphereGeometry(0.5, 32, 20);
    const mat = materialMap["rattan-lashing"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.056, 0.056, 0.05];
    const axis = new THREE.Vector3(0.0, 1.0, 0.0).normalize();
    const radius = 0.6550666666666667;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 16);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 16; i++) {
      const ang = ((0.0) + (i * 360) / 16) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "lashing-hoop-1";
    parent.add(cluster);
  }

  // repetition system: lashing-hoop-2 (InstancedMesh, radial, count=16, level=micro)
  {
    const parent = nodes["hoop-2"] ?? root;
    const geo = new THREE.SphereGeometry(0.5, 32, 20);
    const mat = materialMap["rattan-lashing"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.056, 0.056, 0.05];
    const axis = new THREE.Vector3(0.0, 1.0, 0.0).normalize();
    const radius = 0.6284;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 16);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 16; i++) {
      const ang = ((0.0) + (i * 360) / 16) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "lashing-hoop-2";
    parent.add(cluster);
  }

  // repetition system: lashing-hoop-3 (InstancedMesh, radial, count=16, level=micro)
  {
    const parent = nodes["hoop-3"] ?? root;
    const geo = new THREE.SphereGeometry(0.5, 32, 20);
    const mat = materialMap["rattan-lashing"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.056, 0.056, 0.05];
    const axis = new THREE.Vector3(0.0, 1.0, 0.0).normalize();
    const radius = 0.5524;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 16);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 16; i++) {
      const ang = ((0.0) + (i * 360) / 16) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "lashing-hoop-3";
    parent.add(cluster);
  }

  // repetition system: rim-wraps (InstancedMesh, radial, count=16, level=micro)
  {
    const parent = nodes["base-rim"] ?? root;
    const geo = new THREE.SphereGeometry(0.5, 32, 20);
    const mat = materialMap["rattan-lashing"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.074, 0.074, 0.05];
    const axis = new THREE.Vector3(0.0, 1.0, 0.0).normalize();
    const radius = 0.66;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 16);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 16; i++) {
      const ang = ((11.25) + (i * 360) / 16) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "rim-wraps";
    parent.add(cluster);
  }

  root.userData.sculptRuntime = { nodes, meshes, sockets, colliders, destructionGroups }                                 ;
  root.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  root.userData.actionReadiness = {
    note: 'Use root.userData.sculptRuntime.nodes for transforms, sockets for attachments, colliders for physics proxies, and destructionGroups for breakable sets.',
  };
  return root;
}

export function createNomTreCartoonLookDevLights(
  mode                                      = 'neutral',
)              {
  const lights = new THREE.Group();
  lights.name = "Nom Tre Cartoon look-dev lights";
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
  lights.userData.lightingFromPhoto = [{"id": "key", "type": "directional", "direction": [-0.5, 0.8, 0.6], "intensity": 2.4, "color": "#FFF4E2", "notes": "soft key from upper front-left"}, {"id": "fill", "type": "hemisphere", "sky": "#FFF8EE", "ground": "#E8D9C0", "intensity": 1.0, "notes": "warm cream studio fill"}, {"id": "rim", "type": "directional", "direction": [0.6, 0.5, -0.7], "intensity": 0.8, "notes": "back rim separating rods from background"}, {"id": "tone", "toneMapping": "ACES filmic", "exposure": 1.0, "notes": "exposure and tone mapping for the soft render look"}, {"id": "ground", "notes": "soft contact shadow / ground shadow under the rim, ambient occlusion at crossings"}];
  lights.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  return lights;
}

// PBR materials (clearcoat/iridescence/transmission/anisotropy) need an environment
// map to visually behave as intended — call this once per renderer and assign the
// result to scene.environment before rendering. No external HDR asset required.
export function createNomTreCartoonEnvironment(renderer                     )                {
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
export function frameNomTreCartoonCamera(
  camera                         ,
  object                ,
  options                                                                  = {},
)       {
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
export function createNomTreCartoonPresentationComposer(
  renderer                     ,
  scene             ,
  camera              ,
  options                                                                                                      = {},
)                 {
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

export function configureNomTreCartoonRenderer(renderer                     )       {
  // Load-bearing for view-dependent finishes (anodized / Doppler): without ACES + sRGB
  // the environment reflection reads flat/washed instead of a believable metal response.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

export function createNomTreCartoonInspectControls(
  camera              ,
  domElement             ,
)                {
  // View-dependent finishes only read correctly once the user orbits — their color
  // comes from the environment reflection, not albedo, so free rotation matters here.
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.minDistance = 1.0;
  controls.maxDistance = 8.0;
  controls.autoRotate = false;
  return controls;
}
