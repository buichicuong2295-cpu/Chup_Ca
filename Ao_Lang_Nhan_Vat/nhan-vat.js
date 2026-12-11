import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { cloneModel, createHunt } from './san-ca.js?v=khoi-phuc-ca-3d';

const pond = window.chupCaPond;
const view = document.querySelector('#pond-character');
const status = document.querySelector('#character-status');
const choices = [...document.querySelectorAll('[data-character-choice]')];
const moveToggle = document.querySelector('#character-move');
const runToggle = document.querySelector('#character-run');
const bunToggle = document.querySelector('#character-bun');
const animationMenu = document.querySelector('#character-animation');
const playButton = document.querySelector('#play-animation');
const animationStatus = document.querySelector('#animation-status');
const pondActions = [...document.querySelectorAll('[data-character-action]')];
const styles = {
  nam: { name: 'Nam', speed: 1.38, tempo: 1.28, runSpeed: 2.48, runTempo: 1.04 },
  nu: { name: 'Nữ', speed: 1.24, tempo: 1.20, runSpeed: 2.23, runTempo: 1.06 },
  nu_toc_bui: { name: 'Nữ tóc búi', speed: 1.24, tempo: 1.20, runSpeed: 2.23, runTempo: 1.06 },
  ong: { name: 'Ông già', speed: 1.03, tempo: 1.14, runSpeed: 1.85, runTempo: 1.00, slamRecoveryLead: .15 },
};
const locomotion = new Set(['Idle', 'Walk', 'Run']);
const pairs = {
  Kiss: { gap: .90 },
  HighFive: { gap: .69, side: .42, reply: 'HighFive' },
  Hug: { gap: .67, reply: 'Hug' },
  GiveFlower: { gap: .82 },
};
const waterEvents = {
  searchBubbles: 'scout', kickSplash: 'run', landingSplash: 'splash',
};
const badgeEvents = { heart: '♥', highFive: '✦', like: '👍', dizzyStars: '★' };
const characterType = id => id === 'nu_toc_bui' ? 'nu' : id;
const playerFocusLayer = 1;
const pondDepthScale = 1.3;

function getTrap(lookup) {
  const object = lookup('Nom_Tre') ?? lookup('Nom_Tre.001');
  if (!object) return;
  object.updateWorldMatrix(true, true);
  const localSpace = object.matrixWorld.clone().invert();
  const bounds = new THREE.Box3();
  object.traverse(part => {
    if (!part.isMesh) return;
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    const toLocal = new THREE.Matrix4().multiplyMatrices(localSpace, part.matrixWorld);
    bounds.union(part.geometry.boundingBox.clone().applyMatrix4(toLocal));
  });
  if (bounds.isEmpty()) return;
  const mouth = bounds.getCenter(new THREE.Vector3());
  mouth.y = bounds.min.y;
  return { object, mouth, restScale: object.scale.clone() };
}

loadManifest().then(start).catch(error => {
  console.error(error);
  status.textContent = 'Trình duyệt chưa mở được lớp nhân vật 3D.';
});

async function loadManifest() {
  const response = await fetch(new URL('./models/actions-manifest.json', import.meta.url));
  if (!response.ok) throw new Error('Không tải được danh sách hoạt ảnh.');
  return response.json();
}

