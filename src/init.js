/**
 * Base adaptada de meta-quest/webxr-first-steps (MIT) para Bloques MR (Quest 3).
 * Incluye MR passthrough (immersive-ar), VR (immersive-vr), plane-detection e IWER en PC.
 */

import * as THREE from 'three';
import {
	estimateLightFromClock,
	getBloquesAdvice,
	getSourceLabel,
	loadSharedLightSample,
	measureRoomLightOnce,
	startAmbientLightSensor,
} from './light-advisor.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';

function createSafeGamepad(raw) {
	const prev = [];
	return {
		raw,
		update() {
			const btns = raw?.buttons;
			if (!btns) return;
			for (let i = 0; i < btns.length; i++) {
				const b = btns[i];
				const pressed = Boolean(b && (b.pressed || b.value > 0.5));
				if (!prev[i]) prev[i] = { prev: false, curr: false };
				prev[i].prev = prev[i].curr;
				prev[i].curr = pressed;
			}
		},
		isDown(idx) {
			return Boolean(prev[idx]?.curr);
		},
		wasClicked(idx) {
			return Boolean(prev[idx]?.curr && !prev[idx]?.prev);
		},
		axis(idx) {
			const axes = raw?.axes;
			if (!axes || idx < 0 || idx >= axes.length) return 0;
			const v = axes[idx];
			return Number.isFinite(v) ? v : 0;
		},
		pulse(strength = 0.35, durationMs = 45) {
			try {
				const act = raw?.hapticActuators?.[0];
				if (act && typeof act.pulse === 'function') {
					const p = act.pulse(strength, durationMs);
					if (p && typeof p.catch === 'function') p.catch(() => {});
				}
			} catch {
				// haptics optional
			}
		},
	};
}

