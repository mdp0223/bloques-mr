// Analizador de luminosidad para Bloques MR (Realidad Mixta y VR en Quest 3)

const SHARED_STORAGE_KEY = 'vr-hub.lastLightSample.v1';
const SHARED_TTL_MS = 5 * 60 * 1000;

export const LIGHT_LEVELS = {
	pitch_dark: {
		id: 'pitch_dark',
		icon: '🌑',
		label: 'Muy oscuro',
		shortLabel: 'Muy oscuro',
		tone: 'danger',
		poorForMR: true,
	},
	low_light: {
		id: 'low_light',
		icon: '🌆',
		label: 'Poca luz',
		shortLabel: 'Poca luz',
		tone: 'warn',
		poorForMR: true,
	},
	backlight: {
		id: 'backlight',
		icon: '🌤️',
		label: 'Contraluz fuerte',
		shortLabel: 'Contraluz',
		tone: 'warn',
		poorForMR: false,
	},
	overexposed: {
		id: 'overexposed',
		icon: '☀️',
		label: 'Exceso de luz / Reflejo',
		shortLabel: 'Mucha luz',
		tone: 'warn',
		poorForMR: true,
	},
	moderate: {
		id: 'moderate',
		icon: '💡',
		label: 'Luz moderada',
		shortLabel: 'Luz media',
		tone: 'info',
		poorForMR: false,
	},
	optimal: {
		id: 'optimal',
		icon: '✨',
		label: 'Luz óptima',
		shortLabel: 'Luz óptima',
		tone: 'good',
		poorForMR: false,
	},
};

const SOURCE_LABELS = {
	camera: 'Medición cámara',
	xr: 'Sensor luz MR',
	sensor: 'Sensor de luz',
	shared: 'Medición reciente',
	clock: 'Estimación horaria',
};

export function getSourceLabel(source) {
	return SOURCE_LABELS[source] || 'Análisis de luz';
}

function clamp(v, lo, hi) {
	return Math.max(lo, Math.min(hi, v));
}

function classifyMetrics({
	meanLuma,
	p10,
	p50,
	p90,
	darkRatio,
	brightRatio,
	clippedRatio = 0,
	meanSat = 0.25,
	iso = null,
}) {
	const contrast = Math.max(0, p90 - p10);
	const isoFactor = iso && iso >= 1600 ? 0.78 : iso && iso >= 800 ? 0.88 : 1;
	const effectiveLuma = meanLuma * isoFactor;
	const score = Math.round(clamp((effectiveLuma / 255) * 100, 0, 100));

	let level = 'optimal';
	if (effectiveLuma < 28 || (p50 < 24 && darkRatio > 0.7)) {
		level = 'pitch_dark';
	} else if (darkRatio > 0.25 && brightRatio > 0.16 && contrast > 150) {
		level = 'backlight';
	} else if (effectiveLuma > 215 || brightRatio > 0.42 || clippedRatio > 0.3) {
		level = 'overexposed';
	} else if (
		effectiveLuma < 64 ||
		(p50 < 56 && darkRatio > 0.46) ||
		(effectiveLuma < 78 && meanSat < 0.12 && contrast < 45)
	) {
		level = 'low_light';
	} else if (effectiveLuma < 102 || contrast < 36) {
		level = 'moderate';
	}

	return {
		level,
		score,
		meanLuma: Math.round(meanLuma),
		contrast: Math.round(contrast),
		iso: iso || null,
	};
}

let sampleCanvas = null;
let sampleCtx = null;

