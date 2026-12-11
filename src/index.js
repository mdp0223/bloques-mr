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
const detectedWalls = []; // Vertical MR planes (walls, monitors)
const heldByHand = { left: null, right: null };
const ctrlThrowHist = { left: [], right: [] };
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
let xrKit = null;
let isMRActive = false;
let woodBlockTex = null;
let tableWoodTex = null;
let dirLightRef = null;
let hemiLightRef = null;

const supportRay = new THREE.Raycaster();
const supportOrigin = new THREE.Vector3();
const supportDown = new THREE.Vector3(0, -1, 0);
const mrLightMonitor = createLightMonitor({ intervalMs: 2000, confirmCount: 2 });
const tmpOrigin = new THREE.Vector3();
const tmpDir = new THREE.Vector3();
const tmpTarget = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpCamPos = new THREE.Vector3();
const tmpDeltaQuat = new THREE.Quaternion();
const tmpAxis = new THREE.Vector3();
const tmpDiff = new THREE.Vector3();
const tmpLocal = new THREE.Vector3();
const tmpMat4 = new THREE.Matrix4();

// xr-standard button & axis indices (safe across Quest Touch Plus, Quest 2/3 & emulators)
const BTN_TRIGGER = 0;
const BTN_SQUEEZE = 1;
const BTN_PRIMARY = 4; // A (right) / X (left)
const BTN_SECONDARY = 5; // B (right) / Y (left)
const AXIS_THUMB_X = 2;
const AXIS_THUMB_Y = 3;

function createWoodTexture(baseHex = '#f8fafc', grainHex = '#cbd5e1', borderHex = '#475569') {
	const canvas = document.createElement('canvas');
	canvas.width = 256;
	canvas.height = 256;
	const ctx = canvas.getContext('2d');
	ctx.fillStyle = baseHex;
	ctx.fillRect(0, 0, 256, 256);

	ctx.strokeStyle = grainHex;
	ctx.globalAlpha = 0.35;
	for (let i = 0; i < 36; i++) {
		const y = (i / 36) * 256;
		ctx.lineWidth = 1.2 + (i % 3) * 0.6;
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.bezierCurveTo(85, y + Math.sin(i) * 6, 170, y - Math.cos(i) * 6, 256, y);
		ctx.stroke();
	}
	ctx.globalAlpha = 0.28;
	ctx.strokeStyle = borderHex;
	ctx.lineWidth = 8;
	ctx.strokeRect(4, 4, 248, 248);

	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = 4;
	return tex;
}

function playSpatialImpact(pos, intensity = 0.7) {
	if (xrKit?.audio) {
		xrKit.audio.playImpact('block', pos, intensity);
		return;
	}
	beep(320 + intensity * 180, 0.055);
}

function playUiSound(type = 'click', pos = null, fallbackFreq = 520) {
	if (xrKit?.audio) {
		xrKit.audio.playUi(type, pos);
		return;
	}
	beep(fallbackFreq, 0.065);
}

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

	if (!woodBlockTex) woodBlockTex = createWoodTexture('#ffffff', '#cbd5e1', '#1e293b');
	const mat = new THREE.MeshStandardMaterial({
		color: colorHex,
		map: woodBlockTex,
		roughness: 0.42,
		metalness: 0.08,
	});
	xrKit?.mr?.applyDepthOcclusion?.(mat);

	const mesh = new THREE.Mesh(geo, mat);
	mesh.castShadow = true;
	mesh.receiveShadow = true;
	mesh.userData = {
		isBlock: true,
		shape,
		halfH: h / 2,
		halfW: w / 2,
		halfD: d / 2,
		radius: Math.hypot(w, h, d) * 0.46,
		mass: Math.max(0.25, w * h * d * 120),
		vel: new THREE.Vector3(),
		angVel: new THREE.Vector3(),
		vy: 0,
		held: false,
		spawnT: 0,
		lastClackMs: 0,
	};
	return mesh;
}

function getRotatedHalfExtents(block) {
	const { halfW, halfH, halfD } = block.userData;
	tmpMat4.makeRotationFromQuaternion(block.quaternion);
	const e = tmpMat4.elements;
	const ex = Math.abs(e[0]) * halfW + Math.abs(e[4]) * halfH + Math.abs(e[8]) * halfD;
	const ey = Math.abs(e[1]) * halfW + Math.abs(e[5]) * halfH + Math.abs(e[9]) * halfD;
	const ez = Math.abs(e[2]) * halfW + Math.abs(e[6]) * halfH + Math.abs(e[10]) * halfD;
	return { ex, ey, ez };
}

