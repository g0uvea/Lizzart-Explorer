import type { StorageNode } from '$lib/types';

export interface TimelineDayGroup {
	dayKey: string;
	monthKey: string;
	year: number;
	showMonthHeader: boolean;
	monthHeading: string;
	shortMonthLabel: string;
	dayLabel: string;
	startIndex: number;
	items: StorageNode[];
}

export interface TimelineScrubberStop {
	dayKey: string;
	monthKey: string;
	year: number;
	shortMonthLabel: string;
	dayLabel: string;
	ratio: number;
	startIndex: number;
	isYearFirst: boolean;
}

export interface TimelineDayStop {
	dayKey: string;
	shortMonthLabel: string;
	dayLabel: string;
	ratio: number;
	startIndex: number;
}

export interface MediaTimelineIndex {
	allDayGroups: TimelineDayGroup[];
	scrubberStops: TimelineScrubberStop[];
	dayStops: TimelineDayStop[];
}

const monthFmtCache = new Map<string, Intl.DateTimeFormat>();
const monthShortYearFmtCache = new Map<string, Intl.DateTimeFormat>();
const dayShortFmtCache = new Map<string, Intl.DateTimeFormat>();
const dayFullFmtCache = new Map<string, Intl.DateTimeFormat>();

function getFmt(
	cache: Map<string, Intl.DateTimeFormat>,
	locale: string,
	opts: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
	let fmt = cache.get(locale);
	if (fmt) return fmt;
	try {
		fmt = new Intl.DateTimeFormat(locale, opts);
	} catch {
		fmt = new Intl.DateTimeFormat('en-US', opts);
	}
	cache.set(locale, fmt);
	return fmt;
}

function capitalize(str: string): string {
	return str ? str.charAt(0).toUpperCase() + str.slice(1) : str;
}

function getNodeDate(node: StorageNode): Date {
	const raw = node.updated_at || node.created_at;
	const d = new Date(raw);
	return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

function toLocalDayKey(d: Date): string {
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, '0');
	const day = String(d.getDate()).padStart(2, '0');
	return `${y}-${m}-${day}`;
}

export function buildMediaTimeline(nodes: StorageNode[], locale = 'pt-BR'): MediaTimelineIndex {
	const now = new Date();
	const currentYear = now.getFullYear();
	const todayKey = toLocalDayKey(now);
	const yesterday = new Date(now);
	yesterday.setDate(now.getDate() - 1);
	const yesterdayKey = toLocalDayKey(yesterday);

	const monthOnlyFmt = getFmt(monthFmtCache, locale, { month: 'long' });
	const monthShortYearFmt = getFmt(monthShortYearFmtCache, locale, {
		month: 'short',
		year: 'numeric'
	});
	const daySameYearFmt = getFmt(dayShortFmtCache, locale, {
		weekday: 'short',
		day: 'numeric',
		month: 'short'
	});
	const dayOtherYearFmt = getFmt(dayFullFmtCache, locale, {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		year: 'numeric'
	});

	const allDayGroups: TimelineDayGroup[] = [];
	let lastMonthKey = '';
	let lastDayKey = '';

	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i];
		const d = getNodeDate(node);
		const year = d.getFullYear();
		const monthKey = `${year}-${String(d.getMonth() + 1).padStart(2, '0')}`;
		const dayKey = toLocalDayKey(d);

		if (dayKey !== lastDayKey) {
			const showMonthHeader = monthKey !== lastMonthKey;
			const rawMonth = monthOnlyFmt.format(d);
			const monthHeading =
				year === currentYear ? capitalize(rawMonth) : `${capitalize(rawMonth)} de ${year}`;
			const shortMonthLabel = monthShortYearFmt.format(d);

			let dayLabel: string;
			if (dayKey === todayKey) {
				dayLabel = `Hoje · ${daySameYearFmt.format(d)}`;
			} else if (dayKey === yesterdayKey) {
				dayLabel = `Ontem · ${daySameYearFmt.format(d)}`;
			} else {
				dayLabel = year === currentYear ? daySameYearFmt.format(d) : dayOtherYearFmt.format(d);
			}

			allDayGroups.push({
				dayKey,
				monthKey,
				year,
				showMonthHeader,
				monthHeading,
				shortMonthLabel,
				dayLabel,
				startIndex: i,
				items: [node]
			});
			lastDayKey = dayKey;
			lastMonthKey = monthKey;
		} else {
			allDayGroups[allDayGroups.length - 1].items.push(node);
		}
	}

	const total = Math.max(1, nodes.length - 1);
	const scrubberStops: TimelineScrubberStop[] = [];
	const seenMonths = new Set<string>();
	const seenYears = new Set<number>();

	for (const grp of allDayGroups) {
		if (seenMonths.has(grp.monthKey)) continue;
		seenMonths.add(grp.monthKey);
		const isYearFirst = !seenYears.has(grp.year);
		seenYears.add(grp.year);
		scrubberStops.push({
			dayKey: grp.dayKey,
			monthKey: grp.monthKey,
			year: grp.year,
			shortMonthLabel: grp.shortMonthLabel,
			dayLabel: grp.dayLabel,
			ratio: nodes.length <= 1 ? 0 : grp.startIndex / total,
			startIndex: grp.startIndex,
			isYearFirst
		});
	}

	const dayStops: TimelineDayStop[] = allDayGroups.map((grp) => ({
		dayKey: grp.dayKey,
		shortMonthLabel: grp.shortMonthLabel,
		dayLabel: grp.dayLabel,
		ratio: nodes.length <= 1 ? 0 : grp.startIndex / total,
		startIndex: grp.startIndex
	}));

	return { allDayGroups, scrubberStops, dayStops };
}
