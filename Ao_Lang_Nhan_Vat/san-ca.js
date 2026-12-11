// GLTF instances share immutable geometry and textures. Each animated rig needs its own bones.
export function cloneModel(template) {
  const scene = template.scene.clone(true);
  const originals = [];
  const copies = [];
  template.scene.traverse(node => originals.push(node));
  scene.traverse(node => copies.push(node));
  const copyOf = new Map(originals.map((node, index) => [node, copies[index]]));
  for (const mesh of originals.filter(node => node.isSkinnedMesh)) {
    const skeleton = mesh.skeleton.clone();
    skeleton.bones = mesh.skeleton.bones.map(bone => copyOf.get(bone));
    copyOf.get(mesh).bind(skeleton, mesh.bindMatrix);
  }
  return { scene, animations: template.animations };
}

const smallFishTime = 1.5;
const largeFishTime = smallFishTime + 1.5;
const spawnInterval = .32;
const fishLength = .51;
const largestFish = 2.4;
const playerNames = ['Bat Ca Hai Tay', 'Hai Tac La Cuop Bien', 'Chu Cuoi', 'Sat Thu Nom', 'Nong Dan Viet'];

function hunterNameplate(THREE, name, isPlayer) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = '600 38px system-ui';
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(name).width) + 42;
  canvas.height = 64;
  const gold = '#ffeb30';
  ctx.fillStyle = 'rgba(11, 66, 45, .8)';
  ctx.beginPath();
  ctx.roundRect(2, 3, canvas.width - 4, canvas.height - 6, 20);
  ctx.fill();
  ctx.strokeStyle = isPlayer ? gold : 'rgba(235, 248, 236, .42)';
  ctx.lineWidth = isPlayer ? 4 : 2;
  ctx.stroke();
  ctx.fillStyle = isPlayer ? gold : '#f4faf2';
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, canvas.width / 2, 33);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const badge = new THREE.Sprite(new THREE.SpriteMaterial({map, depthTest:false, depthWrite:false, toneMapped:false}));
  const height = .344;
  badge.scale.set(height * canvas.width / canvas.height, height, 1);
  badge.position.set(0, 1.9, -.18);
  badge.renderOrder = isPlayer ? 11 : 10;
  return badge;
}

