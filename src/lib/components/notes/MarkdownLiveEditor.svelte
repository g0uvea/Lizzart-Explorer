<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import {
		EditorView,
		Decoration,
		ViewPlugin,
		WidgetType,
		keymap,
		lineNumbers,
		highlightActiveLine,
		highlightActiveLineGutter,
		placeholder as cmPlaceholder,
		type DecorationSet,
		type ViewUpdate
	} from '@codemirror/view';
	import { EditorState, Compartment, RangeSetBuilder, Prec } from '@codemirror/state';
	import {
		defaultKeymap,
		history,
		historyKeymap,
		indentWithTab
	} from '@codemirror/commands';
	import { markdown } from '@codemirror/lang-markdown';

	interface Props {
		value: string;
		readonly?: boolean;
		livePreview?: boolean;
		placeholderText?: string;
		onChange: (nextValue: string) => void;
		onSave?: () => void;
	}

	let {
		value,
		readonly = false,
		livePreview = true,
		placeholderText = 'Comece a escrever em Markdown...',
		onChange,
		onSave
	}: Props = $props();

	let hostEl = $state<HTMLDivElement | null>(null);
	let view: EditorView | null = null;
	let lastExternalValue = '';

	const readonlyCompartment = new Compartment();
	const livePreviewCompartment = new Compartment();

	// =========================================================================
	// Interactive Widgets for Obsidian-style Live Preview
	// =========================================================================
	class CheckboxWidget extends WidgetType {
		checked: boolean;
		bracketFrom: number;

		constructor(checked: boolean, bracketFrom: number) {
			super();
			this.checked = checked;
			this.bracketFrom = bracketFrom;
		}

		eq(other: CheckboxWidget) {
			return this.checked === other.checked && this.bracketFrom === other.bracketFrom;
		}

		toDOM(editorView: EditorView) {
			const wrap = document.createElement('span');
			wrap.className = 'cm-md-checkbox-wrap';
			const input = document.createElement('input');
			input.type = 'checkbox';
			input.checked = this.checked;
			input.className = 'cm-md-checkbox';
			input.setAttribute('aria-label', this.checked ? 'Desmarcar tarefa' : 'Marcar tarefa');

			input.addEventListener('mousedown', (e) => {
				e.preventDefault();
				e.stopPropagation();
			});
			input.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (editorView.state.readOnly) return;
				const nextChar = this.checked ? ' ' : 'x';
				editorView.dispatch({
					changes: {
						from: this.bracketFrom,
						to: this.bracketFrom + 1,
						insert: nextChar
					}
				});
			});

			wrap.appendChild(input);
			return wrap;
		}

		ignoreEvent() {
			return true;
		}
	}

	class BulletWidget extends WidgetType {
		eq() {
			return true;
		}
		toDOM() {
			const span = document.createElement('span');
			span.className = 'cm-md-bullet';
			span.textContent = '•';
			return span;
		}
	}

	class HrWidget extends WidgetType {
		eq() {
			return true;
		}
		toDOM() {
			const hr = document.createElement('span');
			hr.className = 'cm-md-hr';
			return hr;
		}
	}

	// =========================================================================
	// Live Preview Decoration Builder (Obsidian-style)
	// =========================================================================
	function buildLiveDecorations(editorView: EditorView): DecorationSet {
		const doc = editorView.state.doc;
		const activeLines = new Set<number>();

		if (editorView.hasFocus) {
			for (const range of editorView.state.selection.ranges) {
				const startLine = doc.lineAt(range.from).number;
				const endLine = doc.lineAt(range.to).number;
				for (let ln = startLine; ln <= endLine; ln++) {
					activeLines.add(ln);
				}
			}
		}

		// Track fenced code blocks across the document
		const fencedLines = new Set<number>();
		const fenceDelimiterLines = new Set<number>();
		let inFence = false;
		for (let i = 1; i <= doc.lines; i++) {
			const text = doc.line(i).text;
			if (/^\s*```/.test(text)) {
				fenceDelimiterLines.add(i);
				inFence = !inFence;
			} else if (inFence) {
				fencedLines.add(i);
			}
		}

		const items: Array<{ from: number; to: number; deco: Decoration }> = [];

		for (const { from, to } of editorView.visibleRanges) {
			let pos = from;
			while (pos <= to) {
				const line = doc.lineAt(pos);
				const ln = line.number;
				const text = line.text;
				const isActive = activeLines.has(ln);

				if (fenceDelimiterLines.has(ln)) {
					items.push({
						from: line.from,
						to: line.from,
						deco: Decoration.line({ class: 'cm-md-fence-delim' })
					});
					pos = line.to + 1;
					continue;
				}

				if (fencedLines.has(ln)) {
					items.push({
						from: line.from,
						to: line.from,
						deco: Decoration.line({ class: 'cm-md-codeblock' })
					});
					pos = line.to + 1;
					continue;
				}

				// Horizontal rule (---, ***, ___)
				if (!isActive && /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(text)) {
					items.push({
						from: line.from,
						to: line.to,
						deco: Decoration.replace({ widget: new HrWidget() })
					});
					pos = line.to + 1;
					continue;
				}

				// Headings (# .. ######)
				const headingMatch = text.match(/^(#{1,6})(\s+)/);
				if (headingMatch) {
					const level = headingMatch[1].length;
					items.push({
						from: line.from,
						to: line.from,
						deco: Decoration.line({ class: `cm-md-h cm-md-h${level}` })
					});
					if (!isActive) {
						items.push({
							from: line.from,
							to: line.from + headingMatch[0].length,
							deco: Decoration.replace({})
						});
					}
				}

				// Blockquote (> )
				const quoteMatch = text.match(/^(\s*>\s?)/);
				if (quoteMatch) {
					items.push({
						from: line.from,
						to: line.from,
						deco: Decoration.line({ class: 'cm-md-quote' })
					});
					if (!isActive) {
						items.push({
							from: line.from,
							to: line.from + quoteMatch[0].length,
							deco: Decoration.replace({})
						});
					}
				}

				// Task list (- [ ] / - [x])
				const taskMatch = text.match(/^(\s*)[-*+]\s+\[([ xX])\](\s+)/);
				if (taskMatch) {
					const indentLen = taskMatch[1].length;
					const checked = taskMatch[2].toLowerCase() === 'x';
					const bracketCharOffset = line.from + text.indexOf('[') + 1;
					if (checked) {
						items.push({
							from: line.from,
							to: line.from,
							deco: Decoration.line({ class: 'cm-md-task-done' })
						});
					}
					if (!isActive) {
						items.push({
							from: line.from + indentLen,
							to: line.from + taskMatch[0].length,
							deco: Decoration.replace({
								widget: new CheckboxWidget(checked, bracketCharOffset)
							})
						});
					}
				} else {
					// Unordered bullet (- / * / +)
					const bulletMatch = text.match(/^(\s*)([-*+])(\s+)/);
					if (bulletMatch && !isActive) {
						const indentLen = bulletMatch[1].length;
						items.push({
							from: line.from + indentLen,
							to: line.from + indentLen + bulletMatch[2].length,
							deco: Decoration.replace({ widget: new BulletWidget() })
						});
					}
				}

				// Inline Markdown decorations on inactive lines (avoiding overlapping ranges)
				if (!isActive) {
					const inlineMatches: Array<{
						start: number;
						end: number;
						kind: 'code' | 'bold' | 'italic' | 'strike' | 'link';
						openLen: number;
						closeLen: number;
					}> = [];

					// Order: inline code -> links -> bold -> strike -> italic
					const patterns: Array<{
						re: RegExp;
						kind: 'code' | 'bold' | 'italic' | 'strike' | 'link';
						openLen: number;
						closeLen: number;
					}> = [
						{ re: /`([^`\n]+)`/g, kind: 'code', openLen: 1, closeLen: 1 },
						{ re: /\[([^\]\n]+)\]\(([^)\n]+)\)/g, kind: 'link', openLen: 1, closeLen: 0 },
						{ re: /\*\*([^*\n]+)\*\*/g, kind: 'bold', openLen: 2, closeLen: 2 },
						{ re: /~~([^~\n]+)~~/g, kind: 'strike', openLen: 2, closeLen: 2 },
						{ re: /(?<!\*)\*([^*\n]+)\*(?!\*)/g, kind: 'italic', openLen: 1, closeLen: 1 }
					];

					const claimed: Array<[number, number]> = [];
					const isClaimed = (s: number, e: number) =>
						claimed.some(([cs, ce]) => s < ce && e > cs);

					for (const p of patterns) {
						let m: RegExpExecArray | null;
						while ((m = p.re.exec(text)) !== null) {
							const s = m.index;
							const e = s + m[0].length;
							if (isClaimed(s, e)) continue;
							claimed.push([s, e]);
							const closeLen =
								p.kind === 'link' ? m[0].length - (1 + m[1].length) : p.closeLen;
							inlineMatches.push({
								start: s,
								end: e,
								kind: p.kind,
								openLen: p.openLen,
								closeLen
							});
						}
					}

					for (const im of inlineMatches) {
						const absStart = line.from + im.start;
						const absEnd = line.from + im.end;
						const innerStart = absStart + im.openLen;
						const innerEnd = absEnd - im.closeLen;
						if (innerStart >= innerEnd) continue;

						items.push({ from: absStart, to: innerStart, deco: Decoration.replace({}) });
						items.push({
							from: innerStart,
							to: innerEnd,
							deco: Decoration.mark({ class: `cm-md-${im.kind}` })
						});
						items.push({ from: innerEnd, to: absEnd, deco: Decoration.replace({}) });
					}
				}

				pos = line.to + 1;
			}
		}

		// CodeMirror requires decorations sorted by `from` then `startSide`
		items.sort((a, b) => {
			if (a.from !== b.from) return a.from - b.from;
			return a.deco.startSide - b.deco.startSide;
		});

		const builder = new RangeSetBuilder<Decoration>();
		for (const item of items) {
			builder.add(item.from, item.to, item.deco);
		}
		return builder.finish();
	}

	const livePreviewPlugin = ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(editorView: EditorView) {
				this.decorations = buildLiveDecorations(editorView);
			}
			update(update: ViewUpdate) {
				if (
					update.docChanged ||
					update.viewportChanged ||
					update.selectionSet ||
					update.focusChanged
				) {
					this.decorations = buildLiveDecorations(update.view);
				}
			}
		},
		{ decorations: (v) => v.decorations }
	);

	// =========================================================================
	// Smart Markdown Enter Key (auto-continues lists & checklists)
	// =========================================================================
	function handleSmartEnter(editorView: EditorView): boolean {
		if (editorView.state.readOnly) return false;
		const sel = editorView.state.selection.main;
		if (!sel.empty) return false;

		const line = editorView.state.doc.lineAt(sel.from);
		const textBeforeCursor = line.text.slice(0, sel.from - line.from);

		// Empty list item -> exit list cleanly
		if (/^\s*(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+\.)\s*$/.test(line.text)) {
			editorView.dispatch({
				changes: { from: line.from, to: line.to, insert: '' },
				selection: { anchor: line.from }
			});
			return true;
		}

		const taskMatch = textBeforeCursor.match(/^(\s*[-*+]\s+\[)[ xX](\]\s+)/);
		if (taskMatch) {
			const insert = `\n${taskMatch[1]} ${taskMatch[2]}`;
			editorView.dispatch({
				changes: { from: sel.from, to: sel.to, insert },
				selection: { anchor: sel.from + insert.length }
			});
			return true;
		}

		const bulletMatch = textBeforeCursor.match(/^(\s*[-*+]\s+)/);
		if (bulletMatch) {
			const insert = `\n${bulletMatch[1]}`;
			editorView.dispatch({
				changes: { from: sel.from, to: sel.to, insert },
				selection: { anchor: sel.from + insert.length }
			});
			return true;
		}

		const numMatch = textBeforeCursor.match(/^(\s*)(\d+)(\.\s+)/);
		if (numMatch) {
			const nextNum = Number(numMatch[2]) + 1;
			const insert = `\n${numMatch[1]}${nextNum}${numMatch[3]}`;
			editorView.dispatch({
				changes: { from: sel.from, to: sel.to, insert },
				selection: { anchor: sel.from + insert.length }
			});
			return true;
		}

		return false;
	}

	// =========================================================================
	// Imperative Formatting Helpers (called by toolbar & shortcuts)
	// =========================================================================
	export function toggleWrap(prefix: string, suffix = prefix, fallbackText = 'texto') {
		if (!view || view.state.readOnly) return;
		const sel = view.state.selection.main;
		const selected = view.state.sliceDoc(sel.from, sel.to);

		if (selected.startsWith(prefix) && selected.endsWith(suffix) && selected.length >= prefix.length + suffix.length) {
			const unwrapped = selected.slice(prefix.length, selected.length - suffix.length);
			view.dispatch({
				changes: { from: sel.from, to: sel.to, insert: unwrapped },
				selection: { anchor: sel.from, head: sel.from + unwrapped.length }
			});
		} else {
			const inner = selected || fallbackText;
			const insert = `${prefix}${inner}${suffix}`;
			view.dispatch({
				changes: { from: sel.from, to: sel.to, insert },
				selection: {
					anchor: sel.from + prefix.length,
					head: sel.from + prefix.length + inner.length
				}
			});
		}
		view.focus();
	}

	export function toggleLinePrefix(prefix: string) {
		if (!view || view.state.readOnly) return;
		const doc = view.state.doc;
		const sel = view.state.selection.main;
		const startLine = doc.lineAt(sel.from).number;
		const endLine = doc.lineAt(sel.to).number;

		const changes: Array<{ from: number; to: number; insert: string }> = [];
		let allHavePrefix = true;
		for (let ln = startLine; ln <= endLine; ln++) {
			if (!doc.line(ln).text.startsWith(prefix)) {
				allHavePrefix = false;
				break;
			}
		}

		for (let ln = startLine; ln <= endLine; ln++) {
			const line = doc.line(ln);
			if (allHavePrefix) {
				changes.push({ from: line.from, to: line.from + prefix.length, insert: '' });
			} else {
				changes.push({ from: line.from, to: line.from, insert: prefix });
			}
		}

		view.dispatch({ changes });
		view.focus();
	}

	export function insertSnippet(snippet: string) {
		if (!view || view.state.readOnly) return;
		const sel = view.state.selection.main;
		view.dispatch({
			changes: { from: sel.from, to: sel.to, insert: snippet },
			selection: { anchor: sel.from + snippet.length }
		});
		view.focus();
	}

	export function focus() {
		view?.focus();
	}

	// =========================================================================
	// Editor Theme (Lizzart Dark Obsidian-style)
	// =========================================================================
	const lizzartTheme = EditorView.theme(
		{
			'&': {
				backgroundColor: 'transparent',
				color: '#e2e8f0',
				height: '100%',
				fontSize: '15px',
				fontFamily: 'var(--font-sans)'
			},
			'.cm-scroller': {
				overflow: 'auto',
				fontFamily: 'var(--font-sans)',
				lineHeight: '1.75',
				padding: '20px 0 120px 0'
			},
			'.cm-content': {
				maxWidth: '820px',
				margin: '0 auto',
				padding: '0 24px',
				caretColor: 'var(--accent-400)',
				userSelect: 'text',
				webkitUserSelect: 'text'
			},
			'.cm-gutters': {
				backgroundColor: 'transparent',
				borderRight: 'none',
				color: '#475569',
				fontFamily: 'var(--font-mono)',
				fontSize: '11px',
				paddingLeft: '8px',
				paddingRight: '8px',
				userSelect: 'none'
			},
			'.cm-activeLineGutter': {
				backgroundColor: 'transparent',
				color: 'var(--accent-400)',
				fontWeight: '600'
			},
			'.cm-activeLine': {
				backgroundColor: 'rgba(25, 37, 60, 0.45)',
				borderRadius: '6px'
			},
			'.cm-line': {
				padding: '2px 8px'
			},
			'&.cm-focused': {
				outline: 'none'
			},
			'&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
				backgroundColor: 'rgb(var(--accent-rgb) / 0.30) !important'
			},
			'.cm-cursor, .cm-dropCursor': {
				borderLeftColor: 'var(--accent-400)',
				borderLeftWidth: '2px'
			},
			'.cm-placeholder': {
				color: '#64748b',
				fontStyle: 'italic'
			},
			// Live Preview typography
			'.cm-md-h': {
				color: '#ffffff',
				fontWeight: '700',
				letterSpacing: '-0.02em'
			},
			'.cm-md-h1': {
				fontSize: '1.75em',
				lineHeight: '1.35',
				paddingTop: '10px',
				paddingBottom: '6px',
				borderBottom: '1px solid #1f2d45',
				marginBottom: '6px'
			},
			'.cm-md-h2': {
				fontSize: '1.4em',
				lineHeight: '1.4',
				paddingTop: '8px',
				paddingBottom: '2px'
			},
			'.cm-md-h3': {
				fontSize: '1.18em',
				lineHeight: '1.45',
				paddingTop: '4px'
			},
			'.cm-md-bold': {
				fontWeight: '700',
				color: '#ffffff'
			},
			'.cm-md-italic': {
				fontStyle: 'italic',
				color: '#cbd5e1'
			},
			'.cm-md-strike': {
				textDecoration: 'line-through',
				color: '#64748b'
			},
			'.cm-md-code': {
				fontFamily: 'var(--font-mono)',
				fontSize: '0.88em',
				backgroundColor: '#131c2e',
				border: '1px solid #233047',
				color: 'var(--accent-300)',
				padding: '1px 5px',
				borderRadius: '5px'
			},
			'.cm-md-link': {
				color: 'var(--accent-400)',
				textDecoration: 'underline',
				textUnderlineOffset: '3px'
			},
			'.cm-md-quote': {
				borderLeft: '3px solid var(--accent-500)',
				backgroundColor: 'rgba(19, 28, 46, 0.55)',
				color: '#cbd5e1',
				fontStyle: 'italic',
				paddingLeft: '14px !important',
				borderRadius: '0 6px 6px 0'
			},
			'.cm-md-codeblock': {
				fontFamily: 'var(--font-mono)',
				fontSize: '13px',
				backgroundColor: '#0e1525',
				color: '#e2e8f0'
			},
			'.cm-md-fence-delim': {
				fontFamily: 'var(--font-mono)',
				fontSize: '12px',
				color: '#64748b',
				backgroundColor: '#0e1525'
			},
			'.cm-md-task-done': {
				textDecoration: 'line-through',
				color: '#64748b'
			},
			'.cm-md-checkbox-wrap': {
				display: 'inline-flex',
				alignItems: 'center',
				verticalAlign: 'middle',
				marginRight: '8px'
			},
			'.cm-md-checkbox': {
				width: '15px',
				height: '15px',
				accentColor: 'var(--accent-500)',
				cursor: 'pointer'
			},
			'.cm-md-bullet': {
				color: 'var(--accent-400)',
				fontWeight: '700',
				marginRight: '6px'
			},
			'.cm-md-hr': {
				display: 'inline-block',
				width: '100%',
				height: '1px',
				backgroundColor: '#233047',
				verticalAlign: 'middle'
			}
		},
		{ dark: true }
	);

	onMount(() => {
		if (!hostEl) return;
		lastExternalValue = value || '';

		const state = EditorState.create({
			doc: lastExternalValue,
			extensions: [
				lineNumbers(),
				highlightActiveLineGutter(),
				highlightActiveLine(),
				history(),
				EditorView.lineWrapping,
				markdown(),
				lizzartTheme,
				cmPlaceholder(placeholderText),
				readonlyCompartment.of([
					EditorState.readOnly.of(readonly),
					EditorView.editable.of(!readonly)
				]),
				livePreviewCompartment.of(livePreview ? [livePreviewPlugin] : []),
				Prec.highest(
					keymap.of([
						{ key: 'Enter', run: handleSmartEnter },
						{
							key: 'Mod-s',
							run: () => {
								onSave?.();
								return true;
							}
						},
						{
							key: 'Mod-b',
							run: () => {
								toggleWrap('**', '**', 'negrito');
								return true;
							}
						},
						{
							key: 'Mod-i',
							run: () => {
								toggleWrap('*', '*', 'itálico');
								return true;
							}
						},
						{
							key: 'Mod-e',
							run: () => {
								toggleWrap('`', '`', 'código');
								return true;
							}
						},
						{
							key: 'Mod-k',
							run: () => {
								toggleWrap('[', '](https://)', 'link');
								return true;
							}
						}
					])
				),
				keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
				EditorView.updateListener.of((update) => {
					if (update.docChanged) {
						const next = update.state.doc.toString();
						lastExternalValue = next;
						onChange(next);
					}
				})
			]
		});

		view = new EditorView({
			state,
			parent: hostEl
		});
	});

	onDestroy(() => {
		view?.destroy();
		view = null;
	});

	// Sync external value changes (e.g., switching to another note)
	$effect(() => {
		const incoming = value || '';
		if (!view) return;
		const currentDoc = view.state.doc.toString();
		if (incoming !== currentDoc && incoming !== lastExternalValue) {
			lastExternalValue = incoming;
			view.dispatch({
				changes: { from: 0, to: currentDoc.length, insert: incoming }
			});
		}
	});

	// Sync readonly mode
	$effect(() => {
		const isRo = readonly;
		if (!view) return;
		view.dispatch({
			effects: readonlyCompartment.reconfigure([
				EditorState.readOnly.of(isRo),
				EditorView.editable.of(!isRo)
			])
		});
	});

	// Sync livePreview toggle
	$effect(() => {
		const isLive = livePreview;
		if (!view) return;
		view.dispatch({
			effects: livePreviewCompartment.reconfigure(isLive ? [livePreviewPlugin] : [])
		});
	});
</script>

<div bind:this={hostEl} class="h-full w-full overflow-hidden"></div>