function analyzeVideoFrame(videoEl, track = null) {
	if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
		return null;
	}
	if (!sampleCanvas) {
		sampleCanvas = document.createElement('canvas');
		sampleCanvas.width = 64;
		sampleCanvas.height = 48;
		sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
	}
	const W = 64;
	const H = 48;
	sampleCtx.drawImage(videoEl, 0, 0, W, H);
	const data = sampleCtx.getImageData(0, 0, W, H).data;
	const hist = new Uint32Array(64);
	const total = W * H;

	let sumY = 0;
	let sumSat = 0;
	let darkPx = 0;
	let brightPx = 0;
	let clippedPx = 0;

	for (let i = 0; i < data.length; i += 4) {
		const r = data[i];
		const g = data[i + 1];
		const b = data[i + 2];
		const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
		sumY += y;
		hist[Math.min(63, y >> 2)]++;

		const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
		const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
		if (mx > 0) sumSat += (mx - mn) / mx;

		if (y < 34) darkPx++;
		if (y > 235) brightPx++;
		if (r > 248 && g > 248 && b > 248) clippedPx++;
	}

	let acc = 0;
	let p10 = 0;
	let p50 = 0;
	let p90 = 255;
	let got10 = false;
	let got50 = false;
	for (let b = 0; b < 64; b++) {
		acc += hist[b];
		const lumaVal = b * 4 + 2;
		if (!got10 && acc >= total * 0.1) {
			p10 = lumaVal;
			got10 = true;
		}
		if (!got50 && acc >= total * 0.5) {
			p50 = lumaVal;
			got50 = true;
		}
		if (acc >= total * 0.9) {
			p90 = lumaVal;
			break;
		}
	}

	let iso = null;
	try {
		const settings = track?.getSettings?.();
		if (typeof settings?.iso === 'number' && settings.iso > 0) iso = settings.iso;
	} catch {
		// track settings optional
	}

	return {
		...classifyMetrics({
			meanLuma: sumY / total,
			p10,
			p50,
			p90,
			darkRatio: darkPx / total,
			brightRatio: brightPx / total,
			clippedRatio: clippedPx / total,
			meanSat: sumSat / total,
			iso,
		}),
		source: 'camera',
		timestamp: Date.now(),
	};
}

export function analyzeLux(lux) {
	if (typeof lux !== 'number' || !Number.isFinite(lux) || lux < 0) return null;
	let level = 'optimal';
	let score = 70;
	if (lux < 15) {
		level = 'pitch_dark';
		score = Math.round(clamp((lux / 15) * 14, 2, 14));
	} else if (lux < 65) {
		level = 'low_light';
		score = Math.round(15 + ((lux - 15) / 50) * 18);
	} else if (lux < 220) {
		level = 'moderate';
		score = Math.round(34 + ((lux - 65) / 155) * 20);
	} else if (lux > 25000) {
		level = 'overexposed';
		score = 96;
	} else {
		level = 'optimal';
		score = Math.round(clamp(55 + (Math.log10(lux / 220) / 2.1) * 30, 55, 86));
	}
	return { level, score, lux: Math.round(lux), source: 'sensor', timestamp: Date.now() };
}

export function analyzeXRLightEstimate(lightEstimate) {
	if (!lightEstimate) return null;
	const sh = lightEstimate.sphericalHarmonicsCoefficients;
	const p = lightEstimate.primaryLightIntensity;
	let amb = 0;
	let pri = 0;
	if (sh && sh.length >= 3) {
		amb = Math.max(0, 0.2126 * sh[0] + 0.7152 * sh[1] + 0.0722 * sh[2]);
	}
	if (p) {
		pri = Math.max(0, 0.2126 * (p.x || 0) + 0.7152 * (p.y || 0) + 0.0722 * (p.z || 0));
	}
	const est = amb + pri * 0.45;
	if (est <= 0.0001) return null;

	let level = 'optimal';
	let score = 68;
	if (est < 0.08) {
		level = 'pitch_dark';
		score = Math.round(clamp((est / 0.08) * 14, 3, 14));
	} else if (est < 0.22) {
		level = 'low_light';
		score = Math.round(15 + ((est - 0.08) / 0.14) * 18);
	} else if (est < 0.45) {
		level = 'moderate';
		score = Math.round(35 + ((est - 0.22) / 0.23) * 20);
	} else if (est > 2.6) {
		level = 'overexposed';
		score = 95;
	} else {
		level = 'optimal';
		score = Math.round(clamp(56 + ((est - 0.45) / 2.15) * 30, 56, 86));
	}
	return { level, score, source: 'xr', timestamp: Date.now() };
}

export function estimateLightFromClock(date = new Date()) {
	const h = date.getHours() + date.getMinutes() / 60;
	let level = 'optimal';
	let score = 68;
	if (h >= 20.5 || h < 6.2) {
		level = 'low_light';
		score = 22;
	} else if (h < 8 || h >= 18.2) {
		level = 'moderate';
		score = 44;
	}
	return { level, score, source: 'clock', timestamp: Date.now() };
}