function getSupportInfo(block, ext) {
	const x = block.position.x;
	const z = block.position.z;
	let supportY = 0; // Real/virtual floor baseline
	let supportBlock = null;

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

	// Check other placed blocks below for clean stacking using rotated extents!
	for (const other of blocks) {
		if (other === block || other.userData.held) continue;
		const oExt = getRotatedHalfExtents(other);
		const dx = Math.abs(x - other.position.x);
		const dz = Math.abs(z - other.position.z);
		const overlapX = ext.ex + oExt.ex - 0.015;
		const overlapZ = ext.ez + oExt.ez - 0.015;
		const topOfOther = other.position.y + oExt.ey;
		if (dx < overlapX && dz < overlapZ && topOfOther <= block.position.y + 0.06 && topOfOther > supportY) {
			supportY = topOfOther;
			supportBlock = other;
		}
	}

	return { targetY: supportY + ext.ey, supportY, supportBlock };
}

function updateHud(force = false) {
	if (!hudText) return;
	const now = performance.now();
	if (!force && now - lastHudSyncMs < 180) return;

	let maxTop = 0;
	for (const b of blocks) {
		const ext = getRotatedHalfExtents(b);
		const top = b.position.y + ext.ey;
		if (top > maxTop) maxTop = top;
	}
	const currentShape = SHAPES[shapeIdx].label;
	const warnLine = mrLightWarn ? `\n${mrLightWarn}` : '';
	const usingHands = xrKit?.hands?.isUsingHands?.();
	const controlsHint = usingHands
		? `Forma: ${currentShape} (Pellizco medio izq.) · Nuevo: Pellizco medio der. · Agarrar: Puño/Pellizco · Menú: Palma izq.`
		: `Forma: ${currentShape} (B) · Agarrar/Arrojar: Grip/Gatillo · Nuevo: A · Borrar: X · Menú: Y`;
	const nextText = `Bloques: ${blocks.length}  ·  Torre: ${maxTop.toFixed(2)}m\n${controlsHint}${warnLine}`;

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
	playUiSound('confirm', pos, 640);
	updateHud(true);
	return mesh;
}

function resetAllBlocks(scene) {
	for (const b of blocks) {
		scene.remove(b);
		b.geometry?.dispose?.();
		b.material?.dispose?.();
	}
	blocks.length = 0;
	heldByHand.left = null;
	heldByHand.right = null;
	const prevShape = shapeIdx;
	shapeIdx = 0;
	spawnBlockAt(scene, new THREE.Vector3(-0.24, 0.86, -0.75));
	shapeIdx = 1;
	spawnBlockAt(scene, new THREE.Vector3(0.02, 0.86, -0.75));
	shapeIdx = 2;
	spawnBlockAt(scene, new THREE.Vector3(0.28, 0.92, -0.75));
	shapeIdx = prevShape;
	updateHud(true);
}

