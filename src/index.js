/**
 * 🧱 Bloques MR — Apilá, rotá y ordená bloques 3D en tu habitación real (Meta Quest 3) o en PC/Celu.
 * Basado en meta-quest/webxr-first-steps (MIT).
 */

import * as THREE from 'three';
import { createLightMonitor, getBloquesAdvice } from './light-advisor.js';
import { Text } from 'troika-three-text';
import { init } from './init.js';

const COLORS = [0xef4444, 0xf59e0b, 0x10b981, 0x3b82f6, 0x8b5cf6, 0xec4899, 0x06b6d4];
const SHAPES = [
	{ id: 'cube', label: 'Cubo', size: [0.16, 0.16, 0.16] },
	{ id: 'plank', label: 'Viga', size: [0.34, 0.08, 0.14] },
	{ id: 'pillar', label: 'Columna', size: [0.11, 0.28, 0.11] },
	{ id: 'cylinder', label: 'Cilindro', size: [0.15, 0.18, 0.15] },
	{ id: 'pyramid', label: 'Pirámide', size: [0.18, 0.18, 0.18] },
];

const blocks = [];
const detectedSurfaces = []; // Horizontal MR planes (desk, table, floor)
const heldByHand = { left: null, right: null };
const raycaster = new THREE.Raycaster();
const tempMat = new THREE.Matrix4();
const pointerNdc = new THREE.Vector2();

let shapeIdx = 0;
let colorIdx = 0;
let virtualRoomGroup = null;
let hudText = null;
let lastHudText = '';
let lastHudSyncMs = 0;
let soundCtx = null;
let mrLightWarn = '';
let sharedMapApi = null;
let activeSharedMap = null;
let isMRActive = false;
const supportRay = new THREE.Raycaster();
const supportOrigin = new THREE.Vector3();
const supportDown = new THREE.Vector3(0, -1, 0);
const mrLightMonitor = createLightMonitor({ intervalMs: 2000, confirmCount: 2 });
const tmpOrigin = new THREE.Vector3();
const tmpDir = new THREE.Vector3();
const tmpTarget = new THREE.Vector3();

// xr-standard button & axis indices (safe across Quest Touch Plus, Quest 2/3 & emulators)
const BTN_TRIGGER = 0;
const BTN_SQUEEZE = 1;
const BTN_PRIMARY = 4; // A (right) / X (left)
const BTN_SECONDARY = 5; // B (right) / Y (left)
const AXIS_THUMB_X = 2;
const AXIS_THUMB_Y = 3;

function beep(freq = 520, dur = 0.07) {
	try {
		const AC = window.AudioContext || window.webkitAudioContext;
		if (!AC) return;
		if (!soundCtx) soundCtx = new AC();
		if (soundCtx.state === 'suspended') soundCtx.resume().catch(() => {});
		const osc = soundCtx.createOscillator();
		const g = soundCtx.createGain();
		osc.type = 'triangle';
		osc.frequency.setValueAtTime(freq, soundCtx.currentTime);
		g.gain.setValueAtTime(0.12, soundCtx.currentTime);
		g.gain.exponentialRampToValueAtTime(0.001, soundCtx.currentTime + dur);
		osc.connect(g).connect(soundCtx.destination);
		osc.start();
		osc.stop(soundCtx.currentTime + dur + 0.01);
	} catch {
		// ignore audio restrictions
	}
}

function createBlockMesh(shape, colorHex) {
	const [w, h, d] = shape.size;
	let geo;
	if (shape.id === 'cylinder') {
		geo = new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, 20);
	} else if (shape.id === 'pyramid') {
		geo = new THREE.ConeGeometry(w * 0.62, h, 4);
		geo.rotateY(Math.PI / 4);
	} else {
		geo = new THREE.BoxGeometry(w, h, d);
	}

	const mat = new THREE.MeshStandardMaterial({
		color: colorHex,
		roughness: 0.35,
		metalness: 0.12,
	});
	const mesh = new THREE.Mesh(geo, mat);
	mesh.castShadow = true;
	mesh.receiveShadow = true;
	mesh.userData = {
		isBlock: true,
		shape,
		halfH: h / 2,
		halfW: w / 2,
		halfD: d / 2,
		vy: 0,
		held: false,
		spawnT: 0,
	};
	return mesh;
}

