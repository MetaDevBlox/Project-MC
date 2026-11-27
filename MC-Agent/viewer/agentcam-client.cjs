'use strict';

const THREE = require('three');
global.THREE = THREE;
const TWEEN = require('@tweenjs/tween.js');
require('three/examples/js/controls/OrbitControls');
const { Viewer, Entity } = require('prismarine-viewer/viewer');
const io = require('socket.io-client');
const {
  animateEntityState,
  createAnimationState,
  updateAnimationState
} = require('./entity-animation.cjs');

const socket = io({ path: window.location.pathname + 'socket.io' });
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputEncoding = THREE.sRGBEncoding;
document.body.appendChild(renderer.domElement);

const viewer = new Viewer(renderer);
viewer.scene.fog = new THREE.FogExp2(0xb9d7ea, 0.008);
let controls = new THREE.OrbitControls(viewer.camera, renderer.domElement);
let firstPositionUpdate = true;
let botMesh = null;
let botAnimation = null;
const animations = new Map();
const droppedItems = new Map();

function disposeObject(root) {
  root.traverse((node) => {
    if (node.geometry) node.geometry.dispose();
    if (node.material) {
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) {
        if (material.map) material.map.dispose();
        material.dispose();
      }
    }
  });
}

function removeBaseEntity(id) {
  const mesh = viewer.entities.entities[id];
  if (!mesh) return;
  viewer.scene.remove(mesh);
  disposeObject(mesh);
  delete viewer.entities.entities[id];
  animations.delete(id);
}

function makeItemPlaceholderTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext('2d');
  context.imageSmoothingEnabled = false;
  context.clearRect(0, 0, 32, 32);
  context.fillStyle = 'rgba(229, 192, 123, 0.88)';
  context.beginPath();
  context.moveTo(16, 3);
  context.lineTo(29, 16);
  context.lineTo(16, 29);
  context.lineTo(3, 16);
  context.closePath();
  context.fill();
  context.strokeStyle = 'rgba(244, 241, 232, 0.95)';
  context.lineWidth = 2;
  context.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

function tryItemTexture(material, itemName, index = 0) {
  const folders = ['items', 'blocks'];
  if (index >= folders.length) return;
  const url = `textures/${viewer.version}/${folders[index]}/${itemName}.png`;
  new THREE.TextureLoader().load(url, (texture) => {
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    if (THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
    else texture.encoding = THREE.sRGBEncoding;
    if (material.map) material.map.dispose();
    material.map = texture;
    material.needsUpdate = true;
  }, undefined, () => tryItemTexture(material, itemName, index + 1));
}

function createDroppedItem(packet) {
  const root = new THREE.Object3D();
  const fallback = makeItemPlaceholderTexture();
  const material = new THREE.MeshBasicMaterial({
    map: fallback,
    transparent: true,
    alphaTest: 0.08,
    side: THREE.DoubleSide
  });
  const icon = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), material);
  icon.position.y = 0.34;
  root.add(icon);

  root.position.set(packet.pos.x, packet.pos.y, packet.pos.z);
  root.userData.icon = icon;
  root.userData.itemName = packet.item.name;
  root.userData.spawnedAt = performance.now();
  viewer.scene.add(root);
  tryItemTexture(material, packet.item.name);
  return root;
}

function updateDroppedItem(packet) {
  let root = droppedItems.get(packet.id);
  if (root && packet.item && root.userData.itemName !== packet.item.name) {
    removeDroppedItem(packet.id);
    root = null;
  }
  if (!root) {
    removeBaseEntity(packet.id);
    root = createDroppedItem({
      ...packet,
      item: packet.item || { name: 'unknown_item', displayName: 'Dropped item', count: 1 }
    });
    droppedItems.set(packet.id, root);
  }
  if (packet.pos) {
    new TWEEN.Tween(root.position)
      .to({ x: packet.pos.x, y: packet.pos.y, z: packet.pos.z }, 50)
      .start();
  }
}

function removeDroppedItem(id) {
  const root = droppedItems.get(id);
  if (!root) return;
  viewer.scene.remove(root);
  disposeObject(root);
  droppedItems.delete(id);
}

const baseUpdateEntity = viewer.updateEntity.bind(viewer);
viewer.updateEntity = (packet) => {
  if (packet.delete) {
    const wasDroppedItem = droppedItems.has(packet.id);
    removeDroppedItem(packet.id);
    animations.delete(packet.id);
    if (wasDroppedItem) return;
    baseUpdateEntity(packet);
    return;
  }

  if (packet.item || droppedItems.has(packet.id) || packet.name === 'item' || packet.name === 'item_stack') {
    updateDroppedItem(packet);
    return;
  }

  baseUpdateEntity(packet);
  const mesh = viewer.entities.entities[packet.id];
  if (!mesh) return;
  // New Minecraft versions occasionally introduce an entity before this
  // viewer's model library catches up. Keep that fallback legible and branded,
  // never the stock magenta error cube.
  if (mesh.isMesh && mesh.material?.color?.getHex() === 0xff00ff) {
    mesh.material.color.setHex(0x607985);
  }
  let state = animations.get(packet.id);
  if (!state) {
    state = createAnimationState(mesh, packet);
    animations.set(packet.id, state);
  }
  updateAnimationState(state, packet, performance.now());
};

function animate(now) {
  window.requestAnimationFrame(animate);
  if (controls) controls.update();
  for (const state of animations.values()) animateEntityState(state, now);
  if (botAnimation) animateEntityState(botAnimation, now);

  for (const item of droppedItems.values()) {
    const elapsed = now - item.userData.spawnedAt;
    item.userData.icon.rotation.y = elapsed / 650;
    item.userData.icon.position.y = 0.34 + Math.sin(elapsed / 310) * 0.075;
  }

  viewer.update();
  renderer.render(viewer.scene, viewer.camera);
}
window.requestAnimationFrame(animate);

window.addEventListener('resize', () => {
  viewer.camera.aspect = window.innerWidth / window.innerHeight;
  viewer.camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

socket.on('version', (version) => {
  if (!viewer.setVersion(version)) return false;
  firstPositionUpdate = true;
  viewer.listen(socket);

  socket.on('position', ({ pos, addMesh, yaw, pitch, velocity, onGround, action }) => {
    if (yaw !== undefined && pitch !== undefined) {
      if (controls) {
        controls.dispose();
        controls = null;
      }
      viewer.setFirstPersonCamera(pos, yaw, pitch);
      return;
    }
    if (pos.y > 0 && firstPositionUpdate) {
      controls.target.set(pos.x, pos.y, pos.z);
      viewer.camera.position.set(pos.x, pos.y + 20, pos.z + 20);
      controls.update();
      firstPositionUpdate = false;
    }
    if (!addMesh) return;
    if (!botMesh) {
      botMesh = new Entity('1.16.4', 'player', viewer.scene).mesh;
      viewer.scene.add(botMesh);
      botAnimation = createAnimationState(botMesh, { id: -1, name: 'player', pos, velocity, onGround, action });
    }
    new TWEEN.Tween(botMesh.position).to({ x: pos.x, y: pos.y, z: pos.z }, 50).start();
    const da = (yaw - botMesh.rotation.y) % (Math.PI * 2);
    const dy = 2 * da % (Math.PI * 2) - da;
    new TWEEN.Tween(botMesh.rotation).to({ y: botMesh.rotation.y + dy }, 50).start();
    updateAnimationState(botAnimation, { name: 'player', pos, velocity, onGround, action }, performance.now());
  });
});
