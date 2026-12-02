export interface AccentPreset {
	name: string;
	hex: string;
}

export const DEFAULT_ACCENT = '#10b981';

export const ACCENT_PRESETS: AccentPreset[] = [
	{ name: 'Verde Esmeralda', hex: '#10b981' },
	{ name: 'Verde Lima', hex: '#22c55e' },
	{ name: 'Turquesa', hex: '#14b8a6' },
	{ name: 'Ciano', hex: '#06b6d4' },
	{ name: 'Azul Céu', hex: '#0ea5e9' },
	{ name: 'Índigo', hex: '#6366f1' },
	{ name: 'Violeta', hex: '#8b5cf6' },
	{ name: 'Rosa', hex: '#ec4899' },
	{ name: 'Âmbar', hex: '#f59e0b' },
	{ name: 'Vermelho', hex: '#ef4444' }
];

function hexToRgb(hex: string): [number, number, number] {
	const clean = hex.replace('#', '');
	const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
	const num = parseInt(full, 16);
	if (Number.isNaN(num)) return [16, 185, 129];
	return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
	const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	return (
		'#' +
		[clamp(r), clamp(g), clamp(b)]
			.map((v) => v.toString(16).padStart(2, '0'))
			.join('')
	);
}

function mixRgb(rgb: [number, number, number], target: [number, number, number], weight: number): [number, number, number] {
	return [
		rgb[0] + (target[0] - rgb[0]) * weight,
		rgb[1] + (target[1] - rgb[1]) * weight,
		rgb[2] + (target[2] - rgb[2]) * weight
	];
}

function mix(rgb: [number, number, number], target: [number, number, number], weight: number): string {
	const [r, g, b] = mixRgb(rgb, target, weight);
	return rgbToHex(r, g, b);
}

function relativeLuminance(rgb: [number, number, number]): number {
	const toLinear = (c: number) => {
		const s = c / 255;
		return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
	};
	return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
}

function contrastWithWhite(rgb: [number, number, number]): number {
	return 1.05 / (relativeLuminance(rgb) + 0.05);
}

/** Darkens an accent RGB color until it meets at least `minRatio` WCAG contrast against white text. */
function ensureContrastWithWhite(rgb: [number, number, number], minRatio: number): [number, number, number] {
	if (contrastWithWhite(rgb) >= minRatio) return rgb;
	let lo = 0;
	let hi = 1;
	for (let i = 0; i < 16; i++) {
		const mid = (lo + hi) / 2;
		if (contrastWithWhite(mixRgb(rgb, [0, 0, 0], mid)) >= minRatio) {
			hi = mid;
		} else {
			lo = mid;
		}
	}
	return mixRgb(rgb, [0, 0, 0], hi);
}

export function applyAccentTheme(hex: string) {
	if (typeof document === 'undefined') return;
	const validHex = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : DEFAULT_ACCENT;
	const rgb = hexToRgb(validHex);
	const accent600Rgb = ensureContrastWithWhite(mixRgb(rgb, [0, 0, 0], 0.22), 4.6);
	const accent700Rgb = ensureContrastWithWhite(mixRgb(accent600Rgb, [0, 0, 0], 0.22), 6.2);

	const root = document.documentElement;
	root.style.setProperty('--accent-300', mix(rgb, [255, 255, 255], 0.48));
	root.style.setProperty('--accent-400', mix(rgb, [255, 255, 255], 0.22));
	root.style.setProperty('--accent-500', validHex);
	root.style.setProperty('--accent-600', rgbToHex(accent600Rgb[0], accent600Rgb[1], accent600Rgb[2]));
	root.style.setProperty('--accent-700', rgbToHex(accent700Rgb[0], accent700Rgb[1], accent700Rgb[2]));
	root.style.setProperty('--accent-rgb', `${rgb[0]} ${rgb[1]} ${rgb[2]}`);

	try {
		localStorage.setItem('lizzart_accent', validHex);
	} catch {
		// ignore storage errors
	}
}