function getSupportHeight(block) {
	const x = block.position.x;
	const z = block.position.z;
	let supportY = 0; // Real/virtual floor baseline

	// Check real MR horizontal planes (desk, table, shelf)
	for (const surf of detectedSurfaces) {
		if (
			x >= surf.minX &&
			x <= surf.maxX &&
			z >= surf.minZ &&
			z <= surf.maxZ &&
			surf.y <= block.position.y + 0.08 &&
			surf.y > supportY
		) {
			supportY = surf.y;
		}
	}

	// Check scanned shared map colliders when not in MR passthrough
	if (!isMRActive && activeSharedMap?.colliderMeshes?.length) {
		supportOrigin.set(x, block.position.y + 0.12, z);
		supportRay.set(supportOrigin, supportDown);
		supportRay.far = 6.0;
		const hits = supportRay.intersectObjects(activeSharedMap.colliderMeshes, false);
		if (hits.length && hits[0].point.y <= block.position.y + 0.08 && hits[0].point.y > supportY) {
			supportY = hits[0].point.y;
		}
	}

	// Check other placed blocks below for clean stacking!
	for (const other of blocks) {
		if (other === block || other.userData.held) continue;
		const dx = Math.abs(x - other.position.x);
		const dz = Math.abs(z - other.position.z);
		const overlapX = block.userData.halfW + other.userData.halfW - 0.025;
		const overlapZ = block.userData.halfD + other.userData.halfD - 0.025;
		const topOfOther = other.position.y + other.userData.halfH;
		if (dx < overlapX && dz < overlapZ && topOfOther <= block.position.y + 0.06 && topOfOther > supportY) {
			supportY = topOfOther;
		}
	}

	return supportY + block.userData.halfH;
}

function updateHud(force = false) {
	if (!hudText) return;
	const now = performance.now();
	if (!force && now - lastHudSyncMs < 180) return;

	let maxTop = 0;
	for (const b of blocks) {
		const top = b.position.y + b.userData.halfH;
		if (top > maxTop) maxTop = top;
	}
	const currentShape = SHAPES[shapeIdx].label;
	const warnLine = mrLightWarn ? `\n${mrLightWarn}` : '';
	const nextText = `Bloques: ${blocks.length}  ·  Torre: ${maxTop.toFixed(2)}m\nForma: ${currentShape} (B)  ·  Agarrar: Grip/Gatillo  ·  Nuevo: A  ·  Borrar: X  ·  Salir: Y${warnLine}`;

	const countEl = document.getElementById('hud-count');
	if (countEl) countEl.textContent = `${blocks.length} bloques · ${maxTop.toFixed(2)}m`;

	if (nextText !== lastHudText) {
		lastHudText = nextText;
		lastHudSyncMs = now;
		hudText.text = nextText;
		try {
			hudText.sync();
		} catch {
			// ignore transient font worker sync error
		}
	}
}

function spawnBlockAt(scene, pos) {
	const shape = SHAPES[shapeIdx];
	const color = COLORS[colorIdx++ % COLORS.length];
	const mesh = createBlockMesh(shape, color);
	mesh.position.copy(pos);
	mesh.scale.setScalar(0.05);
	scene.add(mesh);
	blocks.push(mesh);
	beep(640, 0.08);
	updateHud(true);
	return mesh;
}