export function createHunt({ THREE, pond, scene, ids, models, styles, setupActor, crossFade,
  impactTime, captureRadius, trapScale, waterOffset, shadow, score }) {
  const group = new THREE.Group();
  group.visible = false;
  const mouth = new THREE.Vector3();
  const nameplates = playerNames.map((name, index) => hunterNameplate(THREE, name, index === 0));
  const stations = [[-2.05,3.55],[2.05,3.55],[0,0],[-2.05,-3.55],[2.05,-3.55]];
  const hunters = ids.map((id, index) => {
    const actor = setupActor(id, cloneModel(models[index]));
    const pivot = new THREE.Group();
    const figure = new THREE.Group();
    figure.scale.setScalar(1.65);
    figure.add(actor.object);
    pivot.add(shadow.clone(), figure, nameplates[index]);
    group.add(pivot);
    // Measure where this particular model places its basket at the contact frame.
    actor.mixer.stopAllAction();
    actor.actions.SlamTrap.reset().play();
    actor.mixer.update(impactTime);
    actor.trap.object.scale.copy(actor.trap.restScale).multiplyScalar(trapScale);
    actor.trap.object.localToWorld(mouth.copy(actor.trap.mouth));
    const reach = Math.hypot(mouth.x, mouth.z);
    const basketAngle = Math.atan2(mouth.x, mouth.z);
    actor.mixer.stopAllAction();
    actor.trap.object.scale.copy(actor.trap.restScale);
    const [x, y] = stations[index];
    return { actor, pivot, figure, reach, basketAngle, playerIndex:index, home:new THREE.Vector3(x,0,-y),
      target:null, impacted:false, nextStep:0 };
  });

  // Use the fish painted and modelled for the existing LiftFish animation.
  const source = models[0].scene.getObjectByName('Ca_Anim').clone(true);
  source.visible = true;
  source.position.set(0,0,0);
  source.rotation.set(0,0,0);
  source.scale.setScalar(1);
  const bounds = new THREE.Box3().setFromObject(source);
  source.position.sub(bounds.getCenter(new THREE.Vector3()));
  const fishScale = fishLength / bounds.getSize(new THREE.Vector3()).x;
  let sizeMode = 'mixed';
  let spawnCount = 0;
  let contest = null, nextContest = 0;
  const racers = new Set();
  const spawnOrder = [];
  const ringShape = new THREE.RingGeometry(.25,.265,36);
  const fishPool = Array.from({length: ids.length + Math.ceil(largeFishTime / spawnInterval)}, () => {
    const node = new THREE.Group();
    const body = new THREE.Group();
    body.add(source.clone(true));
    const ring = new THREE.Mesh(ringShape,new THREE.MeshBasicMaterial({
      color:0xc9f7ed,transparent:true,opacity:.4,depthWrite:false,side:THREE.DoubleSide
    }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = .008;
    node.add(body,ring);
    group.add(node);
    node.visible = false;
    return { node, body, ring, zone:null, alive:false, born:0, angle:0, mixedSize:1, size:1, expires:0 };
  });
  scene.add(group);
  let last, nextSpawn, caught, escaped, revision, shown;
  const ageOf = (fish,time) => time - fish.born;
  function renderScore() {
    if (shown === revision) return;
    shown = revision;
    const live = fishPool.filter(f => f.alive).length;
    const race = contest ? ' · Tranh cá lớn: ' + [...racers].map(h => playerNames[h.playerIndex]).join(', ') : '';
    score.textContent = hunters.length + ' người đang săn · Cá đang nổi: ' + live + ' · Bắt được: ' + caught + ' · Đã lặn: ' + escaped + race;
  }
  function endContest(time) {
    contest = null;
    racers.clear();
    nextContest = time + 1.5;
    revision++;
  }
  function finish(fish, success, time) {
    if (contest === fish) endContest(time);
    fish.alive = false;
    fish.node.visible = false;
    for (const hunter of hunters) if (hunter.target === fish) hunter.target = null;
    if (success) caught++; else escaped++;
    revision++;
  }
  function applySize(fish) {
    fish.size = sizeMode === 'mixed' ? fish.mixedSize : Number(sizeMode);
    fish.expires = fish.born + (fish.size > 1 ? largeFishTime : smallFishTime);
  }
  function spawn(now) {
    const fish = fishPool.find(f => !f.alive);
    if (!fish) return;
    // Visit every part of the pond once per round, in a fresh random order.
    if (!spawnOrder.length) spawnOrder.push(...hunters);
    const index = Math.floor(Math.random() * spawnOrder.length);
    const [zone] = spawnOrder.splice(index, 1);
    const point = fish.node.position;
    const margin = fishLength * largestFish / 2 + .04;
    do {
      point.set((Math.random()*2-1)*pond.halfWidth, 0, (Math.random()*2-1)*pond.halfLength);
    } while (pond.boundary(point.x,-point.z,margin).distance > 0 ||
      hunters.some(h => h.home.distanceToSquared(point) < zone.home.distanceToSquared(point)));
    fish.zone = zone;
    fish.born = now;
    fish.mixedSize = ++spawnCount % 5 === 0 ? (Math.random() < .3 ? largestFish : 1.6) : 1;
    applySize(fish);
    fish.angle = Math.random()*Math.PI*2;
    fish.alive = fish.node.visible = true;
    revision++;
  }
  function chooseTargets(time) {
    if (!contest && time >= nextContest) {
      // Only call a race when at least two free hunters can reach the same fish.
      for (const fish of fishPool) {
        if (!fish.alive || fish.size <= 1) continue;
        const arrivals = hunters.filter(h => h.actor.motion !== 'SlamTrap').map(h => ({
          h, eta: Math.abs(h.pivot.position.distanceTo(fish.node.position) - h.reach) / styles[h.actor.id].runSpeed + impactTime
        })).filter(a => time + a.eta < fish.expires).sort((a,b) => a.eta - b.eta);
        if (arrivals.length < 2) continue;
        contest = fish;
        for (const {h} of arrivals.slice(0,3)) racers.add(h);
        revision++;
        break;
      }
    }
    const claimed = new Set(hunters.filter(h => h.actor.motion === 'SlamTrap').map(h => h.target));
    for (const h of hunters) {
      if (h.actor.motion === 'SlamTrap') continue;
      if (racers.has(h)) { h.target = contest; continue; }
      h.target = null;
      let closest = Infinity;
      for (const fish of fishPool) {
        if (!fish.alive || fish === contest || claimed.has(fish)) continue;
        const gap = h.pivot.position.distanceTo(fish.node.position);
        if (fish.zone !== h && gap > h.reach + styles[h.actor.id].runSpeed * (fish.expires-time)) continue;
        const distance = gap + (fish.zone === h ? 0 : 1.25);
        if (distance < closest) {
          closest = distance;
          h.target = fish;
        }
      }
      if (h.target) claimed.add(h.target);
    }
  }
  const contacts = [];
  function impact({x,z,target,time}) {
    pond.trapImpact({x,y:-z},captureRadius);
    let nearest=null, distance=captureRadius;
    for (const fish of fishPool) {
      if (!fish.alive || time >= fish.expires) continue;
      const gap=Math.hypot(fish.node.position.x-x,fish.node.position.z-z);
      if (fish === target && gap <= captureRadius) { nearest=fish; break; }
      if (gap<=distance) { nearest=fish; distance=gap; }
    }
    if (nearest) finish(nearest,true,time);
  }
  function stepHunter(h,dt,time) {
    const {actor,pivot,figure}=h;
    if (actor.motion==='SlamTrap') {
      const action=actor.actions.SlamTrap;
      const before=action.time;
      const reachesContact=!h.impacted && before+dt>=impactTime-1e-8;
      if (reachesContact) {
        const untilContact=Math.max(0,impactTime-before);
        actor.mixer.update(untilContact);
        actor.trap.object.scale.copy(actor.trap.restScale).multiplyScalar(trapScale);
        actor.trap.object.localToWorld(mouth.copy(actor.trap.mouth));
        contacts.push({x:mouth.x,z:mouth.z,target:h.target,time:time-dt+untilContact});
        h.impacted=true;
        actor.mixer.update(Math.max(0,dt-untilContact));
      } else actor.mixer.update(dt);
      const t=action.time;
      const swell=THREE.MathUtils.smoothstep(t,impactTime-.16,impactTime);
      const settle=THREE.MathUtils.smoothstep(t,impactTime+.04,impactTime+.32);
      actor.trap.object.scale.copy(actor.trap.restScale).multiplyScalar(1+(trapScale-1)*swell*(1-settle));
      if(t>=action.getClip().duration-1e-5) {h.target=null;crossFade(actor,'Idle',.12);}
      return;
    }
    const fish=h.target;
    const target = fish ? fish.node.position : h.home;
    const dx=target.x-pivot.position.x, dz=target.z-pivot.position.z;
    const heading=Math.atan2(dx,dz);
    const standOff = fish ? h.reach : 0;
    let x=target.x-Math.sin(heading)*standOff;
    let z=target.z-Math.cos(heading)*standOff;
    const bank=pond.boundary(x,-z,.34);
    if(bank.distance>0) {x-=bank.nx*bank.distance;z+=bank.ny*bank.distance;}
    const distance=Math.hypot(x-pivot.position.x,z-pivot.position.z);
    if(distance<=.075){
      if (fish) {
        figure.rotation.y=heading-h.basketAngle;
        h.impacted=false;
        crossFade(actor,'SlamTrap',.09);
      } else {
        if (actor.motion !== 'Idle') crossFade(actor,'Idle');
        actor.mixer.update(dt);
      }
      return;
    }
    const stride=Math.min(distance,styles[actor.id].runSpeed*dt);
    const vx=(x-pivot.position.x)/distance, vz=(z-pivot.position.z)/distance;
    pivot.position.x+=vx*stride; pivot.position.z+=vz*stride;
    figure.position.y=waterOffset(pivot.position.x,-pivot.position.z);
    const yaw=Math.atan2(vx,vz)-figure.rotation.y;
    figure.rotation.y+=Math.atan2(Math.sin(yaw),Math.cos(yaw))*Math.min(1,dt*13);
    if(actor.motion!=='Run') crossFade(actor,'Run',.12).setEffectiveTimeScale(styles[actor.id].runTempo);
    actor.mixer.update(dt);
    if(time>=h.nextStep) {
      pond.step({x:pivot.position.x,y:-pivot.position.z},true,heading);
      h.nextStep=time+.34;
    }
  }
  function drawFish(time) {
    for(const f of fishPool) {
      if(!f.alive) continue;
      const age=ageOf(f,time);
      const emergence=THREE.MathUtils.smoothstep(age,0,.20)*(1-THREE.MathUtils.smoothstep(time,f.expires-.35,f.expires));
      f.body.scale.setScalar(fishScale*f.size*emergence);
      f.body.position.y=.04+.13*emergence;
      f.body.rotation.set(0,f.angle+.12*Math.sin(age*11),.16*Math.cos(age*5));
      f.ring.scale.setScalar(f.size*(.8+Math.min(age,smallFishTime)*.85));
      f.ring.material.opacity=.6*emergence;
    }
  }
  function separateHunters(dt) {
    for (let i = 0; i < hunters.length; i++) {
      for (let j = i + 1; j < hunters.length; j++) {
        const a = hunters[i], b = hunters[j];
        const clearance = racers.has(a) && racers.has(b) ? .62 : 1.55;
        const pa = a.pivot.position, pb = b.pivot.position;
        const dx = pa.x - pb.x, dz = pa.z - pb.z;
        const distance = Math.hypot(dx, dz);
        if (distance >= clearance) continue;
        const ux = distance ? dx / distance : 1;
        const uz = distance ? dz / distance : 0;
        const push = Math.min(clearance - distance, dt * 3);
        const aLocked = a.actor.motion === 'SlamTrap', bLocked = b.actor.motion === 'SlamTrap';
        const aShare = aLocked ? 0 : bLocked ? 1 : .5;
        const bShare = bLocked ? 0 : aLocked ? 1 : .5;
        pa.x += ux * push * aShare; pa.z += uz * push * aShare;
        pb.x -= ux * push * bShare; pb.z -= uz * push * bShare;
      }
    }
    for (const h of hunters) {
      const pos = h.pivot.position;
      const bank = pond.boundary(pos.x, -pos.z, .34);
      if (bank.distance > 0) { pos.x -= bank.nx * bank.distance; pos.z += bank.ny * bank.distance; }
      h.figure.position.y = waterOffset(pos.x, -pos.z);
    }
  }
  return {
    selectPlayer(id) {
      const index = hunters.findIndex(hunter => hunter.actor.id === id);
      if (index < 0) return null;
      for (const [seat, hunter] of hunters.entries()) {
        // The first identity follows the chosen model, including when two seats use Nam.
        hunter.playerIndex = seat === index ? 0 : seat === 0 ? index : seat;
        hunter.pivot.add(nameplates[hunter.playerIndex]);
      }
      revision++;
      return {object: hunters[index].actor.object, name: playerNames[0]};
    },
    setFishSize(mode) {
      sizeMode = mode;
      for (const fish of fishPool) if (fish.alive) applySize(fish);
      if (contest && contest.size <= 1) endContest(last);
    },
    start(now) {
      last=now;nextSpawn=now+spawnInterval;caught=escaped=revision=0;shown=-1;
      spawnOrder.length = 0;
      spawnCount=0;contest=null;racers.clear();nextContest=now+.6;
      group.visible=true;
      hunters.forEach(h=>{
        h.target=null;h.impacted=false;h.nextStep=now;
        h.actor.mixer.stopAllAction();
        h.actor.trap.object.scale.copy(h.actor.trap.restScale);
        h.actor.motion='Idle';h.actor.actions.Idle.reset().play();
        h.pivot.position.copy(h.home);
        h.figure.position.y=waterOffset(h.home.x,-h.home.z);h.figure.rotation.y=-.38;
        spawn(now);
      });
      drawFish(now);renderScore();
    },
    update(now) {
      if(now<=last)return;
      // Drop old movement after a long stall. Fish deadlines still follow real elapsed time.
      let t=Math.max(last,now-.35);
      for (const fish of fishPool) {
        if (fish.alive && t >= fish.expires) finish(fish, false, t);
      }
      while(t<now-1e-8) {
        let end = Math.min(now, t + 1/30);
        for (const fish of fishPool) {
          if (fish.alive) end = Math.min(end, fish.expires);
        }
        const dt = end - t;
        chooseTargets(t);
        t = end;
        for(const h of hunters)stepHunter(h,dt,t);
        if (contacts.length) {
          contacts.sort((a,b) => a.time-b.time).forEach(impact);
          contacts.length = 0;
        }
        separateHunters(dt);
        for (const fish of fishPool) {
          if (fish.alive && t >= fish.expires) finish(fish, false, t);
        }
        if(t>=nextSpawn){spawn(t);nextSpawn=t+spawnInterval;}
      }
      last=now;drawFish(now);renderScore();
    },
    stop() {
      group.visible=false;
      for(const f of fishPool)f.node.visible=f.alive=false;
      score.textContent='Đã dừng · Bắt được: '+caught+' · Đã lặn: '+escaped;
    }
  };
}