function setupScene(globals) {
	const { scene, camera, renderer } = globals;

	hemiLightRef = new THREE.HemisphereLight(0xeef6ff, 0x334155, 0.72);
	scene.add(hemiLightRef);

	dirLightRef = new THREE.DirectionalLight(0xffffff, 1.15);
	dirLightRef.position.set(2.8, 5.8, 3.6);
	dirLightRef.castShadow = true;
	dirLightRef.shadow.mapSize.set(1024, 1024);
	dirLightRef.shadow.camera.left = -3.5;
	dirLightRef.shadow.camera.right = 3.5;
	dirLightRef.shadow.camera.top = 3.5;
	dirLightRef.shadow.camera.bottom = -3.5;
	dirLightRef.shadow.camera.near = 0.5;
	dirLightRef.shadow.camera.far = 16;
	dirLightRef.shadow.bias = -0.0005;
	scene.add(dirLightRef);

	// Virtual room table + floor grid (automatically hidden in MR passthrough!)
	virtualRoomGroup = new THREE.Group();
	const grid = new THREE.GridHelper(8, 16, 0x3b82f6, 0x243045);
	virtualRoomGroup.add(grid);

	tableWoodTex = createWoodTexture('#5c4632', '#3f2e20', '#2b1e14');
	const table = new THREE.Mesh(
		new THREE.BoxGeometry(1.4, 0.06, 0.8),
		new THREE.MeshStandardMaterial({ map: tableWoodTex, roughness: 0.62, metalness: 0.05 }),
	);
	table.position.set(0, 0.75, -0.75);
	table.castShadow = false;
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
	hudText.fontSize = 0.046;
	hudText.maxWidth = 1.9;
	hudText.font = 'assets/SpaceMono-Bold.ttf';
	hudText.position.set(0, 1.56, -1.35);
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
			detectedWalls.length = 0;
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
		playUiSound('click', null, 480);
		updateHud(true);
	});

	document.getElementById('btn-clear')?.addEventListener('click', () => {
		for (const b of blocks) {
			scene.remove(b);
			b.geometry?.dispose?.();
			b.material?.dispose?.();
		}
		blocks.length = 0;
		playUiSound('close', null, 240);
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
			const permMod = await import(/* webpackIgnore: true */ '/shared/xr-permissions.js');
			permMod.mountPermissionsButton({
				gameId: 'bloques-mr',
				gameTitle: 'Bloques MR',
				anchorSelector: '#overlay-bar a[href="/"]',
			});
		} catch (err) {
			console.warn('[bloques-mr] Sin panel de permisos:', err?.message || err);
		}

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

		try {
			const kitMod = await import(/* webpackIgnore: true */ '/shared/xr-kit.js');
			xrKit = kitMod.createSharedXRExperience(THREE, {
				renderer,
				scene,
				camera,
				playerRig: globals.player,
				gameId: 'bloques-mr',
				gameTitle: 'Bloques MR',
				environment: 'room',
				handTheme: 'cyan',
				directionalLight: dirLightRef,
				hemisphereLight: hemiLightRef,
				floorY: 0,
				enableLocomotion: false,
				mapLoader: sharedMapApi,
				onboardingSteps: [
					{
						id: 'spawn',
						title: 'Creá un bloque',
						body: 'Presioná el botón A para aparecer un bloque en tu espacio real.',
						check: (c) => c.anyButtonAPressed,
					},
					{
						id: 'grab',
						title: 'Agarrá y mové bloques',
						body: 'Usá Gatillo o Agarre (o puño con manos) para mover y rotar con el joystick.',
						check: (c) => c.anyTriggerPressed || c.anyGripPressed || c.anyPinch,
					},
					{
						id: 'tools',
						title: 'Formas y Menú',
						body: 'B cambia la forma · X borra · Y o palma izquierda abre el Menú Universal.',
					},
				],
				extraMenuActions: [
					{
						id: 'spawn',
						label: '➕ Nuevo bloque',
						onClick: () => {
							camera.getWorldPosition(tmpCamPos);
							camera.getWorldQuaternion(tmpQuat);
							tmpDir.set(0, -0.05, -0.55).applyQuaternion(tmpQuat);
							spawnBlockAt(scene, tmpCamPos.add(tmpDir));
						},
					},
					{
						id: 'shape',
						label: `🔷 Forma: ${SHAPES[shapeIdx].label}`,
						closeAfter: false,
						onClick: () => {
							shapeIdx = (shapeIdx + 1) % SHAPES.length;
							updateHud(true);
							xrKit?.toast?.show(`Forma: ${SHAPES[shapeIdx].label}`, 1.6);
						},
					},
					{
						id: 'clear',
						label: '🧹 Limpiar todo',
						onClick: () => {
							for (const b of blocks) {
								scene.remove(b);
								b.geometry?.dispose?.();
								b.material?.dispose?.();
							}
							blocks.length = 0;
							updateHud(true);
						},
					},
				],
				onRestart: () => resetAllBlocks(scene),
				onMapChange: async (nextMapId) => {
					if (!sharedMapApi) return;
					if (!nextMapId) {
						sharedMapApi.unloadSharedMap(scene);
						activeSharedMap = null;
						virtualRoomGroup.visible = !isMRActive;
					} else {
						activeSharedMap = await sharedMapApi.loadSharedMap(scene, nextMapId, {
							renderer,
							camera,
							THREE,
							defaultObjects: [virtualRoomGroup],
						});
					}
				},
			});
			globals.xrKit = xrKit;
			for (const b of blocks) {
				xrKit.mr?.applyDepthOcclusion?.(b.material);
			}
			if (globals.activeSession) {
				xrKit.onSessionStart(globals.activeSession, globals.isMR);
			}
		} catch (err) {
			console.warn('[bloques-mr] Sin XR Kit compartido:', err?.message || err);
		}
	})();
}