function setupScene(globals) {
	const { scene, camera, renderer } = globals;

	const dirLight = new THREE.DirectionalLight(0xffffff, 1.1);
	dirLight.position.set(3, 6, 4);
	dirLight.castShadow = true;
	scene.add(dirLight);

	// Virtual room table + floor grid (automatically hidden in MR passthrough!)
	virtualRoomGroup = new THREE.Group();
	const grid = new THREE.GridHelper(8, 16, 0x3b82f6, 0x243045);
	virtualRoomGroup.add(grid);

	const table = new THREE.Mesh(
		new THREE.BoxGeometry(1.4, 0.06, 0.8),
		new THREE.MeshStandardMaterial({ color: 0x2d3748, roughness: 0.7 }),
	);
	table.position.set(0, 0.75, -0.75);
	table.receiveShadow = true;
	virtualRoomGroup.add(table);
	// Register virtual table as a surface when not in MR
	detectedSurfaces.push({ minX: -0.7, maxX: 0.7, minZ: -1.15, maxZ: -0.35, y: 0.78, virtual: true });
	scene.add(virtualRoomGroup);

	// Starter blocks on the table
	spawnBlockAt(scene, new THREE.Vector3(-0.24, 0.86, -0.75));
	shapeIdx = 1;
	spawnBlockAt(scene, new THREE.Vector3(0.02, 0.86, -0.75));
	shapeIdx = 2;
	spawnBlockAt(scene, new THREE.Vector3(0.28, 0.92, -0.75));
	shapeIdx = 0;

	// Floating 3D instructions & tower height HUD
	hudText = new Text();
	hudText.fontSize = 0.055;
	hudText.font = 'assets/SpaceMono-Bold.ttf';
	hudText.position.set(0, 1.55, -1.3);
	hudText.color = 0xf8fafc;
	hudText.anchorX = 'center';
	hudText.anchorY = 'middle';
	hudText.textAlign = 'center';
	scene.add(hudText);
	updateHud(true);

	globals.onSessionChange = (inXR, isMR) => {
		isMRActive = Boolean(isMR);
		virtualRoomGroup.visible = !isMR && !activeSharedMap;
		if (activeSharedMap?.mapRoot) {
			activeSharedMap.mapRoot.visible = !isMR;
		}
		if (!inXR) {
			for (const hand of ['left', 'right']) {
				if (heldByHand[hand]) {
					heldByHand[hand].block.userData.held = false;
					heldByHand[hand] = null;
				}
			}
		}
		if (!isMR) {
			mrLightWarn = '';
			mrLightMonitor.reset();
			// Restore virtual table surface when leaving MR
			if (!detectedSurfaces.some((s) => s.virtual)) {
				detectedSurfaces.length = 0;
				detectedSurfaces.push({ minX: -0.7, maxX: 0.7, minZ: -1.15, maxZ: -0.35, y: 0.78, virtual: true });
			}
			updateHud(true);
		}
		const ui = document.getElementById('overlay-bar');
		if (ui) ui.style.display = inXR ? 'none' : 'flex';
	};

	// Desktop / Mobile toolbar buttons
	document.getElementById('btn-spawn')?.addEventListener('click', () => {
		const y = globals.isMR ? 1.1 : 1.05;
		spawnBlockAt(scene, new THREE.Vector3((Math.random() - 0.5) * 0.5, y, -0.75 + (Math.random() - 0.5) * 0.25));
	});

	document.getElementById('btn-shape')?.addEventListener('click', (e) => {
		shapeIdx = (shapeIdx + 1) % SHAPES.length;
		e.currentTarget.textContent = `🔷 Forma: ${SHAPES[shapeIdx].label}`;
		beep(480, 0.05);
		updateHud(true);
	});

	document.getElementById('btn-clear')?.addEventListener('click', () => {
		for (const b of blocks) scene.remove(b);
		blocks.length = 0;
		beep(240, 0.12);
		updateHud(true);
	});

	// Tap/Click on PC or Mobile to drop a block right where you tap!
	renderer.domElement.addEventListener('dblclick', (e) => {
		if (renderer.xr.isPresenting) return;
		pointerNdc.x = (e.clientX / window.innerWidth) * 2 - 1;
		pointerNdc.y = -(e.clientY / window.innerHeight) * 2 + 1;
		raycaster.setFromCamera(pointerNdc, camera);
		const hits = raycaster.intersectObjects(blocks, false);
		if (hits.length > 0) {
			const topPos = hits[0].object.position.clone();
			topPos.y += hits[0].object.userData.halfH + SHAPES[shapeIdx].size[1] / 2 + 0.05;
			spawnBlockAt(scene, topPos);
		} else {
			const hitMap =
				!isMRActive && activeSharedMap?.colliderMeshes?.length
					? raycaster.intersectObjects(activeSharedMap.colliderMeshes, false)
					: [];
			if (hitMap.length > 0) {
				const pt = hitMap[0].point.clone();
				pt.y += SHAPES[shapeIdx].size[1] / 2 + 0.05;
				spawnBlockAt(scene, pt);
			} else {
				const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.78);
				const pt = new THREE.Vector3();
				if (raycaster.ray.intersectPlane(plane, pt)) {
					pt.y += 0.2;
					spawnBlockAt(scene, pt);
				}
			}
		}
	});

	(async () => {
		try {
			sharedMapApi = await import(/* webpackIgnore: true */ '/shared/map-loader.js');
			sharedMapApi.mountSharedMapHud({
				onClear: () => {
					activeSharedMap = null;
					virtualRoomGroup.visible = !isMRActive;
				},
			});
			const mapId = sharedMapApi.getSelectedMapFromUrlOrStorage();
			if (mapId) {
				activeSharedMap = await sharedMapApi.loadSharedMap(scene, mapId, {
					renderer,
					camera,
					THREE,
					defaultObjects: [virtualRoomGroup],
					onActivate: () => {
						const vIdx = detectedSurfaces.findIndex((s) => s.virtual);
						if (vIdx >= 0) detectedSurfaces.splice(vIdx, 1);
					},
					onRestore: () => {
						activeSharedMap = null;
						if (!detectedSurfaces.some((s) => s.virtual)) {
							detectedSurfaces.push({ minX: -0.7, maxX: 0.7, minZ: -1.15, maxZ: -0.35, y: 0.78, virtual: true });
						}
					},
				});
			}
		} catch (err) {
			console.warn('[bloques-mr] Sin mapa compartido:', err?.message || err);
		}
	})();
}