function start(manifest) {
  const renderer = new THREE.WebGLRenderer({ canvas: view, alpha: true, antialias: true });
  renderer.setClearColor(0, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, pond.width / pond.height, .15, 140);
  camera.position.set(0, pond.distance * Math.sin(pond.tilt), pond.distance * Math.cos(pond.tilt));
  camera.lookAt(0, 0, 0);
  const center = pond.project(0, 0);
  const atX = pond.project(1, 0);
  const atZ = pond.project(0, 0, 1);
  const focalX = (atX.x - center.x) * pond.distance;
  const focalY = (center.y - atZ.y) * (pond.distance - Math.sin(pond.tilt)) / Math.cos(pond.tilt);
  const projection = camera.projectionMatrix.elements;
  projection[0] = 2 * focalX / pond.width;
  projection[5] = 2 * focalY / pond.height;
  projection[8] = 1 - 2 * center.x / pond.width;
  projection[9] = 2 * center.y / pond.height - 1;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

  const sky = new THREE.HemisphereLight(0xfff2d8, 0x7ba991, 2.05);
  const sun = new THREE.DirectionalLight(0xffebc5, 2.2);
  sun.position.set(-3, 8, 5);
  scene.add(sky, sun);
  sky.layers.enable(playerFocusLayer);
  sun.layers.enable(playerFocusLayer);
  const playerFocus = createPlayerFocus(renderer);
  const root = new THREE.Group();
  const character = new THREE.Group();
  character.rotation.y = -.38;
  character.scale.setScalar(1.65);
  root.add(makeShadow(), character);
  scene.add(root);
  const immersion = createImmersionMaterials();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const waterOffset = (x, y) => -pondDepthScale * (.090 + .088 * pond.depthAt(x, y));

  const loader = new GLTFLoader();
  const cache = new Map();
  const manualModels = new Map();
  const huntButton = document.querySelector('#hunt-toggle');
  const huntScore = document.querySelector('#hunt-score');
  const fishSize = document.querySelector('#hunt-fish-size');
  let hunt;
  let hunting = false;
  const position = { x: -.30, y: -1.45 };
  const destination = { ...position };
  const arrivalRadius = .018;
  const slamImpactFrame = manifest.frames.SlamTrap.find(([, type]) => type === 'trapImpact')[0];
  const { radius: captureRadius, trapScale } = manifest.capturePreview;
  const fullSlamFrames = 23;
  const sharedSlamRecovery = (fullSlamFrames - slamImpactFrame) / manifest.fps;
  let current;
  let focusedObject;
  let requested;
  let running = false;
  let useBun = true;
  let speed = 0;
  let slamOnArrival = false;
  const stepPosition = new THREE.Vector3();
  let lastTime;
  let simulationTime = 0;
  let nextSlamAt = 0;
  let actionPreview;
  let companion;
  let previewRequest = 0;
  const badges = [];
  const badgeTextures = new Map();

  for (const [id, label] of Object.entries(manifest.labels)) {
    animationMenu.add(new Option(label, id, id === 'SlamTrap', id === 'SlamTrap'));
  }

  function loadTemplate(id) {
    if (!cache.has(id)) {
      const file = new URL('./models/' + id + '.glb', import.meta.url);
      const promise = loader.loadAsync(file.href).catch(error => {
        cache.delete(id);
        throw error;
      });
      cache.set(id, promise);
    }
    return cache.get(id);
  }

  async function loadModel(id) {
    const template = await loadTemplate(id);
    if (!manualModels.has(id)) manualModels.set(id, cloneModel(template));
    return manualModels.get(id);
  }

  function showSelectedCharacter() {
    if (!current) return;
    const { id, object } = current;
    const player = hunting ? hunt.selectPlayer(id) : null;
    const nextFocus = player?.object ?? object;
    if (focusedObject !== nextFocus) {
      focusedObject?.traverse(part => part.layers.disable(playerFocusLayer));
      nextFocus.traverse(part => {
        if (part.isMesh) part.layers.enable(playerFocusLayer);
      });
      focusedObject = nextFocus;
    }
    const name = styles[id].name;
    status.textContent = player ? 'Bạn · ' + player.name + ' · ' + name
      : id === 'ong' ? 'Ông già đi tiếp sớm 0,15 giây sau khi úp nơm.' : name + ' đã vào ao.';
  }

  async function select(id) {
    if (requested === id) return;
    requested = id;
    slamOnArrival = false;
    previewRequest++;
    const name = styles[id].name;
    for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset.characterChoice === characterType(id)));
    bunToggle.hidden = characterType(id) !== 'nu';
    bunToggle.setAttribute('aria-pressed', String(id === 'nu_toc_bui'));
    status.textContent = 'Đang tải ' + name + '…';
    try {
      const model = await loadModel(id);
      if (requested !== id) return;
      const clips = Object.fromEntries(model.animations.map(clip => [clip.name, clip]));
      if (Object.keys(manifest.labels).some(name => !clips[name])) throw new Error('Thiếu hoạt ảnh trong GLB');
      if (current) {
        cancelPreview();
        current.mixer.stopAllAction();
        character.remove(current.object);
      }
      current = setupActor(id, model);
      character.add(model.scene);
      playButton.disabled = false;
      for (const button of pondActions) button.disabled = false;
      animationStatus.textContent = '';
      view.dataset.character = id;
      view.dataset.motion = 'Idle';
      showSelectedCharacter();
    } catch (error) {
      if (requested !== id) return;
      requested = undefined;
      for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset.characterChoice === characterType(current?.id)));
      bunToggle.hidden = characterType(current?.id) !== 'nu';
      bunToggle.setAttribute('aria-pressed', String(current?.id === 'nu_toc_bui'));
      status.textContent = 'Chưa tải được ' + name + '. Chọn lại để thử.';
      console.error(error);
    }
  }

  function setupActor(id, model) {
    immersion.apply(model.scene);
    const mixer = new THREE.AnimationMixer(model.scene);
    const actions = {};
    for (const clip of model.animations) {
      const action = mixer.clipAction(clip);
      if (!locomotion.has(clip.name)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      actions[clip.name] = action;
    }
    const lookup = name => model.scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name));
    const props = new Map();
    for (const [name] of Object.values(manifest.visibility)) {
      const prop = lookup(name);
      if (prop) {
        prop.visible = false;
        props.set(name, prop);
      }
    }
    actions.Idle.play();
    return { id, object: model.scene, mixer, actions, lookup, props, motion:'Idle',
      feet:['Foot.R','Foot.L'].map(lookup), trap: getTrap(lookup) };
  }

  function setDestination(point, {preview = false, slam = false} = {}) {
    if (hunting) return;
    if (!preview && !moveToggle.checked) return;
    const bank = pond.boundary(point.x, point.y, .65);
    const distance = Math.max(bank.distance, 0);
    const x = point.x - distance * bank.nx;
    const y = point.y - distance * bank.ny;
    if (actionPreview?.onArrival && actionPreview.nextEvent === 0
      && Math.hypot(x - position.x, y - position.y) > arrivalRadius) {
      cancelPreview();
      animationStatus.textContent = '';
    }
    destination.x = x;
    destination.y = y;
    slamOnArrival = slam;
  }

  function crossFade(actor, name, duration = .18) {
    const old = actor.actions[actor.motion];
    const next = actor.actions[name];
    next.reset().setEffectiveWeight(1).setEffectiveTimeScale(1).play();
    if (old !== next) next.crossFadeFrom(old, duration, false);
    actor.motion = name;
    return next;
  }

  function removeCompanion() {
    if (!companion) return;
    companion.actor.mixer.stopAllAction();
    companion.pivot.remove(companion.actor.object);
    scene.remove(companion.pivot);
    companion = undefined;
  }

  function cancelPreview() {
    if (actionPreview) {
      if (actionPreview.name === 'SlamTrap' && current.trap) {
        current.trap.object.scale.copy(current.trap.restScale);
      }
      for (const item of current.props.values()) item.visible = false;
      crossFade(current, 'Idle');
      view.dataset.motion = 'Idle';
      actionPreview = undefined;
    }
    removeCompanion();
  }

  function beginPreview(name, {fromChain = false, onArrival = false} = {}) {
    if (!fromChain) Object.assign(destination, position);
    speed = 0;
    for (const item of current.props.values()) item.visible = false;
    const action = crossFade(current, name, fromChain ? .08 : .14);
    actionPreview = {name, action, nextEvent:0, onArrival};
    view.dataset.motion = name;
    animationStatus.textContent = 'Đang diễn ' + manifest.labels[name] + '.';
  }

  async function playAction(name) {
    if (!current || requested !== current.id) return;
    const recovering = actionPreview?.name === 'SlamTrap';
    if (recovering && !locomotion.has(name)) return;
    if (name === 'SlamTrap' && simulationTime < nextSlamAt) {
      animationStatus.textContent = 'Nơm đang hồi.';
      return;
    }
    slamOnArrival = false;
    const request = ++previewRequest;
    if (locomotion.has(name)) {
      if (!recovering) cancelPreview();
      if (name === 'Idle') {
        Object.assign(destination, position);
        if (!recovering) view.dataset.motion = 'Idle';
      } else {
        running = name === 'Run';
        runToggle.setAttribute('aria-pressed', String(running));
        setDestination({x:position.x + (position.x > 0 ? -1.70 : 1.70), y:position.y - .34}, {preview: true});
      }
      animationStatus.textContent = (name === 'Idle' ? 'Đã diễn ' : 'Đang thử ') + manifest.labels[name] + '.';
      return;
    }
    cancelPreview();
    const pair = pairs[name];
    if (pair) {
      const id = ['nam','nu','ong'].find(id => id !== characterType(current.id));
      try {
        const model = await loadModel(id);
        if (request !== previewRequest) return;
        const actor = setupActor(id, model);
        const side = pair.side ?? 0;
        const partnerAt = yaw => [
          position.x + pair.gap * Math.sin(yaw) + side * Math.cos(yaw),
          position.y - pair.gap * Math.cos(yaw) + side * Math.sin(yaw),
        ];
        let yaw = position.y > -4.6 ? -.74 : -2.29;
        if (pond.boundary(...partnerAt(yaw), .28).distance > 0) yaw = Math.atan2(-position.x, position.y);
        character.rotation.y = yaw;
        const [x,y] = partnerAt(yaw);
        const pivot = new THREE.Group();
        pivot.position.set(x,waterOffset(x, y),-y);
        pivot.scale.copy(character.scale);
        pivot.rotation.y = yaw + Math.PI;
        pivot.add(actor.object);
        scene.add(pivot);
        if (pair.reply) crossFade(actor, pair.reply);
        companion = {actor, pivot};
      } catch (error) {
        if (request !== previewRequest) return;
        console.warn('Bạn diễn chưa tải xong.', error);
      }
    }
    if (!pair && name !== 'KnockBack' && name !== 'Dizzy') character.rotation.y = name === 'Kick' ? .83 : -.63;
    beginPreview(name);
  }

  function badge(symbol, from, stars) {
    if (!badgeTextures.has(symbol)) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      const context = canvas.getContext('2d');
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.font = 'bold 98px Segoe UI Emoji, sans-serif';
      context.lineWidth = 6;
      context.strokeStyle = '#fff1ce';
      context.fillStyle = symbol === '♥' ? '#f26683' : '#ffc24e';
      context.strokeText(symbol,64,68);
      context.fillText(symbol,64,68);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      badgeTextures.set(symbol,texture);
    }
    for (let i=0; i<(stars ? 3 : 1); i++) {
      const label = new THREE.Sprite(new THREE.SpriteMaterial({
        map:badgeTextures.get(symbol), transparent:true, depthTest:false, depthWrite:false,
      }));
      label.renderOrder = 5;
      label.scale.setScalar(stars ? .20 : .34);
      label.position.copy(from);
      scene.add(label);
      badges.push({label,start:from.clone(),age:0,index:i,stars});
    }
  }

  function updateBadges(dt) {
    for (let i=badges.length-1; i>=0; i--) {
      const item = badges[i];
      item.age += dt;
      const life = item.stars ? 1.15 : .78;
      if (item.age >= life) {
        scene.remove(item.label);
        item.label.material.dispose();
        badges.splice(i,1);
        continue;
      }
      const phase = item.age/life;
      item.label.position.copy(item.start);
      if (item.stars) {
        const angle = item.age*5 + item.index*Math.PI*2/3;
        item.label.position.x += Math.cos(angle)*.26;
        item.label.position.z += Math.sin(angle)*.16;
      }
      item.label.position.y += .24 + phase * (item.stars ? .15 : .50);
      item.label.material.opacity = Math.min(1, Math.min(phase*8, (1-phase)*3));
    }
  }

  function advancePreview(dt) {
    const playback = actionPreview;
    current.mixer.update(dt);
    companion?.actor.mixer.update(dt);
    const playbackFrame = playback.action.time*manifest.fps;
    const trap = current.trap;
    if (playback.name === 'SlamTrap' && trap) {
      const swell = THREE.MathUtils.smoothstep(playbackFrame, slamImpactFrame - 4, slamImpactFrame);
      const settle = THREE.MathUtils.smoothstep(playbackFrame, slamImpactFrame + 1, slamImpactFrame + 8);
      trap.object.scale.copy(trap.restScale).multiplyScalar(1 + (trapScale - 1) * swell * (1 - settle));
    }
    const events = manifest.frames[playback.name] ?? [];
    while (playback.nextEvent < events.length && playbackFrame + .0001 >= events[playback.nextEvent][0]) {
      const [,type,anchor] = events[playback.nextEvent++];
      const socket = current.lookup(anchor) ?? root;
      if (type === 'trapImpact') {
        nextSlamAt = simulationTime + sharedSlamRecovery;
        if (trap) trap.object.localToWorld(stepPosition.copy(trap.mouth));
        else socket.getWorldPosition(stepPosition);
        pond.trapImpact({ x:stepPosition.x, y:-stepPosition.z }, captureRadius);
      } else {
        socket.getWorldPosition(stepPosition);
      }
      if (waterEvents[type]) {
        const point = {x:stepPosition.x,y:-stepPosition.z};
        if (type === 'kickSplash') pond.step(point,true,character.rotation.y-Math.PI/2);
        else pond.effect(waterEvents[type],point);
      }
      if (badgeEvents[type]) badge(badgeEvents[type],stepPosition,type === 'dizzyStars');
    }
    const visibility = manifest.visibility[playback.name];
    if (visibility) {
      const [prop,lo,hi] = visibility;
      const obj = current.props.get(prop);
      if (obj) obj.visible = playbackFrame >= lo && playbackFrame <= hi;
    }
    const duration = playback.action.getClip().duration;
    const continueMoving = playback.name === 'SlamTrap'
      && Math.hypot(destination.x - position.x, destination.y - position.y) > arrivalRadius;
    const recoveryLead = styles[current.id].slamRecoveryLead ?? 0;
    const canMoveEarly = continueMoving && recoveryLead > 0
      && playbackFrame >= slamImpactFrame
      && playback.action.time + .0001 >= duration - recoveryLead;
    if (canMoveEarly || playback.action.time + .0001 >= duration) {
      const next = manifest.after[playback.name];
      if (next) beginPreview(next, {fromChain: true});
      else {
        if (continueMoving) actionPreview = undefined;
        else cancelPreview();
        animationStatus.textContent = 'Đã diễn ' + manifest.labels[playback.name] + '.';
      }
    }
  }

  function animate(time) {
    const dt = lastTime === undefined ? 0 : Math.min(.05, (time - lastTime) / 1000);
    lastTime = time;
    simulationTime += dt;
    immersion.time.value = reducedMotion.matches ? 0 : (time / 1000) % 60;
    if (hunting) {
      hunt.update(time / 1000);
      playerFocus.render(scene, camera);
      return;
    }
    if (actionPreview) {
      advancePreview(dt);
    } else if (current) {
      const dx = destination.x - position.x;
      const dy = destination.y - position.y;
      const remaining = Math.hypot(dx, dy);
      const moving = remaining > arrivalRadius;
      const motion = moving ? (running ? 'Run' : 'Walk') : 'Idle';
      const changed = motion !== current.motion;
      const style = styles[current.id];
      const action = current.actions[motion];
      const traveled = current.motion === 'Walk' || current.motion === 'Run';
      const starting = moving && !traveled;
      if (changed) {
        const previous = current.actions[current.motion];
        const phase = moving && traveled ? previous.time / previous.getClip().duration : 0;
        const tempo = motion === 'Run' ? style.runTempo : motion === 'Walk' ? style.tempo : 1;
        action.reset().setEffectiveWeight(1).setEffectiveTimeScale(tempo);
        action.time = phase * action.getClip().duration;
        action.play().crossFadeFrom(previous, .17, false);
        current.motion = motion;
        view.dataset.motion = motion;
      }
      if (moving) {
        const targetSpeed = motion === 'Run' ? style.runSpeed : style.speed;
        speed += (targetSpeed - speed) * (1 - Math.exp(-dt * 12));
        const stride = Math.min(remaining, speed * dt);
        position.x += dx / remaining * stride;
        position.y += dy / remaining * stride;
        const yaw = Math.atan2(dx, -dy);
        const turn = Math.atan2(Math.sin(yaw - character.rotation.y), Math.cos(yaw - character.rotation.y));
        character.rotation.y += turn * Math.min(1, 11 * dt);
      } else {
        speed = 0;
      }
      const arrived = slamOnArrival && Math.hypot(destination.x - position.x, destination.y - position.y) <= arrivalRadius;
      if (arrived) Object.assign(position, destination);
      root.position.set(position.x, 0, -position.y);
      character.position.y = waterOffset(position.x, position.y);
      const halfCycle = action.getClip().duration / 2;
      const before = action.time;
      current.mixer.update(dt);
      if (moving) {
        const foot = starting || action.time < before ? current.feet[0]
          : before < halfCycle && action.time >= halfCycle ? current.feet[1] : null;
        if (foot) {
          foot.getWorldPosition(stepPosition);
          pond.step({ x: stepPosition.x, y: -stepPosition.z }, motion === 'Run', Math.atan2(dy, dx));
        }
      }
      if (arrived && simulationTime >= nextSlamAt) {
        slamOnArrival = false;
        beginPreview('SlamTrap', {onArrival: true});
      }
    }
    updateBadges(dt);
    if (current) {
      playerFocus.render(scene, camera);
      return;
    }
    renderer.render(scene, camera);
  }

  const directions = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  pond.surface.addEventListener('keydown', event => {
    const move = directions[event.key];
    if (!move || !moveToggle.checked) return;
    event.preventDefault();
    setDestination({ x: position.x + move[0] * 1.05, y: position.y + move[1] * 1.05 });
  });
  pond.surface.addEventListener('pond-target', ({detail: {point, final}}) => setDestination(point, {slam: final}));
  moveToggle.addEventListener('change', () => {
    runToggle.disabled = !moveToggle.checked;
    if (!moveToggle.checked) {
      slamOnArrival = false;
      Object.assign(destination, position);
    }
  });
  runToggle.addEventListener('click', () => {
    running = !running;
    runToggle.setAttribute('aria-pressed', String(running));
  });
  playButton.addEventListener('click', () => playAction(animationMenu.value));
  for (const button of pondActions) {
    button.addEventListener('click', () => {
      const name = button.dataset.characterAction;
      animationMenu.value = name;
      playAction(name);
    });
  }
  animationMenu.addEventListener('change', () => {
    if (!actionPreview) animationStatus.textContent = '';
  });
  bunToggle.addEventListener('click', () => {
    useBun = !useBun;
    select(useBun ? 'nu_toc_bui' : 'nu');
  });
  for (const choice of choices) choice.addEventListener('click', () => {
    const id = choice.dataset.characterChoice;
    select(id === 'nu' && useBun ? 'nu_toc_bui' : id);
  });
  const resize = () => {
    const width = Math.max(1, view.clientWidth);
    const height = Math.max(1, view.clientHeight);
    renderer.setSize(width, height, false);
    playerFocus.resize(width, height);
  };
  new ResizeObserver(resize).observe(view);
  resize();
  renderer.setAnimationLoop(animate);

  async function toggleHunt() {
    huntButton.disabled = true;
    try {
      if (hunting) {
        hunting = false;
        hunt.stop();
        root.visible = true;
      } else {
        if (!hunt) {
          huntScore.textContent = 'Đang tải đội hình…';
          const ids = ['nam', 'nu', 'ong', 'nu_toc_bui', 'nam'];
          const models = await Promise.all(ids.map(loadTemplate));
          hunt = createHunt({ THREE, pond, scene, ids, models, styles, setupActor, crossFade,
            impactTime: slamImpactFrame / manifest.fps, captureRadius, trapScale, waterOffset,
            shadow: root.children[0], score: huntScore });
        }
        ++previewRequest;
        cancelPreview();
        for (const {label} of badges) { scene.remove(label); label.material.dispose(); }
        badges.length = 0;
        slamOnArrival = false;
        Object.assign(destination, position);
        root.visible = false;
        hunt.setFishSize(fishSize.value);
        hunt.start(performance.now() / 1000);
        hunting = true;
      }
      huntButton.closest('aside').classList.toggle('hunting', hunting);
      huntButton.setAttribute('aria-pressed', String(hunting));
      huntButton.textContent = hunting ? 'Dừng mô phỏng' : 'Bắt đầu 5 người săn cá';
      showSelectedCharacter();
    } catch (error) {
      root.visible = true;
      console.error(error);
      huntScore.textContent = 'Chưa tải được đội hình. Bấm để thử lại.';
    } finally {
      huntButton.disabled = false;
    }
  }
  huntButton.addEventListener('click', toggleHunt);
  fishSize.addEventListener('change', () => hunt?.setFishSize(fishSize.value));
  select('nam').then(() => {
    huntButton.disabled = false;
    if (new URLSearchParams(location.search).get('test') === '5') toggleHunt();
    else for (const id of ['nu_toc_bui', 'ong']) loadTemplate(id).catch(() => {});
  });
}