let lastPlaneScan = 0;
function updateRealPlanes(xrFrame, renderer, now) {
	if (!xrFrame?.detectedPlanes || now - lastPlaneScan < 900) return;
	lastPlaneScan = now;
	try {
		const refSpace = renderer.xr.getReferenceSpace();
		const realPlanes = [];
		const realWalls = [];
		const mat = new THREE.Matrix4();
		xrFrame.detectedPlanes.forEach((plane) => {
			if (!plane.polygon || plane.polygon.length < 3) return;
			const pose = xrFrame.getPose(plane.planeSpace, refSpace);
			if (!pose) return;
			mat.fromArray(pose.transform.matrix);

			if (plane.orientation === 'horizontal') {
				let minX = Infinity,
					maxX = -Infinity,
					minZ = Infinity,
					maxZ = -Infinity,
					y = 0;
				for (const p of plane.polygon) {
					const wp = new THREE.Vector3(p.x, 0, p.z).applyMatrix4(mat);
					minX = Math.min(minX, wp.x);
					maxX = Math.max(maxX, wp.x);
					minZ = Math.min(minZ, wp.z);
					maxZ = Math.max(maxZ, wp.z);
					y = wp.y;
				}
				realPlanes.push({ minX, maxX, minZ, maxZ, y, virtual: false });
			} else if (plane.orientation === 'vertical') {
				const q = pose.transform.orientation;
				const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).normalize();
				const point = new THREE.Vector3().setFromMatrixPosition(mat);
				let minY = Infinity,
					maxY = -Infinity,
					maxSpan = 0;
				for (const p of plane.polygon) {
					const wp = new THREE.Vector3(p.x, 0, p.z).applyMatrix4(mat);
					minY = Math.min(minY, wp.y);
					maxY = Math.max(maxY, wp.y);
					maxSpan = Math.max(maxSpan, Math.hypot(wp.x - point.x, wp.z - point.z));
				}
				realWalls.push({ normal, point, minY, maxY, maxSpan });
			}
		});
		if (realPlanes.length > 0) {
			detectedSurfaces.length = 0;
			detectedSurfaces.push(...realPlanes);
		}
		detectedWalls.length = 0;
		detectedWalls.push(...realWalls);
	} catch {
		// Plane detection unsupported or unavailable
	}
}

function recordCtrlThrowSample(hand, pos, nowSec) {
	const arr = ctrlThrowHist[hand];
	arr.push({ t: nowSec, pos: pos.clone() });
	if (arr.length > 10) arr.shift();
}

function computeCtrlThrowVelocity(hand) {
	const arr = ctrlThrowHist[hand];
	if (arr.length < 2) return new THREE.Vector3();
	const latest = arr[arr.length - 1];
	const cutoff = latest.t - 0.085;
	const vel = new THREE.Vector3();
	let wSum = 0;
	for (let i = 1; i < arr.length; i++) {
		const a = arr[i - 1];
		const b = arr[i];
		if (b.t < cutoff) continue;
		const dt = b.t - a.t;
		if (dt < 0.002 || dt > 0.06) continue;
		const w = i / arr.length;
		vel.x += ((b.pos.x - a.pos.x) / dt) * w;
		vel.y += ((b.pos.y - a.pos.y) / dt) * w;
		vel.z += ((b.pos.z - a.pos.z) / dt) * w;
		wSum += w;
	}
	return wSum > 0 ? vel.divideScalar(wSum) : new THREE.Vector3();
}