export function saveSharedLightSample(sample) {
	if (!sample || sample.source === 'clock') return;
	try {
		sessionStorage.setItem(
			SHARED_STORAGE_KEY,
			JSON.stringify({
				level: sample.level,
				score: sample.score,
				meanLuma: sample.meanLuma,
				contrast: sample.contrast,
				lux: sample.lux,
				source: sample.source,
				timestamp: sample.timestamp || Date.now(),
			}),
		);
	} catch {
		// storage unavailable
	}
}

export function loadSharedLightSample() {
	try {
		const raw = sessionStorage.getItem(SHARED_STORAGE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (!parsed || !LIGHT_LEVELS[parsed.level]) return null;
		if (Date.now() - (parsed.timestamp || 0) > SHARED_TTL_MS) return null;
		return { ...parsed, source: 'shared' };
	} catch {
		return null;
	}
}

export function createLightMonitor({ intervalMs = 2000, confirmCount = 2 } = {}) {
	let lastTick = 0;
	let current = null;
	let pendingLevel = null;
	let pendingHits = 0;
	let emaScore = null;

	function pushReading(raw) {
		if (!raw) return { changed: false, state: current };
		emaScore = emaScore == null ? raw.score : emaScore * 0.65 + raw.score * 0.35;
		const smoothed = { ...raw, score: Math.round(emaScore) };

		if (!current) {
			current = smoothed;
			saveSharedLightSample(current);
			return { changed: true, state: current };
		}
		if (smoothed.level === current.level) {
			current = smoothed;
			pendingLevel = null;
			pendingHits = 0;
			return { changed: false, state: current };
		}
		if (pendingLevel === smoothed.level) {
			pendingHits++;
		} else {
			pendingLevel = smoothed.level;
			pendingHits = 1;
		}
		if (pendingHits >= confirmCount) {
			current = smoothed;
			pendingLevel = null;
			pendingHits = 0;
			saveSharedLightSample(current);
			return { changed: true, state: current };
		}
		current = { ...current, score: smoothed.score, timestamp: smoothed.timestamp };
		return { changed: false, state: current };
	}

	return {
		sampleXR(lightEstimate, now = performance.now()) {
			if (now - lastTick < intervalMs) return { changed: false, state: current };
			lastTick = now;
			return pushReading(analyzeXRLightEstimate(lightEstimate));
		},
		reset() {
			lastTick = 0;
			current = null;
			pendingLevel = null;
			pendingHits = 0;
			emaScore = null;
		},
		getState: () => current,
	};
}

export async function measureRoomLightOnce() {
	if (!navigator.mediaDevices?.getUserMedia) {
		throw new Error('Este navegador no permite usar la cámara (requiere HTTPS).');
	}
	let stream;
	try {
		stream = await navigator.mediaDevices.getUserMedia({
			audio: false,
			video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
		});
	} catch {
		stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
	}

	const track = stream.getVideoTracks?.()[0] || null;
	const video = document.createElement('video');
	video.muted = true;
	video.playsInline = true;
	video.autoplay = true;
	video.srcObject = stream;

	try {
		await video.play().catch(() => {});
		for (let i = 0; i < 30 && !video.videoWidth; i++) {
			await new Promise((r) => setTimeout(r, 60));
		}
		await new Promise((r) => setTimeout(r, 380));
		const samples = [];
		for (let k = 0; k < 3; k++) {
			const s = analyzeVideoFrame(video, track);
			if (s) samples.push(s);
			if (k < 2) await new Promise((r) => setTimeout(r, 170));
		}
		if (!samples.length) throw new Error('No se obtuvo imagen de la cámara.');
		const last = samples[samples.length - 1];
		const final = {
			...last,
			score: Math.round(samples.reduce((a, s) => a + s.score, 0) / samples.length),
			source: 'camera',
			timestamp: Date.now(),
		};
		saveSharedLightSample(final);
		return final;
	} finally {
		video.srcObject = null;
		for (const t of stream.getTracks()) t.stop();
	}
}

export function startAmbientLightSensor(onReading) {
	if (typeof window === 'undefined' || !('AmbientLightSensor' in window)) return () => {};
	try {
		const sensor = new window.AmbientLightSensor({ frequency: 0.5 });
		sensor.addEventListener('reading', () => {
			const r = analyzeLux(sensor.illuminance);
			if (r) {
				saveSharedLightSample(r);
				onReading(r);
			}
		});
		sensor.addEventListener('error', () => {});
		sensor.start();
		return () => {
			try {
				sensor.stop();
			} catch {
				// ignore
			}
		};
	} catch {
		return () => {};
	}
}

export function getBloquesAdvice(report, { canMR = false } = {}) {
	const meta = LIGHT_LEVELS[report?.level] || LIGHT_LEVELS.moderate;
	const isClock = report?.source === 'clock';

	switch (meta.id) {
		case 'pitch_dark':
			return {
				meta,
				headline: 'Habitación muy oscura: MR y el tracking del Quest fallan sin luz.',
				tip: 'Prendé una lámpara suave y jugá ahora en VR (mesa virtual). Dejá MR para cuando haya buena luz.',
				cta: { id: 'vr', label: '🥽 Entrar en VR ahora' },
				badgeTarget: 'vr',
				xrShortTip: '🌑 Muy oscuro para MR · Prendé una luz o probá VR',
			};
		case 'low_light':
			return {
				meta,
				headline: isClock
					? 'Es de noche: con poca luz cuesta detectar mesas/planos en MR.'
					: 'Poca luz para MR: el passthrough y la detección de tu escritorio pierden precisión.',
				tip: 'Jugá ahora en VR (habitación virtual) y usá MR cuando haya mejor luz o prendiendo una lámpara.',
				cta: { id: 'vr', label: '🥽 Entrar en VR ahora' },
				badgeTarget: 'vr',
				xrShortTip: '🌆 Poca luz para planos MR · Prendé una luz o jugá VR',
			};
		case 'backlight':
			return {
				meta,
				headline: 'Contraluz fuerte en la habitación.',
				tip: 'Evitá mirar directo a una ventana muy brillante al escanear tu mesa en MR, o jugá en VR.',
				cta: { id: 'vr', label: '🥽 Entrar en VR' },
				badgeTarget: 'vr',
				xrShortTip: '🌤️ Contraluz fuerte · Cambiá de ángulo o usá VR',
			};
		case 'overexposed':
			return {
				meta,
				headline: 'Luz muy intensa o reflejo directo: puede encandilar las cámaras de tracking.',
				tip: 'Cambiá a un ambiente con luz pareja/sombra (cuidá los lentes del sol) o jugá en VR.',
				cta: { id: 'vr', label: '🥽 Entrar en VR' },
				badgeTarget: 'vr',
				xrShortTip: '☀️ Exceso de luz/reflejo · Buscá sombra o usá VR',
			};
		case 'moderate':
			return {
				meta,
				headline: isClock
					? 'Luz de atardecer/amanecer: medí la luz para ver si conviene MR o VR.'
					: 'Luz moderada: MR funciona, aunque una luz pareja sobre tu escritorio mejora los planos.',
				tip: 'Si los bloques no detectan tu mesa real, sumá luz al ambiente o pasá a VR.',
				cta: canMR ? { id: 'mr', label: '🪟 Probar MR' } : { id: 'vr', label: '🥽 Entrar en VR' },
				badgeTarget: canMR ? 'mr' : 'vr',
				xrShortTip: '',
			};
		case 'optimal':
		default:
			return {
				meta,
				headline: isClock
					? 'Horario diurno: tocá «Medir luz» para confirmar si tu habitación está ideal para MR.'
					: '¡Luz óptima para MR! Passthrough nítido y excelente detección de tu escritorio y piso.',
				tip: 'Aprovechá esta luz pareja para apilar bloques en tu habitación real (MR).',
				cta: !isClock && canMR ? { id: 'mr', label: '🪟 Entrar en MR ahora' } : null,
				badgeTarget: !isClock && canMR ? 'mr' : null,
				xrShortTip: '',
			};
	}
}