function createPlayerFocus(renderer) {
  const mask = new THREE.WebGLRenderTarget(1, 1);
  const pixel = new THREE.Vector2(1, 1);
  const overlay = new THREE.Scene();
  const screen = new THREE.Camera();
  const material = new THREE.ShaderMaterial({
    uniforms: {
      playerMask: { value: mask.texture },
      pixelSize: { value: pixel },
      focusColor: { value: new THREE.Color('#ffeb30') },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: `
      varying vec2 screenUv;
      void main() {
        screenUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D playerMask;
      uniform vec2 pixelSize;
      uniform vec3 focusColor;
      varying vec2 screenUv;

      float playerAlpha(vec2 uv) {
        vec2 edge = step(vec2(0.0), uv) * step(uv, vec2(1.0));
        return texture2D(playerMask, uv).a * edge.x * edge.y;
      }

      void main() {
        float center = playerAlpha(screenUv);
        float rim = 0.0;
        float glow = 0.0;
        for (int i = 0; i < 8; i++) {
          float angle = float(i) * 0.7853982;
          vec2 ray = vec2(cos(angle), sin(angle)) * pixelSize;
          rim = max(rim, playerAlpha(screenUv + ray * 3.92));
          glow += playerAlpha(screenUv + ray * 4.0) * 0.13;
          glow += playerAlpha(screenUv + ray * 7.0) * 0.032;
        }
        float alpha = (rim * 0.95 + glow * 0.88) * (1.0 - center);
        gl_FragColor = vec4(focusColor, min(alpha, 0.95));
        #include <colorspace_fragment>
      }
    `,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  overlay.add(quad);

  return {
    resize(width, height) {
      mask.setSize(width, height);
      pixel.set(1 / width, 1 / height);
    },
    render(scene, camera) {
      // Isolate the local player's meshes, then draw the glow under the normal scene.
      const visibleLayers = camera.layers.mask;
      renderer.setRenderTarget(mask);
      camera.layers.set(playerFocusLayer);
      renderer.render(scene, camera);
      camera.layers.mask = visibleLayers;
      renderer.setRenderTarget(null);
      renderer.render(overlay, screen);
      renderer.autoClear = false;
      renderer.render(scene, camera);
      renderer.autoClear = true;
    },
  };
}

function createImmersionMaterials() {
  const materials = new WeakMap();
  const variants = new WeakSet();
  const time = {value: 0};

  function wetMaterial(source) {
    if (variants.has(source)) return source;
    if (materials.has(source)) return materials.get(source);
    const result = source.clone();
    result.transparent = true;
    result.forceSinglePass = true;
    result.onBeforeCompile = shader => {
      shader.uniforms.pondTime = time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 pondWorld;')
        .replace('#include <project_vertex>', `
          #include <project_vertex>
          pondWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 pondWorld; uniform float pondTime;')
        .replace('#include <opaque_fragment>', `
          float wave = sin(18.0 * pondWorld.x + 13.0 * pondWorld.z - pondTime * 2.5);
          float heightAboveWater = pondWorld.y - .005 * wave;
          float wet = smoothstep(-.008, .078, -heightAboveWater);
          float submerged = smoothstep(.011, .182, -heightAboveWater);
          float waterline = 1.0 - smoothstep(.002, .019, abs(heightAboveWater));
          vec3 waterTint = vec3(.013, .34, .255);
          outgoingLight = mix(outgoingLight, waterTint, wet * (.48 + .30 * submerged));
          outgoingLight += vec3(.041, .106, .079) * waterline * (.66 + .18 * wave);
          diffuseColor.a *= 1.0 - .29 * wet - .57 * submerged;
          #include <opaque_fragment>
        `);
    };
    result.customProgramCacheKey = () => 'pond-immersion-v1';
    materials.set(source, result);
    variants.add(result);
    return result;
  }

  return {
    time,
    apply(object) {
      object.traverse(part => {
        if (!part.isMesh) return;
        part.material = Array.isArray(part.material) ? part.material.map(wetMaterial) : wetMaterial(part.material);
      });
    },
  };
}

function makeShadow() {
  const image = document.createElement('canvas');
  image.width = image.height = 96;
  const context = image.getContext('2d');
  const color = context.createRadialGradient(48, 48, 0, 48, 48, 48);
  color.addColorStop(0, 'rgba(12,57,66,.28)');
  color.addColorStop(.55, 'rgba(12,57,66,.15)');
  color.addColorStop(1, 'rgba(19,64,56,0)');
  context.fillStyle = color;
  context.fillRect(0, 0, 96, 96);
  const texture = new THREE.CanvasTexture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.66, 1.29), new THREE.MeshBasicMaterial({
    map: texture, transparent: true, depthWrite: false, toneMapped: false,
  }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = -.08;
  shadow.renderOrder = -1;
  return shadow;
}