function handleTrackedHand(side, hand, delta, scene) {
	if (!hand?.active) return;
	if (xrKit?.menu?.isOpen) return;

	const currentHeld = heldByHand[side];

	// Middle-finger pinch gesture actions
	if (hand.middlePinchJustStarted) {
		if (side === 'right') {
			const spawnPos = hand.palmPos.clone().addScaledVector(hand.palmNormal, 0.14);
			spawnBlockAt(scene, spawnPos);
		} else {
			shapeIdx = (shapeIdx + 1) % SHAPES.length;
			playUiSound('click', hand.palmPos, 480);
			xrKit?.toast?.show(`Forma: ${SHAPES[shapeIdx].label}`, 1.5);
			updateHud(true);
		}
	}

	const grabActive = hand.gripping || hand.pinching;

	if (grabActive && !currentHeld) {
		// 1. Direct proximity grab (natural hand grab!)
		let bestBlock = null;
		let bestDist = 0.17;
		for (const b of blocks) {
			if (b.userData.held) continue;
			const d = b.position.distanceTo(hand.palmPos);
			if (d < bestDist) {
				bestDist = d;
				bestBlock = b;
			}
		}
		if (bestBlock) {
			bestBlock.userData.held = true;
			bestBlock.userData.vel.set(0, 0, 0);
			bestBlock.userData.angVel.set(0, 0, 0);
			const relPos = bestBlock.position.clone().sub(hand.palmPos).applyQuaternion(hand.palmQuat.clone().invert());
			const relQuat = hand.palmQuat.clone().invert().multiply(bestBlock.quaternion);
			heldByHand[side] = { block: bestBlock, mode: 'direct', relPos, relQuat, isTrackedHand: true };
			playUiSound('poke', bestBlock.position, 760);
		} else if (hand.pinchJustStarted) {
			// 2. Telekinetic pinch-ray grab at distance
			raycaster.ray.copy(hand.aimRay);
			const hits = raycaster.intersectObjects(blocks, false);
			if (hits.length > 0) {
				const block = hits[0].object;
				if (!block.userData.held) {
					block.userData.held = true;
					block.userData.vel.set(0, 0, 0);
					block.userData.angVel.set(0, 0, 0);
					heldByHand[side] = {
						block,
						mode: 'ray',
						dist: Math.max(0.24, Math.min(2.6, hits[0].distance)),
						isTrackedHand: true,
					};
					xrKit?.hands?.setRayHit?.(side, hits[0].distance, hits[0].point);
					playUiSound('poke', hits[0].point, 760);
				}
			}
		}
	} else if (!grabActive && currentHeld?.isTrackedHand) {
		const b = currentHeld.block;
		b.userData.held = false;
		const vThrow = hand.getThrowVelocity();
		b.userData.vel.copy(vThrow).clampLength(0, 12);
		b.userData.angVel.copy(hand.angularVelocity).multiplyScalar(0.65).clampLength(0, 12);
		heldByHand[side] = null;
		playUiSound('click', b.position, 420);
		updateHud(true);
	}

	if (heldByHand[side]?.isTrackedHand) {
		const item = heldByHand[side];
		if (item.mode === 'direct') {
			tmpTarget.copy(item.relPos).applyQuaternion(hand.palmQuat).add(hand.palmPos);
			item.block.position.lerp(tmpTarget, Math.min(1, delta * 24));
			tmpQuat.copy(hand.palmQuat).multiply(item.relQuat);
			item.block.quaternion.slerp(tmpQuat, Math.min(1, delta * 24));
		} else {
			tmpTarget.copy(hand.aimOrigin).addScaledVector(hand.aimDir, item.dist);
			item.block.position.lerp(tmpTarget, Math.min(1, delta * 18));
		}
		updateHud(false);
	}
}

function handleControllerHand(hand, ctrl, delta, scene, nowSec) {
	const { gamepad, raySpace } = ctrl;
	if (!raySpace || ctrl.isHand) return;
	if (xrKit?.menu?.isOpen) return;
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
		playUiSound('click', null, 480);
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
			target.geometry?.dispose?.();
			target.material?.dispose?.();
			playUiSound('close', hits[0].point, 260);
			updateHud(true);
		}
	}

	// Note: Left Y button is reserved cleanly for Universal VR Menu (handled in xrKit.menu)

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
				block.userData.vel.set(0, 0, 0);
				block.userData.angVel.set(0, 0, 0);
				ctrlThrowHist[hand].length = 0;
				heldByHand[hand] = {
					block,
					mode: 'ray',
					dist: Math.max(0.28, Math.min(2.4, hits[0].distance)),
					isTrackedHand: false,
				};
				playUiSound('poke', hits[0].point, 760);
				gamepad?.pulse(0.35, 45);
			}
		}
	} else if (!gripHeld && currentHeld && !currentHeld.isTrackedHand) {
		const b = currentHeld.block;
		b.userData.held = false;
		const vThrow = computeCtrlThrowVelocity(hand);
		b.userData.vel.copy(vThrow).clampLength(0, 12);
		heldByHand[hand] = null;
		playUiSound('click', b.position, 420);
		updateHud(true);
	}

	// Move & rotate held block smoothly
	if (heldByHand[hand] && !heldByHand[hand].isTrackedHand) {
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
		recordCtrlThrowSample(hand, item.block.position, nowSec);
		updateHud(false);
	}
}