export async function init(setupScene = () => {}, onFrame = () => {}) {
	let nativeAR = false;
	let nativeVR = false;

	if (navigator.xr) {
		nativeAR = await navigator.xr.isSessionSupported('immersive-ar').catch(() => false);
		nativeVR = await navigator.xr.isSessionSupported('immersive-vr').catch(() => false);
	}

	// Emulador IWER en PC cuando no hay visor nativo (lazy-loaded para no inflar Quest 3)
	if (!nativeAR && !nativeVR) {
		try {
			const [{ XRDevice, metaQuest3 }, { DevUI }] = await Promise.all([
				import('iwer'),
				import('@iwer/devui'),
			]);
			const xrDevice = new XRDevice(metaQuest3);
			xrDevice.installRuntime();
			xrDevice.fovy = (75 / 180) * Math.PI;
			xrDevice.ipd = 0;
			window.xrdevice = xrDevice;
			xrDevice.controllers.right.position.set(0.16, 1.4, -0.38);
			xrDevice.controllers.left.position.set(-0.16, 1.4, -0.38);
			new DevUI(xrDevice);
		} catch (err) {
			console.warn('[Bloques MR] IWER no disponible:', err);
		}
	}

	const container = document.getElementById('canvas-host') || document.body;

	const scene = new THREE.Scene();
	const virtualBg = new THREE.Color(0x131722);
	scene.background = virtualBg;

	const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.05, 80);
	camera.position.set(0, 1.55, 2.2);

	const controls = new OrbitControls(camera, container);
	controls.target.set(0, 0.8, -0.6);
	controls.enableDamping = true;
	controls.update();

	const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
	renderer.setSize(window.innerWidth, window.innerHeight);
	renderer.outputColorSpace = THREE.SRGBColorSpace;
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 1.05;
	renderer.xr.enabled = true;
	renderer.xr.setReferenceSpaceType('local-floor');
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFSoftShadowMap;
	container.appendChild(renderer.domElement);

	const environment = new RoomEnvironment(renderer);
	const pmremGenerator = new THREE.PMREMGenerator(renderer);
	scene.environment = pmremGenerator.fromScene(environment).texture;

	const player = new THREE.Group();
	scene.add(player);
	player.add(camera);

	const controllerModelFactory = new XRControllerModelFactory();
	const controllers = { left: null, right: null };
	const rayLineGeo = new THREE.BufferGeometry().setFromPoints([
		new THREE.Vector3(0, 0, 0),
		new THREE.Vector3(0, 0, -4),
	]);

	for (let i = 0; i < 2; i++) {
		const raySpace = renderer.xr.getController(i);
		const gripSpace = renderer.xr.getControllerGrip(i);
		const mesh = controllerModelFactory.createControllerModel(gripSpace);
		gripSpace.add(mesh);

		const rayLine = new THREE.Line(
			rayLineGeo,
			new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.8 }),
		);
		raySpace.add(rayLine);

		player.add(raySpace, gripSpace);
		raySpace.visible = false;
		gripSpace.visible = false;

		raySpace.addEventListener('connected', (e) => {
			const data = e.data;
			const isHand = Boolean(data?.hand);
			const handedness =
				data?.handedness === 'left' || data?.handedness === 'right'
					? data.handedness
					: i === 0
						? 'left'
						: 'right';
			raySpace.visible = !isHand;
			gripSpace.visible = !isHand;
			controllers[handedness] = {
				raySpace,
				gripSpace,
				rayLine,
				mesh,
				isHand,
				pinchHeld: false,
				source: data || null,
				gamepad: !isHand && data?.gamepad ? createSafeGamepad(data.gamepad) : null,
			};
		});

		raySpace.addEventListener('disconnected', (e) => {
			raySpace.visible = false;
			gripSpace.visible = false;
			const handedness =
				e.data?.handedness === 'left' || e.data?.handedness === 'right'
					? e.data.handedness
					: i === 0
						? 'left'
						: 'right';
			if (controllers[handedness]?.raySpace === raySpace) {
				controllers[handedness] = null;
			}
		});

		raySpace.addEventListener('selectstart', () => {
			const entry = Object.values(controllers).find((c) => c && c.raySpace === raySpace);
			if (entry) entry.pinchHeld = true;
		});
		raySpace.addEventListener('selectend', () => {
			const entry = Object.values(controllers).find((c) => c && c.raySpace === raySpace);
			if (entry) entry.pinchHeld = false;
		});
	}

	window.addEventListener('resize', () => {
		camera.aspect = window.innerWidth / window.innerHeight;
		camera.updateProjectionMatrix();
		renderer.setSize(window.innerWidth, window.innerHeight);
	});

	let xrLightProbe = null;
	let activeSession = null;
	const globals = {
		scene,
		camera,
		renderer,
		controls,
		player,
		controllers,
		isMR: false,
		virtualBg,
		xrKit: null,
		onSessionChange: null,
		onLightReport: null,
		get activeSession() {
			return activeSession;
		},
		exitSession() {
			if (activeSession) {
				activeSession.end().catch(() => {});
			}
		},
		getLightEstimate(xrFrame) {
			if (!xrLightProbe || !xrFrame?.getLightEstimate) return null;
			try {
				return xrFrame.getLightEstimate(xrLightProbe);
			} catch {
				return null;
			}
		},
	};

	async function startSession(mode) {
		if (!navigator.xr) return;
		const sessionInit = globals.xrKit?.buildXRSessionInit
			? globals.xrKit.buildXRSessionInit(mode, { optionalFeatures: ['plane-detection'] })
			: {
					optionalFeatures: [
						'local-floor',
						'bounded-floor',
						'plane-detection',
						'hand-tracking',
						'layers',
						...(mode === 'immersive-ar' ? ['light-estimation', 'mesh-detection', 'depth-sensing'] : []),
					],
				};
		const session = await navigator.xr.requestSession(mode, sessionInit);
		activeSession = session;
		xrLightProbe = null;
		if (mode === 'immersive-ar' && typeof session.requestLightProbe === 'function') {
			session
				.requestLightProbe()
				.then((probe) => {
					if (activeSession === session) xrLightProbe = probe;
				})
				.catch(() => {});
		}
		globals.isMR = mode === 'immersive-ar';
		scene.background = globals.isMR ? null : virtualBg;
		renderer.setClearAlpha(globals.isMR ? 0 : 1);
		player.position.set(0, 0, 0);
		player.rotation.set(0, 0, 0);
		globals.onSessionChange?.(true, globals.isMR);

		session.addEventListener('end', () => {
			activeSession = null;
			xrLightProbe = null;
			controllers.left = null;
			controllers.right = null;
			globals.isMR = false;
			scene.background = virtualBg;
			renderer.setClearAlpha(1);
			camera.position.set(0, 1.55, 2.2);
			controls.target.set(0, 0.8, -0.6);
			controls.update();
			globals.xrKit?.onSessionEnd?.();
			globals.onSessionChange?.(false, false);
		});

		await renderer.xr.setSession(session);
		try {
			renderer.xr.setFoveation?.(1.0);
		} catch {
			/* foveation optional */
		}
		await globals.xrKit?.onSessionStart?.(session, globals.isMR);
	}

	const btnMR = document.getElementById('btn-mr');
	const btnVR = document.getElementById('btn-vr');
	const statusEl = document.getElementById('xr-status');
	const lightBanner = document.getElementById('light-banner');
	const lightBadge = document.getElementById('light-badge');
	const lightSource = document.getElementById('light-source');
	const lightMeter = document.getElementById('light-meter');
	const lightScore = document.getElementById('light-score');
	const lightCopy = document.getElementById('light-copy');
	const btnMeasureLight = document.getElementById('btn-measure-light');
	const btnLightCta = document.getElementById('btn-light-cta');
	const btnLightToggle = document.getElementById('btn-light-toggle');
	const btnLightHide = document.getElementById('btn-light-hide');

	let currentLightReport = loadSharedLightSample() || estimateLightFromClock();
	let currentCtaId = null;

	function renderLightAdvisor(report = currentLightReport) {
		currentLightReport = report;
		const canMR = nativeAR || Boolean(window.xrdevice);
		const adv = getBloquesAdvice(report, { canMR });
		if (lightBanner) lightBanner.className = `light-banner tone-${adv.meta.tone}`;
		if (lightBadge) lightBadge.textContent = `${adv.meta.icon} ${adv.meta.label}`;
		if (lightSource) {
			lightSource.textContent =
				report.lux != null ? `${getSourceLabel(report.source)} · ${report.lux} lx` : getSourceLabel(report.source);
		}
		if (lightMeter) lightMeter.value = report.score;
		if (lightScore) lightScore.textContent = `${report.score}%`;
		if (lightCopy) {
			lightCopy.replaceChildren(
				document.createTextNode(adv.headline),
				Object.assign(document.createElement('small'), { textContent: adv.tip }),
			);
		}
		if (btnLightToggle) {
			btnLightToggle.textContent = `${adv.meta.icon} Luz: ${adv.meta.shortLabel} (${report.score}%)`;
		}
		currentCtaId = adv.cta?.id || null;
		if (btnLightCta) {
			if (adv.cta) {
				btnLightCta.hidden = false;
				btnLightCta.textContent = adv.cta.label;
			} else {
				btnLightCta.hidden = true;
			}
		}
		btnMR?.classList.toggle('is-recommended', adv.badgeTarget === 'mr' && !btnMR.disabled);
		btnVR?.classList.toggle('is-recommended', adv.badgeTarget === 'vr');
	}

	globals.reportLight = renderLightAdvisor;

	btnLightToggle?.addEventListener('click', () => {
		if (lightBanner) lightBanner.hidden = !lightBanner.hidden;
	});
	btnLightHide?.addEventListener('click', () => {
		if (lightBanner) lightBanner.hidden = true;
	});
	btnMeasureLight?.addEventListener('click', async () => {
		btnMeasureLight.disabled = true;
		btnMeasureLight.textContent = '⏳ Midiendo…';
		try {
			const measured = await measureRoomLightOnce();
			renderLightAdvisor(measured);
		} catch (err) {
			if (lightCopy) {
				lightCopy.textContent =
					err?.name === 'NotAllowedError'
						? 'Permiso de cámara denegado. Podés habilitar "Cámaras del visor" o entrar directo en VR.'
						: `No se pudo medir con cámara: ${err?.message || err}`;
			}
		} finally {
			btnMeasureLight.disabled = false;
			btnMeasureLight.textContent = '🔄 Re-medir luz';
		}
	});
	btnLightCta?.addEventListener('click', () => {
		if (currentCtaId === 'vr') btnVR?.click();
		else if (currentCtaId === 'mr') btnMR?.click();
	});

	if (btnMR) {
		btnMR.disabled = !nativeAR && !window.xrdevice;
		btnMR.addEventListener('click', () =>
			startSession('immersive-ar').catch((e) => {
				if (statusEl) statusEl.textContent = `MR no disponible: ${e.message}`;
			}),
		);
	}
	if (btnVR) {
		btnVR.addEventListener('click', () =>
			startSession('immersive-vr').catch((e) => {
				if (statusEl) statusEl.textContent = `VR no disponible: ${e.message}`;
			}),
		);
	}
	renderLightAdvisor(currentLightReport);
	startAmbientLightSensor((reading) => {
		if (currentLightReport.source !== 'camera') renderLightAdvisor(reading);
	});
	if (statusEl) {
		statusEl.textContent = nativeAR
			? '✅ Quest 3 detectado: tocá Entrar en MR para apilar bloques en tu habitación real.'
			: nativeVR
				? '✅ Visor VR listo.'
				: '💻 Modo PC / Celu activo (también tenés el emulador IWER abajo a la derecha).';
	}

	setupScene(globals);

	const clock = new THREE.Clock();
	renderer.setAnimationLoop((_t, xrFrame) => {
		const delta = Math.min(0.05, clock.getDelta());
		const time = clock.getElapsedTime();
		if (!renderer.xr.isPresenting) controls.update();
		try {
			Object.values(controllers).forEach((ctrl) => {
				if (ctrl?.gamepad) ctrl.gamepad.update();
			});
			onFrame(delta, time, globals, xrFrame);
		} catch (err) {
			console.error('[Bloques MR] Error en loop XR:', err);
		}
		renderer.render(scene, camera);
	});
}