let lastPlaneScan = 0;
function updateRealPlanes(xrFrame, renderer, now) {
	if (!xrFrame?.detectedPlanes || now - lastPlaneScan < 1000) return;
	lastPlaneScan = now;
	try {
		const refSpace = renderer.xr.getReferenceSpace();
		const realPlanes = [];
		const mat = new THREE.Matrix4();
		xrFrame.detectedPlanes.forEach((plane) => {
			if (plane.orientation !== 'horizontal' || !plane.polygon || plane.polygon.length < 3) return;
			const pose = xrFrame.getPose(plane.planeSpace, refSpace);
			if (!pose) return;
			mat.fromArray(pose.transform.matrix);
			let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, y = 0;
			for (const p of plane.polygon) {
				const wp = new THREE.Vector3(p.x, 0, p.z).applyMatrix4(mat);
				minX = Math.min(minX, wp.x);
				maxX = Math.max(maxX, wp.x);
				minZ = Math.min(minZ, wp.z);
				maxZ = Math.max(maxZ, wp.z);
				y = wp.y;
			}
			realPlanes.push({ minX, maxX, minZ, maxZ, y, virtual: false });
		});
		if (realPlanes.length > 0) {
			detectedSurfaces.length = 0;
			detectedSurfaces.push(...realPlanes);
		}
	} catch {
		// Plane detection unsupported or unavailable
	}
}