function stepPhysics(delta, nowMs) {
	let moved = false;
	const n = blocks.length;

	// 1. Integrate velocities, rotations & support collisions
	for (let i = 0; i < n; i++) {
		const b = blocks[i];
		const ud = b.userData;

		if (ud.spawnT < 1) {
			ud.spawnT = Math.min(1, ud.spawnT + delta / 0.22);
			const t = ud.spawnT;
			const s = 1 + 0.14 * Math.sin(t * Math.PI) * (1 - t);
			b.scale.setScalar(THREE.MathUtils.lerp(0.05, 1, t) * s);
		}
		if (ud.held) continue;

		ud.vel.y -= 9.8 * delta;
		b.position.addScaledVector(ud.vel, delta);

		// Angular velocity integration
		const angSpeed = ud.angVel.length();
		if (angSpeed > 0.002) {
			tmpAxis.copy(ud.angVel).divideScalar(angSpeed);
			tmpDeltaQuat.setFromAxisAngle(tmpAxis, angSpeed * delta);
			b.quaternion.premultiply(tmpDeltaQuat).normalize();
			ud.angVel.multiplyScalar(Math.exp(-2.8 * delta));
		}

		const ext = getRotatedHalfExtents(b);
		const { targetY, supportBlock } = getSupportInfo(b, ext);

		// Vertical wall plane collisions (MR)
		for (const wall of detectedWalls) {
			if (b.position.y + ext.ey < wall.minY || b.position.y - ext.ey > wall.maxY) continue;
			const dist = tmpDiff.subVectors(b.position, wall.point).dot(wall.normal);
			const minClear = ext.ex * Math.abs(wall.normal.x) + ext.ez * Math.abs(wall.normal.z);
			if (Math.abs(dist) < minClear && tmpDiff.length() < wall.maxSpan + 0.35) {
				const sign = dist >= 0 ? 1 : -1;
				b.position.addScaledVector(wall.normal, (minClear - Math.abs(dist)) * sign);
				const vn = ud.vel.dot(wall.normal);
				if (vn * sign < 0) {
					ud.vel.addScaledVector(wall.normal, -1.28 * vn);
					if (Math.abs(vn) > 0.65 && nowMs - ud.lastClackMs > 90) {
						ud.lastClackMs = nowMs;
						playSpatialImpact(b.position, Math.min(1, Math.abs(vn) / 5));
					}
				}
			}
		}

		if (b.position.y <= targetY) {
			const impactV = -ud.vel.y;
			b.position.y = targetY;

			if (impactV > 0.65) {
				ud.vel.y = impactV * 0.26;
				if (nowMs - ud.lastClackMs > 85) {
					ud.lastClackMs = nowMs;
					playSpatialImpact(b.position, Math.min(1, impactV / 4.5));
				}
				moved = true;
			} else {
				ud.vel.y = 0;
				// Check overhang topple torque when balanced on another block
				if (supportBlock) {
					const oExt = getRotatedHalfExtents(supportBlock);
					const offX = b.position.x - supportBlock.position.x;
					const offZ = b.position.z - supportBlock.position.z;
					if (Math.abs(offX) > oExt.ex * 0.88) {
						ud.angVel.z -= Math.sign(offX) * 4.5 * delta;
						ud.vel.x += Math.sign(offX) * 1.2 * delta;
					}
					if (Math.abs(offZ) > oExt.ez * 0.88) {
						ud.angVel.x += Math.sign(offZ) * 4.5 * delta;
						ud.vel.z += Math.sign(offZ) * 1.2 * delta;
					}
				}
			}

			// Surface friction
			const damp = Math.exp(-7.5 * delta);
			ud.vel.x *= damp;
			ud.vel.z *= damp;
			ud.angVel.multiplyScalar(Math.exp(-5.0 * delta));
		}
	}

	// 2. Pairwise Block-vs-Block 3D impulse collisions
	for (let i = 0; i < n; i++) {
		const a = blocks[i];
		const aExt = getRotatedHalfExtents(a);
		for (let j = i + 1; j < n; j++) {
			const b = blocks[j];
			if (a.userData.held && b.userData.held) continue;
			const bExt = getRotatedHalfExtents(b);

			const dx = b.position.x - a.position.x;
			const dy = b.position.y - a.position.y;
			const dz = b.position.z - a.position.z;

			const penX = aExt.ex + bExt.ex - Math.abs(dx);
			const penY = aExt.ey + bExt.ey - Math.abs(dy);
			const penZ = aExt.ez + bExt.ez - Math.abs(dz);

			if (penX <= 0.002 || penY <= 0.002 || penZ <= 0.002) continue;

			// Minimum penetration axis
			let nx = 0,
				ny = 0,
				nz = 0,
				pen = penX;
			if (penY < pen && penY <= penZ) {
				pen = penY;
				ny = dy >= 0 ? 1 : -1;
			} else if (penZ < pen) {
				pen = penZ;
				nz = dz >= 0 ? 1 : -1;
			} else {
				nx = dx >= 0 ? 1 : -1;
			}

			const invA = a.userData.held ? 0 : 1 / a.userData.mass;
			const invB = b.userData.held ? 0 : 1 / b.userData.mass;
			const invSum = invA + invB;
			if (invSum <= 0) continue;

			// Positional separation
			const corr = pen / invSum;
			if (!a.userData.held) {
				a.position.x -= nx * corr * invA;
				a.position.y -= ny * corr * invA;
				a.position.z -= nz * corr * invA;
			}
			if (!b.userData.held) {
				b.position.x += nx * corr * invB;
				b.position.y += ny * corr * invB;
				b.position.z += nz * corr * invB;
			}

			// Relative velocity along normal
			const rvx = b.userData.vel.x - a.userData.vel.x;
			const rvy = b.userData.vel.y - a.userData.vel.y;
			const rvz = b.userData.vel.z - a.userData.vel.z;
			const vn = rvx * nx + rvy * ny + rvz * nz;

			if (vn < 0) {
				const jImp = (-(1 + 0.25) * vn) / invSum;
				if (!a.userData.held) {
					a.userData.vel.x -= jImp * invA * nx;
					a.userData.vel.y -= jImp * invA * ny;
					a.userData.vel.z -= jImp * invA * nz;
				}
				if (!b.userData.held) {
					b.userData.vel.x += jImp * invB * nx;
					b.userData.vel.y += jImp * invB * ny;
					b.userData.vel.z += jImp * invB * nz;
				}

				// Off-center torque for dynamic toppling
				if (Math.abs(vn) > 0.35) {
					tmpLocal.set(dx, dy, dz).multiplyScalar(0.5);
					tmpAxis.set(nx, ny, nz).cross(tmpLocal);
					if (!b.userData.held) b.userData.angVel.addScaledVector(tmpAxis, Math.abs(vn) * 2.2);
					if (!a.userData.held) a.userData.angVel.addScaledVector(tmpAxis, -Math.abs(vn) * 2.2);
					if (nowMs - a.userData.lastClackMs > 90) {
						a.userData.lastClackMs = nowMs;
						b.userData.lastClackMs = nowMs;
						playSpatialImpact(b.position, Math.min(1, Math.abs(vn) / 4));
					}
					moved = true;
				}
			}
		}
	}

	if (moved) updateHud(true);
}

function onFrame(delta, time, globals, xrFrame) {
	const { scene, renderer, controllers, camera } = globals;
	const now = performance.now();
	const ctrlArray = [controllers.left?.raySpace, controllers.right?.raySpace].filter(Boolean);

	if (xrKit) {
		const refSpace = renderer.xr.isPresenting ? renderer.xr.getReferenceSpace() : null;
		xrKit.update(xrFrame, refSpace, delta, ctrlArray);
	}

	if (sharedMapApi?.updateSharedMapCalibrationVR(renderer.xr.getSession(), delta, { camera })) {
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
					updateHud(true);
				}
			}
		}
	}

	// Keep HUD gently facing viewer
	if (hudText && camera) {
		camera.getWorldPosition(tmpCamPos);
		hudText.lookAt(tmpCamPos.x, hudText.position.y, tmpCamPos.z);
	}

	// Hand Tracking & Controllers
	if (xrKit?.hands?.left?.active) handleTrackedHand('left', xrKit.hands.left, delta, scene);
	else if (controllers.left) handleControllerHand('left', controllers.left, delta, scene, time);

	if (xrKit?.hands?.right?.active) handleTrackedHand('right', xrKit.hands.right, delta, scene);
	else if (controllers.right) handleControllerHand('right', controllers.right, delta, scene, time);

	stepPhysics(delta, now);
}

init(setupScene, onFrame);