function handleControllerHand(hand, ctrl, delta, scene, globals) {
	const { gamepad, raySpace } = ctrl;
	if (!raySpace) return;
	raySpace.updateMatrixWorld(true);

	const gripHeld = Boolean(
		ctrl.pinchHeld || (gamepad && (gamepad.isDown(BTN_SQUEEZE) || gamepad.isDown(BTN_TRIGGER))),
	);
	const currentHeld = heldByHand[hand];

	// Button A (right) spawns a new block right in front of the controller!
	if (hand === 'right' && gamepad?.wasClicked(BTN_PRIMARY)) {
		tempMat.identity().extractRotation(raySpace.matrixWorld);
		tmpOrigin.setFromMatrixPosition(raySpace.matrixWorld);
		tmpDir.set(0, 0, -1).applyMatrix4(tempMat);
		spawnBlockAt(scene, tmpTarget.copy(tmpOrigin).addScaledVector(tmpDir, 0.45));
		gamepad.pulse(0.4, 50);
	}

	// Button B (right) cycles block shape
	if (hand === 'right' && gamepad?.wasClicked(BTN_SECONDARY)) {
		shapeIdx = (shapeIdx + 1) % SHAPES.length;
		beep(480, 0.05);
		updateHud(true);
	}

	// Button X (left) deletes pointed block
	if (hand === 'left' && gamepad?.wasClicked(BTN_PRIMARY)) {
		tempMat.identity().extractRotation(raySpace.matrixWorld);
		raycaster.ray.origin.setFromMatrixPosition(raySpace.matrixWorld);
		raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMat);
		const hits = raycaster.intersectObjects(blocks, false);
		if (hits.length > 0) {
			const target = hits[0].object;
			if (heldByHand.left?.block === target) heldByHand.left = null;
			if (heldByHand.right?.block === target) heldByHand.right = null;
			scene.remove(target);
			const idx = blocks.indexOf(target);
			if (idx >= 0) blocks.splice(idx, 1);
			beep(260, 0.08);
			updateHud(true);
		}
	}

	// Button Y (left) exits XR cleanly back to the web menu / hub
	if (hand === 'left' && gamepad?.wasClicked(BTN_SECONDARY)) {
		beep(320, 0.09);
		globals.exitSession?.();
		return;
	}

	// Grab or release block
	if (gripHeld && !currentHeld) {
		tempMat.identity().extractRotation(raySpace.matrixWorld);
		raycaster.ray.origin.setFromMatrixPosition(raySpace.matrixWorld);
		raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMat);
		const hits = raycaster.intersectObjects(blocks, false);
		if (hits.length > 0) {
			const block = hits[0].object;
			if (!block.userData.held) {
				block.userData.held = true;
				block.userData.vy = 0;
				heldByHand[hand] = { block, dist: Math.max(0.28, Math.min(2.4, hits[0].distance)) };
				beep(760, 0.05);
				gamepad?.pulse(0.35, 45);
			}
		}
	} else if (!gripHeld && currentHeld) {
		currentHeld.block.userData.held = false;
		heldByHand[hand] = null;
		beep(420, 0.05);
		updateHud(true);
	}

	// Move & rotate held block smoothly (safe axis reads — never throws!)
	if (heldByHand[hand]) {
		const item = heldByHand[hand];
		const axX = gamepad ? gamepad.axis(AXIS_THUMB_X) : 0;
		const axY = gamepad ? gamepad.axis(AXIS_THUMB_Y) : 0;
		if (Math.abs(axY) > 0.2) item.dist = THREE.MathUtils.clamp(item.dist - axY * delta * 1.4, 0.22, 3.0);
		if (Math.abs(axX) > 0.2) item.block.rotation.y -= axX * delta * 2.4;

		tempMat.identity().extractRotation(raySpace.matrixWorld);
		tmpOrigin.setFromMatrixPosition(raySpace.matrixWorld);
		tmpDir.set(0, 0, -1).applyMatrix4(tempMat);
		tmpTarget.copy(tmpOrigin).addScaledVector(tmpDir, item.dist);
		item.block.position.lerp(tmpTarget, Math.min(1, delta * 18));
		updateHud(false);
	}
}

function onFrame(delta, _time, globals, xrFrame) {
	const { scene, renderer, controllers } = globals;
	const now = performance.now();

	if (sharedMapApi?.updateSharedMapCalibrationVR(renderer.xr.getSession(), delta, { camera: globals.camera })) {
		return;
	}

	if (globals.isMR) {
		updateRealPlanes(xrFrame, renderer, now);
		const est = globals.getLightEstimate?.(xrFrame);
		if (est) {
			const res = mrLightMonitor.sampleXR(est, now);
			if (res.changed && res.state) {
				globals.reportLight?.(res.state);
				const adv = getBloquesAdvice(res.state, { canMR: true });
				const nextWarn = adv.meta.poorForMR ? adv.xrShortTip : '';
				if (nextWarn !== mrLightWarn) {
					mrLightWarn = nextWarn;
					updateHud();
				}
			}
		}
	}

	if (controllers.left) handleControllerHand('left', controllers.left, delta, scene, globals);
	if (controllers.right) handleControllerHand('right', controllers.right, delta, scene, globals);

	// Simple, stable stacking gravity + smooth pop-in animation (no external RAF conflict!)
	let moved = false;
	for (const b of blocks) {
		if (b.userData.spawnT < 1) {
			b.userData.spawnT = Math.min(1, b.userData.spawnT + delta / 0.22);
			const t = b.userData.spawnT;
			const s = 1 + 0.14 * Math.sin(t * Math.PI) * (1 - t);
			b.scale.setScalar(THREE.MathUtils.lerp(0.05, 1, t) * s);
		}
		if (b.userData.held) continue;
		const floorY = getSupportHeight(b);
		if (b.position.y > floorY + 0.002) {
			b.userData.vy -= 9.8 * delta;
			b.position.y += b.userData.vy * delta;
			if (b.position.y <= floorY) {
				b.position.y = floorY;
				b.userData.vy = 0;
				moved = true;
			}
		} else if (b.position.y < floorY) {
			b.position.y = floorY;
			b.userData.vy = 0;
		}
	}
	if (moved) updateHud(true);
}

init(setupScene, onFrame);
