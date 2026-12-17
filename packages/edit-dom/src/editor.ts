import {
  EditError,
  applyCommand,
  copyBlock,
  mapOffset,
  rootHeadingRefusal,
  type Command,
  type EditResult,
} from '@markmap/edit';
import type { MarkmapNode, Rect } from '@markmap/core';
import {
  labelText,
  nodeAtOffset,
  notesText,
  parseDocument,
  type Document as MarkdownDocument,
  type EditNode,
  type RandomSource,
} from '@markmap/model';
import { History } from './history';
import type { EditView, EditorChange, HistoryEntry, MarkmapEditorOptions } from './types';

const STYLE_ID = 'mm-editor-style';
const MODE_SELECT = 'mm-editor-mode-select';
const MODE_EDIT = 'mm-editor-mode-edit';
const EMPTY_LABEL = '\u200B';
const DRAG_THRESHOLD = 4;
const DRAG_EDGE = 60;
const DRAG_PAN_MAX = 14;
const DRAG_EXPAND_MS = 400;
const SNAP_BACK_MS = 140;
const CONNECT_HANDLE_SIZE = 12;
const CONNECT_HANDLE_HALF_SIZE = CONNECT_HANDLE_SIZE / 2;
const CONNECT_FOLD_HIT_RADIUS = 10;
const CONNECT_HANDLE_GAP = 2;

type CommandWithNode = Extract<Command, { node: string }>;
type CommandWithoutNode = {
  [K in CommandWithNode['type']]: Omit<Extract<CommandWithNode, { type: K }>, 'node'>;
}[CommandWithNode['type']];
const STYLE = `
.mm-editor-layer{position:absolute;inset:0;pointer-events:none;z-index:2}
.mm-editor-field{position:absolute;display:none;margin:0;padding:0 8px;border:0;background:transparent;color:inherit;font:inherit;line-height:1.25;text-align:center;white-space:pre-wrap;resize:none;overflow:hidden;outline:none;box-sizing:border-box;pointer-events:auto;transform-origin:top left}
.mm-editor-selection{position:absolute;display:none;pointer-events:none;box-sizing:border-box;border:2px solid var(--oc-focus,#0097e6);border-radius:6px}
.mm-editor-editing text{visibility:hidden}
.mm-editor-notes{position:absolute;display:flex;flex-direction:column;gap:8px;padding:10px;box-sizing:border-box;background:var(--oc-elevated,light-dark(#fff,#1f1f1f));color:var(--oc-fg,light-dark(#1f2328,#e6e3df));border:1px solid var(--oc-border,light-dark(rgba(0,0,0,.14),rgba(255,255,255,.16)));border-radius:var(--oc-radius,8px);box-shadow:0 10px 28px rgba(0,0,0,.18);pointer-events:auto;z-index:3;font:inherit;text-align:left;overflow:hidden}
.mm-editor-notes-header{display:flex;align-items:center;gap:6px;min-height:20px;padding:0 2px 8px;border-bottom:1px solid var(--oc-border,light-dark(rgba(0,0,0,.1),rgba(255,255,255,.12)))}
.mm-editor-notes-icon{flex:none;width:16px;height:16px;color:var(--oc-muted,light-dark(#656d76,#9aa0a6))}
.mm-editor-notes-title{font-size:.9em;font-weight:600;line-height:1.2}
.mm-editor-notes-label{margin-left:auto;color:var(--oc-muted,light-dark(#656d76,#9aa0a6));font-size:.75em;line-height:1.2;letter-spacing:.02em}
.mm-editor-notes-toolbar{display:flex;flex-wrap:wrap;gap:4px}
.mm-editor-notes-toolbar button{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:0;padding:0;border:1px solid transparent;border-radius:calc(var(--oc-radius,8px) - 2px);background:transparent;color:inherit;font:inherit;line-height:1;cursor:pointer}
.mm-editor-notes-toolbar button:hover{background:var(--oc-hover,light-dark(rgba(0,0,0,.06),rgba(255,255,255,.08)));border-color:var(--oc-border,light-dark(rgba(0,0,0,.14),rgba(255,255,255,.16)))}
.mm-editor-notes-toolbar button:focus-visible{outline:2px solid var(--oc-focus,#0097e6);outline-offset:1px}
.mm-editor-notes-toolbar svg{display:block;width:16px;height:16px}
.mm-editor-notes-field{flex:1 1 auto;min-height:96px;margin:0;padding:8px 10px;border:1px solid var(--oc-border,light-dark(rgba(0,0,0,.14),rgba(255,255,255,.16)));border-radius:calc(var(--oc-radius,8px) - 2px);background:var(--oc-bg,light-dark(#fff,#141414));color:inherit;font:inherit;line-height:1.45;resize:none;overflow:auto;outline:none;box-sizing:border-box}
.mm-editor-notes-field:focus{border-color:var(--oc-focus,#0097e6);box-shadow:0 0 0 2px color-mix(in srgb,var(--oc-focus,#0097e6) 20%,transparent)}
.mm-editor-drag-ghost{pointer-events:none}
.mm-editor-drag-ghost [data-key]{opacity:.92;filter:drop-shadow(0 6px 16px rgba(0,0,0,.28))}
.mm-editor-drag-source{opacity:.35}
.mm-editor-drop{position:absolute;display:none;pointer-events:none;box-sizing:border-box;z-index:2}
.mm-editor-drop-line{background:var(--oc-focus,#0097e6);border-radius:999px}
.mm-editor-drop-frame{border:2px solid var(--oc-focus,#0097e6);border-radius:8px}
.mm-editor-dragging{cursor:grabbing;user-select:none}
.mm-editor-connect-handle{position:absolute;display:none;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:var(--oc-focus,#0097e6);border:2px solid var(--oc-elevated,light-dark(#fff,#1f1f1f));box-shadow:0 1px 4px rgba(0,0,0,.24);cursor:crosshair;pointer-events:auto;z-index:4;box-sizing:border-box}
.mm-editor-connect-preview{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:3}
.mm-editor-connect-preview path{stroke:var(--oc-focus,#0097e6);stroke-width:2px;stroke-dasharray:4 4;fill:none}
.mm-editor-connect-preview .mm-editor-connect-arrow{fill:var(--oc-focus,#0097e6);stroke:none}
.mm-editor-connect-target{outline:2px dashed var(--oc-focus,#0097e6);outline-offset:2px}
.mm-editor-relation-selected .mm-relation-line{stroke:var(--oc-focus,#0097e6)!important;stroke-width:2.5px!important}
.mm-editor-relation-selected .mm-relation-arrow{fill:var(--oc-focus,#0097e6)!important}
.mm-editor-relation-selected .mm-relation-label rect{stroke:var(--oc-focus,#0097e6);stroke-width:2px}
.mm-editor-relation-field{position:absolute;display:none;min-width:60px;max-width:240px;height:24px;padding:2px 8px;margin:-12px 0 0 0;transform:translate(-50%,-50%);border:1px solid var(--oc-focus,#0097e6);border-radius:4px;background:var(--oc-elevated,light-dark(#fff,#1f1f1f));color:inherit;font:inherit;font-size:12px;line-height:20px;text-align:center;outline:none;box-shadow:0 2px 8px rgba(0,0,0,.18);pointer-events:auto;z-index:5;box-sizing:border-box}
`;
const styleUsers = new WeakMap<Document, number>();

type NoteFormat = 'bold' | 'italic' | 'code' | 'link' | 'quote' | 'block';

const NOTE_ICON = 'M3 13l1-3.4L11 2.6a1.7 1.7 0 0 1 2.4 2.4L6.4 12 3 13zM9.9 3.7l2.4 2.4';

const NOTE_ACTIONS: ReadonlyArray<{ format: NoteFormat; name: string; icon: string }> = [
  {
    format: 'bold',
    name: 'Bold',
    icon: 'M5 3h3.3a2.35 2.35 0 0 1 0 4.7H5zM5 7.7h3.9a2.65 2.65 0 0 1 0 5.3H5z',
  },
  { format: 'italic', name: 'Italic', icon: 'M6.8 3h4.7M4.5 13h4.7M9.6 3 7 13' },
  { format: 'code', name: 'Inline code', icon: 'M5.8 5.2 3 8l2.8 2.8M10.2 5.2 13 8l-2.8 2.8' },
  {
    format: 'link',
    name: 'Link',
    icon: 'M6.7 9.3a2.4 2.4 0 0 0 3.4 0l1.8-1.8A2.4 2.4 0 0 0 8.5 4.1L7.4 5.2M9.3 6.7a2.4 2.4 0 0 0-3.4 0L4.1 8.5a2.4 2.4 0 0 0 3.4 3.4l1.1-1.1',
  },
  { format: 'quote', name: 'Quote', icon: 'M3.5 4v8M6.5 5h6M6.5 8h6M6.5 11h4' },
  {
    format: 'block',
    name: 'Code block',
    icon: 'M2.8 3.8h10.4v8.4H2.8zM6.4 6.6 4.8 8l1.6 1.4M9.6 6.6 11.2 8l-1.6 1.4',
  },
];

function noteIcon(doc: Document, path: string): SVGElement {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const shape = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  shape.setAttribute('d', path);
  shape.setAttribute('fill', 'none');
  shape.setAttribute('stroke', 'currentColor');
  shape.setAttribute('stroke-width', '1.5');
  shape.setAttribute('stroke-linecap', 'round');
  shape.setAttribute('stroke-linejoin', 'round');
  svg.append(shape);
  return svg;
}

function acquireStyle(doc: Document): void {
  const count = styleUsers.get(doc) ?? 0;
  if (!count && !doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE;
    doc.head.append(style);
  }
  styleUsers.set(doc, count + 1);
}

function releaseStyle(doc: Document): void {
  const count = (styleUsers.get(doc) ?? 1) - 1;
  if (count > 0) {
    styleUsers.set(doc, count);
    return;
  }
  styleUsers.delete(doc);
  doc.getElementById(STYLE_ID)?.remove();
}

function backtickRun(text: string): number {
  let longest = 0;
  for (const run of text.match(/`+/gu) ?? []) longest = Math.max(longest, run.length);
  return longest + 1;
}

interface Editing {
  nodeId: string;
  previewId: string;
  original: string;
  blank: boolean;
  createRoot: boolean;
  preview: boolean;
  folds: string[];
  field: HTMLTextAreaElement;
  draft: EditResult | null;
  draftText: string | null;
  draftBase: string | null;
  emitted: string | null;
}

interface NotesEditing {
  nodeId: string;
  original: string;
  panel: HTMLDivElement;
  field: HTMLTextAreaElement;
}

interface EditingGroup {
  index: number;
  original: string;
}

type DropKind = 'before' | 'after' | 'child';

interface DropTarget {
  parentId: string;
  index: number;
  kind: DropKind;
  targetId: string;
}

interface DragState {
  nodeId: string;
  nodeIds: string[];
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  ghost: SVGElement | null;
  sourceIds: string[];
  folds: string[];
  target: DropTarget | null;
  hover: number | null;
  pan: number | null;
  win: Window;
}

function sameTarget(left: DropTarget | null, right: DropTarget | null): boolean {
  if (!left || !right) return left === right;
  return (
    left.parentId === right.parentId &&
    left.index === right.index &&
    left.kind === right.kind &&
    left.targetId === right.targetId
  );
}

interface ConnectDragState {
  sourceId: string;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  targetId: string | null;
  win: Window;
}

interface Point {
  x: number;
  y: number;
}

type ConnectHandleSide = 'top' | 'bottom' | 'left' | 'right';

interface ConnectHandlePosition extends Point {
  side: ConnectHandleSide;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractLayout(frontmatter: Record<string, unknown>): string {
  const markmap = frontmatter.markmap;
  if (isRecord(markmap)) {
    const layout = markmap.layout;
    if (typeof layout === 'string' && layout.length > 0) return layout;
  }
  return 'two-sided';
}

export class MarkmapEditor {
  private readonly view: EditView;
  private readonly container: HTMLElement;
  private readonly field: HTMLTextAreaElement;
  private readonly selectionBox: HTMLDivElement;
  private readonly extraSelectionBoxes: HTMLDivElement[] = [];
  private readonly indicator: HTMLDivElement;
  private readonly layer: HTMLDivElement;
  private readonly connectHandle: HTMLDivElement;
  private readonly connectPreviewSvg: SVGElement;
  private readonly connectPreviewGroup: SVGElement;
  private readonly connectPreviewLine: SVGElement;
  private readonly connectPreviewArrow: SVGElement;
  private readonly relationField: HTMLInputElement;
  private readonly history = new History();
  private readonly onChange?: (change: EditorChange) => void;
  private readonly onDraftChange?: (change: EditorChange) => void;
  private readonly onError?: (error: Error) => void;
  private readonly placeholder: string;
  private readonly random: RandomSource;
  private readonly restorePosition: boolean;
  private readonly restoreTabIndex: boolean;
  private readonly stops: Array<() => void> = [];
  private doc: MarkdownDocument;
  private title = '';
  private layout = 'two-sided';
  private selectedId: string | null = null;
  private selectedIds: string[] = [];
  private selectedRelationRef: { from: string; to: string } | null = null;
  private selectionOffset = 0;
  private editing: Editing | null = null;
  private editingGroup: EditingGroup | null = null;
  private selectedBoundaryIndex: number | null = null;
  private notes: NotesEditing | null = null;
  private pendingLayoutRelation: { from: string; to: string } | null = null;
  private pendingLayoutBoundary: number | null = null;
  private pendingLayoutGroup: string[] | null = null;
  private drag: DragState | null = null;
  private connectDrag: ConnectDragState | null = null;
  private suppressClick = false;
  private previewFrame: number | null = null;
  private previewing = false;
  private renderedSource: string | null = null;
  private destroyed = false;

  constructor({
    source,
    view,
    container,
    placeholder,
    random,
    onChange,
    onDraftChange,
    onError,
  }: MarkmapEditorOptions) {
    this.view = view;
    this.container = container;
    const parsed = parseDocument(source);
    this.doc = parsed.document;
    this.renderedSource = this.doc.source;
    this.title = typeof parsed.frontmatter.title === 'string' ? parsed.frontmatter.title : '';
    this.layout = extractLayout(parsed.frontmatter);
    this.onChange = onChange;
    this.onDraftChange = onDraftChange;
    this.onError = onError;
    this.placeholder = placeholder?.trim() || 'New topic';
    this.random = random ?? Math.random;

    const doc = container.ownerDocument;
    acquireStyle(doc);
    const position = doc.defaultView?.getComputedStyle(container).position;
    this.restorePosition = !position || position === 'static';
    if (this.restorePosition) container.style.position = 'relative';
    this.restoreTabIndex = !container.hasAttribute('tabindex');
    if (this.restoreTabIndex) container.tabIndex = 0;

    this.layer = doc.createElement('div');
    this.layer.className = 'mm-editor-layer';
    this.selectionBox = doc.createElement('div');
    this.selectionBox.className = 'mm-editor-selection';
    this.indicator = doc.createElement('div');
    this.indicator.className = 'mm-editor-drop';
    this.field = doc.createElement('textarea');
    this.field.className = 'mm-editor-field';
    this.field.spellcheck = false;
    this.field.autocomplete = 'off';
    this.field.setAttribute('autocapitalize', 'off');
    this.field.setAttribute('wrap', 'soft');
    this.field.addEventListener('input', this.handleInput);

    this.connectHandle = doc.createElement('div');
    this.connectHandle.className = 'mm-editor-connect-handle';
    this.connectHandle.setAttribute('title', 'Connect');
    this.connectHandle.addEventListener('pointerdown', this.handleConnectHandlePointerDown);

    this.connectPreviewSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.connectPreviewSvg.setAttribute('class', 'mm-editor-connect-preview');
    this.connectPreviewSvg.style.display = 'none';
    this.connectPreviewGroup = doc.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.connectPreviewLine = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    this.connectPreviewArrow = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    this.connectPreviewArrow.setAttribute('class', 'mm-editor-connect-arrow');
    this.connectPreviewGroup.append(this.connectPreviewLine, this.connectPreviewArrow);
    this.connectPreviewSvg.append(this.connectPreviewGroup);

    this.relationField = doc.createElement('input');
    this.relationField.type = 'text';
    this.relationField.className = 'mm-editor-relation-field';
    this.relationField.spellcheck = false;
    this.relationField.autocomplete = 'off';
    this.relationField.addEventListener('keydown', this.handleRelationFieldKey);
    this.relationField.addEventListener('blur', this.handleRelationFieldBlur);

    this.layer.append(
      this.selectionBox,
      this.indicator,
      this.field,
      this.connectHandle,
      this.connectPreviewSvg,
      this.relationField,
    );
    container.append(this.layer);

    container.addEventListener('keydown', this.handleKeyDown);
    container.addEventListener('click', this.handleClick);
    container.addEventListener('dblclick', this.handleDoubleClick);
    container.addEventListener('pointerdown', this.handlePointerDown, true);
    container.addEventListener('mousedown', this.handleMouseDown, true);
    this.stops.push(this.view.on('render', this.handleViewChange));
    this.stops.push(this.view.on('zoom', this.handleViewChange));

    this.view.setGraph?.(this.doc.graph, this.doc.identities);
    this.selectedId = this.doc.root;
    this.selectedIds = [this.doc.root];
    this.selectionOffset = this.doc.nodes.get(this.doc.root)?.label?.start ?? 0;
    this.setMode(false);
    this.paintSelection();
  }

  get source(): string {
    return this.doc.source;
  }

  get document(): MarkdownDocument {
    return this.doc;
  }

  get selected(): string | null {
    return this.selectedId;
  }

  get selectedRelation(): { from: string; to: string } | null {
    return this.selectedRelationRef ? { ...this.selectedRelationRef } : null;
  }

  get selection(): number {
    return this.selectionOffset;
  }

  selectRelation(rel: { from: string; to: string } | null): void {
    this.selectedRelationRef = rel;
    if (rel) {
      this.selectedBoundaryIndex = null;
      this.selectedId = null;
      this.selectedIds = [];
      if (this.relationField.style.display !== 'none') {
        this.relationField.style.display = 'none';
      }
    }
    this.paintSelection();
  }

  deleteSelectedRelation(): boolean {
    if (!this.selectedRelationRef) return false;
    const { from, to } = this.selectedRelationRef;
    const before = this.historyEntry();
    const result = this.apply({ type: 'deleteEdge', from, to });
    if (!result) return false;
    this.selectedRelationRef = null;
    if (this.doc.source !== before.source) {
      this.history.push(before);
    }
    return true;
  }

  createEdge(from: string, to: string): boolean {
    const before = this.historyEntry();
    const result = this.apply({ type: 'createEdge', from, to });
    if (!result) return false;
    if (this.doc.source !== before.source) {
      this.history.push(before);
    }
    return true;
  }

  deleteEdge(from: string, to: string): boolean {
    const before = this.historyEntry();
    const result = this.apply({ type: 'deleteEdge', from, to });
    if (!result) return false;
    if (this.doc.source !== before.source) {
      this.history.push(before);
    }
    return true;
  }

  setEdgeLabel(from: string, to: string, label?: string | null): boolean {
    const before = this.historyEntry();
    const result = this.apply({ type: 'setEdgeLabel', from, to, label: label ?? null });
    if (!result) return false;
    if (this.doc.source !== before.source) {
      this.history.push(before);
    }
    return true;
  }

  startEditingRelationLabel(): void {
    if (!this.selectedRelationRef) return;
    const { from, to } = this.selectedRelationRef;
    const edge = this.doc.graph?.edges.find((e) => e.from === from && e.to === to);
    const currentLabel = edge?.label ?? '';
    this.relationField.value = currentLabel;
    this.positionRelationField(from, to);
    this.relationField.style.display = 'block';
    this.relationField.focus();
    this.relationField.select();
  }

  get isEditing(): boolean {
    return this.editing !== null || this.editingGroup !== null;
  }

  get isEditingNotes(): boolean {
    return this.notes !== null;
  }

  get canUndo(): boolean {
    return this.history.canUndo;
  }

  get canRedo(): boolean {
    return this.history.canRedo;
  }

  get currentLayout(): string {
    return this.layout;
  }

  selectNode(nodeId: string): boolean {
    const path = this.pathOf(nodeId);
    if (path === null) return false;
    if (this.notes && this.commitNotes({ keepOpen: false }) === 'error') return false;
    if (this.editing && this.commitEditing() === 'error') return false;
    const node = this.nodeAtPath(path);
    if (node === undefined) return false;
    this.view.focusNode(node.id, { animate: false });
    this.selectionOffset = node.label?.start ?? node.block?.start ?? 0;
    this.select(node.id, { reveal: false });
    return true;
  }

  moveTask(nodeId: string, index: number): boolean {
    const path = this.pathOf(nodeId);
    if (path === null) return false;
    if (this.notes && this.commitNotes({ keepOpen: false }) === 'error') return false;
    if (this.editing && this.commitEditing() === 'error') return false;
    const node = this.nodeAtPath(path);
    if (node === undefined) return false;
    const result = this.run({ type: 'moveTask', node: node.id, index, random: this.random });
    return result !== null;
  }

  private pathOf(nodeId: string): number[] | null {
    let current = this.doc.nodes.get(nodeId);
    if (current === undefined) return null;
    const path: number[] = [];
    while (current.parent !== null) {
      const parent = this.doc.nodes.get(current.parent);
      if (parent === undefined) return null;
      const index = parent.children.indexOf(current.id);
      if (index === -1) return null;
      path.unshift(index);
      current = parent;
    }
    return path;
  }

  private nodeAtPath(path: readonly number[]): EditNode | undefined {
    let current = this.doc.nodes.get(this.doc.root);
    if (current === undefined) return undefined;
    for (const index of path) {
      const childId = current.children[index];
      if (childId === undefined) return undefined;
      current = this.doc.nodes.get(childId);
      if (current === undefined) return undefined;
    }
    return current;
  }

  setTaskPanelState(open: boolean, hideCompleted: boolean): boolean {
    if (this.notes && this.commitNotes({ keepOpen: false }) === 'error') return false;
    if (this.editing && this.commitEditing() === 'error') return false;
    const result = this.run({
      type: 'setTaskPanel',
      open,
      hideCompleted,
      node: this.selectedId,
    });
    return result !== null;
  }

  setLayout(layout: string): void {
    if (layout !== 'tree' && layout !== 'two-sided' && layout !== 'org-chart') return;
    if (this.notes) {
      if (this.commitNotes({ keepOpen: false }) === 'error') return;
    }
    if (this.editing && this.commitEditing() === 'error') return;
    if (this.currentLayout === layout) return;
    this.pendingLayoutRelation = this.selectedRelationRef ? { ...this.selectedRelationRef } : null;
    this.pendingLayoutBoundary = this.selectedBoundaryIndex;
    this.pendingLayoutGroup = this.selectedIds.length > 1 ? [...this.selectedIds] : null;
    const result = this.run({ type: 'setLayout', layout, node: this.selectedId });
    if (!result) {
      this.pendingLayoutRelation = null;
      this.pendingLayoutBoundary = null;
      this.pendingLayoutGroup = null;
    }
  }

  get selectedBoundary(): number | null {
    return this.selectedBoundaryIndex;
  }

  createGroup(label?: string): boolean {
    if (this.editing && this.commitEditing() === 'error') return false;
    const nodes = this.selectedIds;
    if (nodes.length === 0) return false;
    const result = this.run({
      type: 'createGroup',
      nodes,
      label,
      random: this.random,
    });
    return result !== null;
  }

  deleteGroup(index?: number): boolean {
    if (this.editing && this.commitEditing() === 'error') return false;
    const targetIndex = index ?? this.selectedBoundaryIndex;
    if (targetIndex === null || targetIndex < 0 || targetIndex >= this.doc.graph.groups.length) {
      return false;
    }
    const result = this.run({
      type: 'deleteGroup',
      groupIndex: targetIndex,
    });
    return result !== null;
  }

  setGroupLabel(index: number, text: string): boolean {
    if (index < 0 || index >= this.doc.graph.groups.length) return false;
    const result = this.run({
      type: 'setGroupLabel',
      groupIndex: index,
      text,
    });
    return result !== null;
  }

  selectBoundary(index: number | null): void {
    if (this.selectedBoundaryIndex === index) return;
    if (this.editing && this.commitEditing() === 'error') return;
    if (index !== null) {
      this.selectedRelationRef = null;
      this.selectedId = null;
      this.selectedIds = [];
    }
    this.selectedBoundaryIndex = index;
    this.paintSelection();
    if (index !== null) this.container.focus({ preventScroll: true });
  }

  editGroupLabel(index?: number): void {
    const groupIndex = index ?? this.selectedBoundaryIndex;
    if (groupIndex === null || groupIndex < 0 || groupIndex >= this.doc.graph.groups.length) {
      return;
    }
    const group = this.doc.graph.groups[groupIndex];
    if (!group) return;
    const initialText = group.label ?? '';
    this.field.value = initialText;
    this.editingGroup = {
      index: groupIndex,
      original: initialText,
    };
    this.positionGroupEditing();
    if (!this.editingGroup) return;
    this.setMode(true);
    this.field.focus({ preventScroll: true });
    this.field.select();
  }

  focus(): void {
    this.container.focus({ preventScroll: true });
  }

  setSource(source: string, options: { selection?: number; emit?: boolean } = {}): void {
    const parsed = parseDocument(source);
    this.closeNotes(false);
    this.completeEditing('switch', false);
    this.doc = parsed.document;
    this.title = typeof parsed.frontmatter.title === 'string' ? parsed.frontmatter.title : '';
    this.layout = extractLayout(parsed.frontmatter);
    this.history.clear();
    this.render(this.doc.source, parsed.tree);
    const offset = options.selection ?? this.doc.nodes.get(this.doc.root)?.label?.start ?? 0;
    if (options.selection == null) {
      this.selectionOffset = offset;
      this.select(this.doc.root, { reveal: false });
    } else {
      this.selectAt(offset, { reveal: false });
    }
    if (options.emit) this.emitChange();
  }

  startEditing(
    nodeId: string | null = this.selectedId,
    options: { selectAll?: boolean; initialText?: string } = {},
  ): void {
    if (!nodeId) return;
    if (this.editing) {
      if (this.editing.nodeId === nodeId) return;
      if (this.commitEditing() === 'error') return;
    }
    const node = this.doc.nodes.get(nodeId);
    if (!node) return;
    const createRoot = this.canCreateRoot(node);
    if (!node.label && !createRoot) {
      const refusal = this.rootRefusal(node);
      if (refusal) this.onError?.(refusal);
      return;
    }
    const rect = this.view.screenRect(nodeId);
    if (!rect) return;
    const label = node.label ? labelText(this.doc, node) : '';
    const blank = createRoot || label === EMPTY_LABEL;
    const text = options.initialText ?? (blank ? '' : label);
    this.field.value = text;
    this.field.style.display = 'block';
    this.editing = {
      nodeId,
      previewId: nodeId,
      original: label,
      blank,
      createRoot,
      preview: false,
      folds: [...this.view.foldedIds],
      field: this.field,
      draft: null,
      draftText: null,
      draftBase: null,
      emitted: null,
    };
    this.setMode(true);
    if (options.initialText !== undefined) this.previewEditing();
    this.paintEditing();
    this.positionEditing();
    this.paintSelection();
    this.field.focus({ preventScroll: true });
    if (options.selectAll) this.field.select();
    else this.field.setSelectionRange(text.length, text.length);
  }

  editNotes(nodeId?: string | null): boolean {
    const requested = nodeId ?? this.selectedId;
    if (!requested) return false;
    if (this.notes) {
      if (this.notes.nodeId === requested) return true;
      if (this.commitNotes({ keepOpen: false }) === 'error') return false;
    }
    if (this.editing && this.commitEditing() === 'error') return false;
    const id = nodeId ?? this.selectedId;
    if (!id) return false;
    const node = this.doc.nodes.get(id);
    if (!node) return false;
    if (node.opaque || !node.capabilities.editNotes) {
      this.onError?.(new EditError('E_CAPABILITY', 'The node cannot hold notes', node.id));
      return false;
    }
    const label = node.label ? labelText(this.doc, node) : '';
    if (!label.trim() && !(node.kind === 'root' && this.title)) {
      this.onError?.(new EditError('E_LABEL', 'The node has no label', node.id));
      return false;
    }
    if (!this.view.screenRect(node.id)) return false;
    this.select(node.id, { reveal: false });
    this.openNotes(node);
    return true;
  }

  snapshot(): string {
    if (this.notes) {
      this.commitNotes({ keepOpen: true });
      return this.doc.source;
    }
    const editing = this.editing;
    if (!editing) return this.doc.source;
    const text = editing.field.value;
    if (text === editing.original || (editing.blank && text === '')) return this.doc.source;
    return this.snapshotDraft(editing, text);
  }

  setLabel(nodeId: string, text: string): boolean {
    if (!this.doc.nodes.has(nodeId)) return false;
    const before = this.historyEntry();
    const result = this.apply({ type: 'setLabel', node: nodeId, text });
    if (!result) return false;
    if (this.doc.source !== before.source) this.history.push(before);
    return true;
  }

  selectedBlock(): string | null {
    const node = this.selectedNode();
    if (!node) return null;
    return copyBlock(this.doc, node.id, { title: this.title, random: this.random });
  }

  insertBlock(text: string): boolean {
    return this.runSelected({ type: 'insertBlock', text, random: this.random }) !== null;
  }

  insertLabel(text: string): boolean {
    return this.runSelected({ type: 'insertChild', text }) !== null;
  }

  deleteSelected(): boolean {
    return this.runSelected({ type: 'delete' }) !== null;
  }

  commit(): void {
    if (this.notes) {
      this.commitNotes({ keepOpen: false });
      return;
    }
    this.commitEditing();
  }

  undo(): boolean {
    const entry = this.history.undo(this.historyEntry());
    if (!entry) return false;
    this.restore(entry);
    return true;
  }

  redo(): boolean {
    const entry = this.history.redo(this.historyEntry());
    if (!entry) return false;
    this.restore(entry);
    return true;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const stop of this.stops) stop();
    this.stops.length = 0;
    this.container.removeEventListener('keydown', this.handleKeyDown);
    this.container.removeEventListener('click', this.handleClick);
    this.container.removeEventListener('dblclick', this.handleDoubleClick);
    this.container.removeEventListener('pointerdown', this.handlePointerDown, true);
    this.container.removeEventListener('mousedown', this.handleMouseDown, true);
    this.field.removeEventListener('input', this.handleInput);
    this.cancelPreview();
    this.cancelDrag();
    this.finishConnectDrag(true);
    this.closeNotes(false);
    this.layer.remove();
    releaseStyle(this.container.ownerDocument);
    if (this.restorePosition) this.container.style.position = '';
    if (this.restoreTabIndex) this.container.removeAttribute('tabindex');
    this.container.classList.remove(MODE_SELECT, MODE_EDIT);
    this.editing = null;
    this.selectedId = null;
    this.selectedIds = [];
    this.selectedRelationRef = null;
  }

  private handleInput = (): void => {
    if (!this.editing) return;
    this.previewEditing();
    this.positionEditing();
    this.paintSelection();
    this.paintEditing();
  };

  private handleViewChange = (): void => {
    if (this.notes) this.positionNotes();
    if (this.previewing) return;
    if (this.editing) this.positionEditing();
    if (this.editingGroup) this.positionGroupEditing();
    if (this.relationField.style.display !== 'none' && this.selectedRelationRef) {
      this.positionRelationField(this.selectedRelationRef.from, this.selectedRelationRef.to);
    }
    this.paintSelection();
    this.paintEditing();
    const drag = this.drag;
    if (drag?.active) {
      this.paintDragSource(drag);
      this.paintDropTarget(drag);
    }
    const connectDrag = this.connectDrag;
    if (connectDrag?.active) this.updateConnectDrag(connectDrag);
  };

  private handleClick = (event: MouseEvent): void => {
    if (this.suppressClick) {
      this.suppressClick = false;
      event.preventDefault();
      return;
    }
    const target = event.target;
    if (this.notes) {
      if (target instanceof Node && this.notes.panel.contains(target)) return;
      if (this.commitNotes({ keepOpen: false }) === 'error') return;
    }
    if (this.editing && target instanceof Node && this.editing.field.contains(target)) return;
    if (this.editingGroup) {
      if (target instanceof Node && this.field.contains(target)) return;
      this.commitGroupEditing();
    }
    if (target instanceof Node && this.relationField.contains(target)) return;
    if (event.button !== 0) return;
    if (this.editing && this.commitEditing() === 'error') return;
    if (this.relationField.style.display !== 'none') {
      this.commitRelationLabel();
    }
    const relElement = target instanceof Element ? target.closest('[data-key^="relation:"]') : null;
    if (relElement) {
      const key = relElement.getAttribute('data-key');
      if (key && key.startsWith('relation:')) {
        const rest = key.slice('relation:'.length);
        const colon = rest.indexOf(':');
        if (colon > 0) {
          const from = rest.slice(0, colon);
          const to = rest.slice(colon + 1);
          this.selectRelation({ from, to });
          this.container.focus({ preventScroll: true });
          event.preventDefault();
          return;
        }
      }
    }
    const hit = this.hitAt(event);
    if (!hit) {
      this.select(null, { reveal: false });
      this.selectBoundary(null);
      this.selectRelation(null);
      this.container.blur();
      return;
    }
    if ((hit.kind === 'node' || hit.kind === 'toggle') && hit.nodeId) {
      this.selectBoundary(null);
      this.selectFromClick(hit.nodeId, event);
      this.container.focus({ preventScroll: true });
    } else if (hit.kind === 'group' && hit.groupId) {
      const idx = this.doc.graph.groups.findIndex(
        (g, i) =>
          `group-${i}` === hit.groupId ||
          String(i) === hit.groupId ||
          g.roots.join(',') === hit.groupId,
      );
      if (idx !== -1) {
        this.select(null, { reveal: false });
        this.selectBoundary(idx);
      }
    }
  };

  private handleDoubleClick = (event: MouseEvent): void => {
    if (this.editing || this.notes || this.editingGroup) return;
    const target = event.target;
    const relElement = target instanceof Element ? target.closest('[data-key^="relation:"]') : null;
    if (relElement) {
      const key = relElement.getAttribute('data-key');
      if (key && key.startsWith('relation:')) {
        const rest = key.slice('relation:'.length);
        const colon = rest.indexOf(':');
        if (colon > 0) {
          const from = rest.slice(0, colon);
          const to = rest.slice(colon + 1);
          this.selectRelation({ from, to });
          this.startEditingRelationLabel();
          event.preventDefault();
          return;
        }
      }
    }
    const hit = this.hitAt(event);
    if (hit?.kind === 'node' && hit.nodeId) {
      this.selectBoundary(null);
      this.select(hit.nodeId, { reveal: false });
      this.startEditing(hit.nodeId);
      event.preventDefault();
    } else if (hit?.kind === 'group' && hit.groupId) {
      const idx = this.doc.graph.groups.findIndex(
        (g, i) =>
          `group-${i}` === hit.groupId ||
          String(i) === hit.groupId ||
          g.roots.join(',') === hit.groupId,
      );
      if (idx !== -1) {
        this.editGroupLabel(idx);
        event.preventDefault();
      }
    }
  };

  private positionGroupEditing(): void {
    if (!this.editingGroup) return;
    const rect = this.view.groupScreenRect?.(this.editingGroup.index);
    if (!rect) {
      this.cancelGroupEditing();
      return;
    }
    const box = this.container.getBoundingClientRect();
    this.field.style.display = 'block';
    this.field.style.left = `${rect.x - box.x + 8}px`;
    this.field.style.top = `${rect.y - box.y - 24}px`;
    this.field.style.width = `${Math.max(120, Math.min(240, rect.width))}px`;
    this.field.style.height = '24px';
    this.field.style.fontSize = '12px';
    this.field.style.lineHeight = '16px';
    this.field.style.padding = '2px 6px';
  }

  private commitGroupEditing(): void {
    const editing = this.editingGroup;
    if (!editing) return;
    const text = this.field.value.trim();
    this.editingGroup = null;
    this.field.style.display = 'none';
    this.setMode(false);
    if (text !== editing.original) {
      this.setGroupLabel(editing.index, text);
    } else {
      this.paintSelection();
    }
    this.container.focus({ preventScroll: true });
  }

  private cancelGroupEditing(): void {
    if (!this.editingGroup) return;
    this.editingGroup = null;
    this.field.style.display = 'none';
    this.setMode(false);
    this.paintSelection();
    this.container.focus({ preventScroll: true });
  }

  private handleMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0) return;
    const target = event.target;
    if (target instanceof Node && this.connectHandle.contains(target)) return;
    if (target instanceof Node && this.relationField.contains(target)) return;
    if (this.notes) {
      if (!(target instanceof Node) || !this.notes.panel.contains(target)) {
        if (this.commitNotes({ keepOpen: false }) === 'error') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }
    if (!this.dragNodeAt(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    if (event.button !== 0 || event.isPrimary === false) return;
    if (this.destroyed) return;
    const target = event.target;
    if (target instanceof Node && this.connectHandle.contains(target)) return;
    if (target instanceof Node && this.relationField.contains(target)) return;
    if (this.notes) {
      if (!(target instanceof Node) || !this.notes.panel.contains(target)) {
        if (this.commitNotes({ keepOpen: false }) === 'error') return;
      }
    }
    const nodeId = this.dragNodeAt(event);
    if (!nodeId) return;
    const node = this.doc.nodes.get(nodeId);
    if (!node?.capabilities.move) return;
    const nodeIds =
      this.selectedIds.length > 1 && this.selectedIds.includes(nodeId)
        ? this.selectedIdsInOrder(this.selectedIds)
        : [nodeId];
    if (this.editing && this.commitEditing() === 'error') return;
    const win = this.container.ownerDocument.defaultView;
    if (!win) return;
    this.drag = {
      nodeId,
      nodeIds,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
      ghost: null,
      sourceIds: nodeIds.flatMap((id) => this.subtreeIds(id)),
      folds: [...this.view.foldedIds],
      target: null,
      hover: null,
      pan: null,
      win,
    };
    win.addEventListener('pointermove', this.handlePointerMove, true);
    win.addEventListener('pointerup', this.handlePointerUp, true);
    win.addEventListener('pointercancel', this.handlePointerCancel, true);
    win.addEventListener('keydown', this.handleDragKey, true);
  };

  private handlePointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
        return;
      }
      this.startDrag(drag);
      return;
    }
    this.updateDrag(drag);
  };

  private handlePointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      this.finishDrag(false);
      return;
    }
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    this.updateDrag(drag);
    this.finishDrag(drag.target !== null);
  };

  private handlePointerCancel = (): void => {
    this.finishDrag(false);
  };

  private handleDragKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.finishDrag(false);
  };

  private dragNodeAt(event: {
    target: EventTarget | null;
    clientX: number;
    clientY: number;
  }): string | null {
    const target = event.target;
    if (target instanceof Node) {
      if (this.field.contains(target)) return null;
      if (this.notes?.panel.contains(target)) return null;
    }
    const hit = this.hitAt(event);
    return hit?.kind === 'node' && hit.nodeId ? hit.nodeId : null;
  }

  private startDrag(drag: DragState): void {
    drag.active = true;
    if (!this.selectedIds.includes(drag.nodeId)) this.select(drag.nodeId, { reveal: false });
    this.container.classList.add('mm-editor-dragging');
    if (typeof this.container.setPointerCapture === 'function') {
      this.container.setPointerCapture(drag.pointerId);
    }
    const ghost = this.buildGhost(drag.nodeIds, drag.sourceIds);
    drag.ghost = ghost;
    this.view.element.append(ghost);
    this.paintDragSource(drag);
    this.updateDrag(drag);
  }

  private updateDrag(drag: DragState): void {
    if (drag.ghost) {
      drag.ghost.style.transform = `translate(${drag.clientX - drag.startX}px, ${
        drag.clientY - drag.startY
      }px)`;
    }
    const next = this.dropTargetAt(drag, drag.clientX, drag.clientY);
    if (!sameTarget(drag.target, next)) {
      drag.target = next;
      this.paintDropTarget(drag);
      this.scheduleHover(drag);
    }
    this.updateAutoPan(drag);
  }

  private buildGhost(rootIds: readonly string[], ids: readonly string[]): SVGElement {
    const svg = this.view.element;
    const ghost = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g');
    ghost.classList.add('mm-editor-drag-ghost');
    const content = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g');
    const { k, x, y } = this.view.transform;
    content.setAttribute('transform', `matrix(${k} 0 0 ${k} ${x} ${y})`);
    const roots = new Set(rootIds);
    const keys = new Set<string>();
    for (const id of ids) {
      keys.add(`node:${id}`);
      if (!roots.has(id)) keys.add(`edge:${id}`);
    }
    for (const element of svg.querySelectorAll('[data-key]')) {
      const key = element.getAttribute('data-key');
      if (key && keys.has(key)) content.append(element.cloneNode(true));
    }
    ghost.append(content);
    return ghost;
  }

  private paintDragSource(drag: DragState): void {
    this.clearDragSource();
    for (const id of drag.sourceIds) {
      this.view.element
        .querySelector(`[data-key="node:${id}"]`)
        ?.classList.add('mm-editor-drag-source');
      this.view.element
        .querySelector(`[data-key="edge:${id}"]`)
        ?.classList.add('mm-editor-drag-source');
    }
  }

  private clearDragSource(): void {
    for (const element of this.view.element.querySelectorAll('.mm-editor-drag-source')) {
      element.classList.remove('mm-editor-drag-source');
    }
  }

  private paintDropTarget(drag: DragState): void {
    const target = drag.target;
    const rect = target ? this.view.screenRect(target.targetId) : undefined;
    if (!target || !rect) {
      this.indicator.style.display = 'none';
      return;
    }
    const box = this.container.getBoundingClientRect();
    const style = this.indicator.style;
    this.indicator.className = 'mm-editor-drop';
    if (target.kind === 'child') {
      this.indicator.classList.add('mm-editor-drop-frame');
      style.left = `${rect.x - box.x - 3}px`;
      style.top = `${rect.y - box.y - 3}px`;
      style.width = `${rect.width + 6}px`;
      style.height = `${rect.height + 6}px`;
    } else {
      this.indicator.classList.add('mm-editor-drop-line');
      if (this.isVertical(target.targetId)) {
        const left = target.kind === 'before' ? rect.x - 6 : rect.x + rect.width + 4;
        style.left = `${left - box.x}px`;
        style.top = `${rect.y - box.y}px`;
        style.width = '2px';
        style.height = `${Math.max(rect.height, 24)}px`;
      } else {
        const top = target.kind === 'before' ? rect.y - 6 : rect.y + rect.height + 4;
        style.left = `${rect.x - box.x}px`;
        style.top = `${top - box.y}px`;
        style.width = `${Math.max(rect.width, 24)}px`;
        style.height = '2px';
      }
    }
    style.display = 'block';
  }

  private dropTargetAt(drag: DragState, x: number, y: number): DropTarget | null {
    const dragged = this.doc.nodes.get(drag.nodeId);
    if (!dragged) return null;
    const excluded = new Set(drag.sourceIds);
    const draggedIds = new Set(drag.nodeIds);
    const boxes: Array<{ node: EditNode; rect: Rect }> = [];
    for (const id of this.doc.order) {
      const node = this.doc.nodes.get(id);
      if (!node || node.id === this.doc.root || excluded.has(node.id) || node.opaque) continue;
      const rect = this.view.screenRect(node.id);
      if (rect) boxes.push({ node, rect });
    }
    for (const box of boxes) {
      if (
        x >= box.rect.x - 4 &&
        x <= box.rect.x + box.rect.width + 4 &&
        y >= box.rect.y - 4 &&
        y <= box.rect.y + box.rect.height + 4
      ) {
        return this.zoneTarget(draggedIds, box.node, box.rect, x, y, false);
      }
    }
    const root = this.doc.nodes.get(this.doc.root);
    if (root) {
      const rootRect = this.view.screenRect(root.id);
      if (
        rootRect &&
        x >= rootRect.x - 48 &&
        x <= rootRect.x + rootRect.width + 48 &&
        y >= rootRect.y - 48 &&
        y <= rootRect.y + rootRect.height + 48
      ) {
        return this.rootTarget(root, draggedIds, rootRect, x, y);
      }
    }
    let nearest: { node: EditNode; rect: Rect } | null = null;
    let distance = 24;
    for (const box of boxes) {
      const dx = Math.max(box.rect.x - x, 0, x - box.rect.x - box.rect.width);
      const dy = Math.max(box.rect.y - y, 0, y - box.rect.y - box.rect.height);
      const current = Math.hypot(dx, dy);
      if (current <= distance) {
        distance = current;
        nearest = box;
      }
    }
    return nearest ? this.zoneTarget(draggedIds, nearest.node, nearest.rect, x, y, true) : null;
  }

  private zoneTarget(
    draggedIds: ReadonlySet<string>,
    node: EditNode,
    rect: Rect,
    x: number,
    y: number,
    gap: boolean,
  ): DropTarget | null {
    const vertical = this.isVertical(node.id);
    let kind: DropKind;
    if (gap) {
      const before = vertical ? x < rect.x + rect.width / 2 : y < rect.y + rect.height / 2;
      kind = before ? 'before' : 'after';
    } else if (vertical) {
      const quarter = Math.max(4, rect.width / 4);
      if (x < rect.x + quarter) kind = 'before';
      else if (x > rect.x + rect.width - quarter) kind = 'after';
      else kind = 'child';
    } else {
      const quarter = Math.max(4, rect.height / 4);
      if (y < rect.y + quarter) kind = 'before';
      else if (y > rect.y + rect.height - quarter) kind = 'after';
      else kind = 'child';
    }
    if (kind === 'child') {
      if (!node.capabilities.addChild) {
        kind = vertical
          ? x < rect.x + rect.width / 2
            ? 'before'
            : 'after'
          : y < rect.y + rect.height / 2
            ? 'before'
            : 'after';
      } else {
        return {
          parentId: node.id,
          index: node.children.filter((id) => !draggedIds.has(id)).length,
          kind,
          targetId: node.id,
        };
      }
    }
    const parentId = node.parent;
    if (!parentId) return null;
    const parent = this.doc.nodes.get(parentId);
    if (!parent) return null;
    const siblings = parent.children.filter((id) => !draggedIds.has(id));
    const base = siblings.indexOf(node.id);
    return {
      parentId,
      index: kind === 'before' ? base : base + 1,
      kind,
      targetId: node.id,
    };
  }

  private rootTarget(
    root: EditNode,
    draggedIds: ReadonlySet<string>,
    rootRect: Rect,
    x: number,
    y: number,
  ): DropTarget | null {
    const siblings = root.children.filter((id) => !draggedIds.has(id));
    if (!siblings.length) return null;
    const wanted = x < rootRect.x + rootRect.width / 2 ? 'left' : 'right';
    const sided = siblings.filter((id) => this.view.direction(id) === wanted);
    const pool = sided.length ? sided : siblings;
    let nearest = pool[0];
    let nearestRect = this.view.screenRect(nearest);
    let best = Infinity;
    for (const id of pool) {
      const rect = this.view.screenRect(id);
      if (!rect) continue;
      const distance = Math.hypot(x - (rect.x + rect.width / 2), y - (rect.y + rect.height / 2));
      if (distance < best) {
        best = distance;
        nearest = id;
        nearestRect = rect;
      }
    }
    if (!nearestRect) return null;
    const vertical = this.isVertical(nearest);
    const before = vertical
      ? x < nearestRect.x + nearestRect.width / 2
      : y < nearestRect.y + nearestRect.height / 2;
    const base = siblings.indexOf(nearest);
    return {
      parentId: root.id,
      index: before ? base : base + 1,
      kind: before ? 'before' : 'after',
      targetId: nearest,
    };
  }

  private isVertical(id: string): boolean {
    const direction = this.view.direction(id);
    return direction === 'top' || direction === 'bottom';
  }

  private scheduleHover(drag: DragState): void {
    if (drag.hover !== null) {
      drag.win.clearTimeout(drag.hover);
      drag.hover = null;
    }
    const target = drag.target;
    if (!target || target.kind !== 'child' || !this.view.foldedIds.has(target.targetId)) return;
    drag.hover = drag.win.setTimeout(() => {
      drag.hover = null;
      this.view.setFolded(target.targetId, false);
      this.updateDrag(drag);
    }, DRAG_EXPAND_MS);
  }

  private updateAutoPan(drag: DragState): void {
    if (this.edgeVector(drag.clientX, drag.clientY) === null) {
      this.stopAutoPan();
      return;
    }
    if (drag.pan !== null) return;
    const step = (): void => {
      const current = this.drag;
      if (!current?.active) {
        this.stopAutoPan();
        return;
      }
      const vector = this.edgeVector(current.clientX, current.clientY);
      if (!vector) {
        this.stopAutoPan();
        return;
      }
      this.view.panBy(vector.x, vector.y);
      current.pan = current.win.requestAnimationFrame(step);
      this.afterPan(current);
    };
    drag.pan = drag.win.requestAnimationFrame(step);
  }

  private stopAutoPan(): void {
    const drag = this.drag;
    if (!drag || drag.pan === null) return;
    drag.win.cancelAnimationFrame(drag.pan);
    drag.pan = null;
  }

  private edgeVector(x: number, y: number): { x: number; y: number } | null {
    const box = this.container.getBoundingClientRect();
    const left = x - box.x;
    const right = box.x + box.width - x;
    const top = y - box.y;
    const bottom = box.y + box.height - y;
    const closest = Math.min(left, right, top, bottom);
    if (closest > DRAG_EDGE) return null;
    const speed = Math.max(1, ((DRAG_EDGE - Math.max(0, closest)) / DRAG_EDGE) * DRAG_PAN_MAX);
    const vector = { x: 0, y: 0 };
    if (left < DRAG_EDGE) vector.x = speed;
    else if (right < DRAG_EDGE) vector.x = -speed;
    if (top < DRAG_EDGE) vector.y = speed;
    else if (bottom < DRAG_EDGE) vector.y = -speed;
    return vector;
  }

  private afterPan(drag: DragState): void {
    const next = this.dropTargetAt(drag, drag.clientX, drag.clientY);
    if (!sameTarget(drag.target, next)) {
      drag.target = next;
      this.paintDropTarget(drag);
      this.scheduleHover(drag);
    }
  }

  private finishDrag(drop: boolean): void {
    const drag = this.drag;
    if (!drag) return;
    this.stopAutoPan();
    if (drag.hover !== null) {
      drag.win.clearTimeout(drag.hover);
      drag.hover = null;
    }
    drag.win.removeEventListener('pointermove', this.handlePointerMove, true);
    drag.win.removeEventListener('pointerup', this.handlePointerUp, true);
    drag.win.removeEventListener('pointercancel', this.handlePointerCancel, true);
    drag.win.removeEventListener('keydown', this.handleDragKey, true);
    if (drag.active) {
      if (typeof this.container.releasePointerCapture === 'function') {
        this.container.releasePointerCapture(drag.pointerId);
      }
      this.suppressClick = true;
      this.applyFoldState(drag.folds);
      if (drop && drag.target) {
        if (drag.nodeIds.length > 1) {
          this.moveGroupTo(drag.target.parentId, drag.target.index, drag.nodeIds);
        } else {
          this.moveTo(drag.target.parentId, drag.target.index, drag.nodeId);
        }
      }
    }
    const ghost = drag.ghost;
    if (ghost) {
      if (drag.active && !drop) {
        ghost.style.transition = `transform ${SNAP_BACK_MS}ms ease, opacity ${SNAP_BACK_MS}ms ease`;
        ghost.style.transform = 'translate(0px, 0px)';
        ghost.style.opacity = '0';
        drag.win.setTimeout(() => ghost.remove(), SNAP_BACK_MS);
      } else {
        ghost.remove();
      }
    }
    drag.ghost = null;
    this.container.classList.remove('mm-editor-dragging');
    this.clearDragSource();
    this.indicator.style.display = 'none';
    this.drag = null;
    this.paintSelection();
    this.container.focus({ preventScroll: true });
  }

  private cancelDrag(): void {
    const drag = this.drag;
    if (!drag) return;
    this.stopAutoPan();
    if (drag.hover !== null) drag.win.clearTimeout(drag.hover);
    drag.win.removeEventListener('pointermove', this.handlePointerMove, true);
    drag.win.removeEventListener('pointerup', this.handlePointerUp, true);
    drag.win.removeEventListener('pointercancel', this.handlePointerCancel, true);
    drag.win.removeEventListener('keydown', this.handleDragKey, true);
    if (typeof this.container.releasePointerCapture === 'function') {
      this.container.releasePointerCapture(drag.pointerId);
    }
    drag.ghost?.remove();
    this.container.classList.remove('mm-editor-dragging');
    this.clearDragSource();
    this.indicator.style.display = 'none';
    this.drag = null;
  }

  private applyFoldState(ids: string[]): void {
    this.view.setFoldedIds(ids, { animate: false });
  }

  private subtreeIds(id: string): string[] {
    const ids: string[] = [];
    const visit = (nodeId: string): void => {
      ids.push(nodeId);
      const node = this.doc.nodes.get(nodeId);
      if (!node) return;
      for (const child of node.children) visit(child);
    };
    visit(id);
    return ids;
  }

  private moveByKey(key: string): void {
    const node = this.selectedNode();
    if (!node?.parent) return;
    const parent = this.doc.nodes.get(node.parent);
    if (!parent) return;
    const index = parent.children.indexOf(node.id);
    if (key === 'ArrowUp' && index > 0) {
      this.moveTo(parent.id, index - 1, node.id);
      return;
    }
    if (key === 'ArrowDown' && index < parent.children.length - 1) {
      this.moveTo(parent.id, index + 1, node.id);
      return;
    }
    if (key === 'ArrowLeft' && index > 0) {
      const previous = this.doc.nodes.get(parent.children[index - 1]);
      if (previous) this.moveTo(previous.id, previous.children.length, node.id);
      return;
    }
    if (key === 'ArrowRight' && parent.parent) {
      const grand = this.doc.nodes.get(parent.parent);
      if (grand) this.moveTo(grand.id, grand.children.indexOf(parent.id) + 1, node.id);
    }
  }

  private moveGroupByKey(key: 'ArrowUp' | 'ArrowDown'): void {
    const ids = this.selectedIdsInOrder(this.selectedIds);
    const first = this.doc.nodes.get(ids[0]);
    const parent = first?.parent ? this.doc.nodes.get(first.parent) : undefined;
    if (parent) {
      const selected = new Set(ids);
      const siblings = parent.children.filter((id) => !selected.has(id));
      const firstIndex = parent.children.indexOf(ids[0]);
      const lastIndex = parent.children.indexOf(ids[ids.length - 1]);
      if (key === 'ArrowUp') {
        if (firstIndex <= 0) return;
        const previous = parent.children[firstIndex - 1];
        this.moveGroupTo(parent.id, siblings.indexOf(previous), ids);
        return;
      }
      if (lastIndex >= parent.children.length - 1) return;
      const next = parent.children[lastIndex + 1];
      this.moveGroupTo(parent.id, siblings.indexOf(next) + 1, ids);
    }
  }

  private moveGroupTo(parentId: string, index: number, ids: readonly string[]): boolean {
    const nodes = ids.filter((id) => this.doc.nodes.has(id));
    const result = this.run({ type: 'moveNodes', nodes, parent: parentId, index });
    if (!result) return false;
    this.ensureVisible(this.selectedIds[0]);
    return true;
  }

  private moveTo(parentId: string, index: number, nodeId: string): boolean {
    const node = this.doc.nodes.get(nodeId);
    if (!node) return false;
    if (node.parent === parentId) {
      const parent = this.doc.nodes.get(parentId);
      if (parent && parent.children.indexOf(node.id) === index) return false;
    }
    const result = this.run({ type: 'move', node: node.id, parent: parentId, index });
    if (!result) return false;
    if (this.selectedId) this.ensureVisible(this.selectedId);
    return true;
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (this.notes) {
      this.handleNotesKey(event);
      return;
    }
    if (this.editingGroup) {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.commitGroupEditing();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.cancelGroupEditing();
        return;
      }
      return;
    }
    if (this.editing) {
      this.handleEditingKey(event);
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && event.key === '/') {
      event.preventDefault();
      if (this.selectedId) this.view.toggle(this.selectedId);
      return;
    }
    if (this.selectedBoundaryIndex !== null) {
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        this.deleteGroup(this.selectedBoundaryIndex);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.selectBoundary(null);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.editGroupLabel(this.selectedBoundaryIndex);
        return;
      }
      return;
    }
    if (this.selectedRelationRef) {
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        this.deleteSelectedRelation();
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.startEditingRelationLabel();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.selectRelation(null);
        return;
      }
      return;
    }
    if (!this.selectedId) return;
    if (mod && event.shiftKey && event.key.startsWith('Arrow')) {
      event.preventDefault();
      if (this.selectedIds.length > 1 && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        this.moveGroupByKey(event.key);
      } else {
        this.moveByKey(event.key);
      }
      return;
    }
    switch (event.key) {
      case 'Enter':
        event.preventDefault();
        this.insertAndEdit('insertSibling');
        return;
      case 'Tab':
        event.preventDefault();
        if (event.shiftKey) this.runSelected({ type: 'outdent' });
        else this.insertAndEdit('insertChild');
        return;
      case 'Delete':
      case 'Backspace':
        event.preventDefault();
        if (this.selectedIds.length > 1) {
          this.run({
            type: 'deleteNodes',
            nodes: this.selectedIdsInOrder(this.selectedIds),
          });
          return;
        }
        if (this.selectedNode()?.kind === 'root') return;
        this.runSelected({ type: 'delete' });
        return;
      case ' ':
        if (event.altKey || mod || event.shiftKey) return;
        event.preventDefault();
        this.startEditing();
        return;
      case 'Escape':
        event.preventDefault();
        if (this.selectedIds.length > 1) {
          const anchor = this.selectedId ?? this.selectedIds[0];
          this.selectionOffset = this.offsetOf(anchor);
          this.select(anchor, { reveal: false });
        }
        return;
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight':
        event.preventDefault();
        this.navigate(event.key);
        return;
      default:
        if (event.altKey || mod || event.key.length !== 1) return;
        if (!this.isEmptyLabel(this.selectedNode())) return;
        event.preventDefault();
        this.startEditing(this.selectedId, { initialText: event.key });
    }
  };

  private handleEditingKey(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'z') {
      const editing = this.editing;
      const changed =
        editing !== null &&
        !(
          editing.field.value === editing.original ||
          (editing.blank && editing.field.value === '')
        );
      if (editing && !event.shiftKey && changed) {
        event.preventDefault();
        const field = editing.field;
        field.value = editing.original;
        field.setSelectionRange(field.value.length, field.value.length);
        this.previewEditing();
        this.positionEditing();
        this.paintSelection();
        this.paintEditing();
        return;
      }
      if (editing && !changed) {
        event.preventDefault();
        const emitted = editing.emitted;
        this.completeEditing('switch');
        const undone = event.shiftKey ? this.redo() : this.undo();
        if (!undone) this.publishBaseline(emitted);
      }
      return;
    }
    const editing = this.editing;
    if (
      editing &&
      (event.key === 'Backspace' || event.key === 'Delete') &&
      editing.blank &&
      editing.field.value === ''
    ) {
      const node = this.doc.nodes.get(editing.nodeId);
      if (node?.kind === 'root') return;
      event.preventDefault();
      this.completeEditing('switch');
      this.select(editing.nodeId, { reveal: false });
      this.runSelected({ type: 'delete' });
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.cancelEditing();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.commitEditing();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      this.commitAndInsert(event.shiftKey ? 'outdent' : 'insertChild');
      return;
    }
    if (event.key === 'Enter' && event.shiftKey) {
      const node = this.editing ? this.doc.nodes.get(this.editing.nodeId) : undefined;
      if (node && (node.kind === 'heading' || node.kind === 'root')) {
        event.preventDefault();
        this.onError?.(
          new EditError('E_LABEL', 'A heading label cannot contain a line break', node.id),
        );
      }
    }
  }

  private handleNotesKey(event: KeyboardEvent): void {
    const notes = this.notes;
    if (!notes) return;
    const target = event.target;
    if (!(target instanceof Node) || !notes.panel.contains(target)) {
      notes.field.focus({ preventScroll: true });
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeNotes();
      return;
    }
    if (event.key === 'Enter' && mod) {
      event.preventDefault();
      this.commitNotes({ keepOpen: false });
      return;
    }
    if (mod && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      this.formatNotes('bold');
      return;
    }
    if (mod && event.key.toLowerCase() === 'i') {
      event.preventDefault();
      this.formatNotes('italic');
    }
  }

  private openNotes(node: EditNode): void {
    const doc = this.container.ownerDocument;
    const panel = doc.createElement('div');
    panel.className = 'mm-editor-notes';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Notes');

    const header = doc.createElement('div');
    header.className = 'mm-editor-notes-header';
    const icon = noteIcon(doc, NOTE_ICON);
    icon.classList.add('mm-editor-notes-icon');
    const title = doc.createElement('span');
    title.className = 'mm-editor-notes-title';
    title.textContent = 'Notes';
    const label = doc.createElement('span');
    label.className = 'mm-editor-notes-label';
    label.textContent = 'Markdown';
    header.append(icon, title, label);

    const toolbar = doc.createElement('div');
    toolbar.className = 'mm-editor-notes-toolbar';
    toolbar.addEventListener('mousedown', (event) => event.preventDefault());
    for (const action of NOTE_ACTIONS) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'mm-editor-notes-button';
      button.setAttribute('aria-label', action.name);
      button.setAttribute('title', action.name);
      button.append(noteIcon(doc, action.icon));
      button.addEventListener('click', () => this.formatNotes(action.format));
      toolbar.append(button);
    }

    const field = doc.createElement('textarea');
    field.className = 'mm-editor-notes-field';
    field.setAttribute('aria-label', 'Note text');
    field.spellcheck = false;
    field.value = notesText(this.doc, node);

    panel.append(header, toolbar, field);
    this.layer.append(panel);
    this.notes = { nodeId: node.id, original: field.value, panel, field };
    doc.addEventListener('mousedown', this.handleDocumentMouseDown);
    this.positionNotes();
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }

  private handleDocumentMouseDown = (event: MouseEvent): void => {
    const notes = this.notes;
    if (!notes) return;
    const target = event.target;
    if (target instanceof Node && notes.panel.contains(target)) return;
    this.commitNotes({ keepOpen: false });
  };

  private closeNotes(focus = true): void {
    const notes = this.notes;
    if (!notes) return;
    this.container.ownerDocument.removeEventListener('mousedown', this.handleDocumentMouseDown);
    notes.panel.remove();
    this.notes = null;
    if (focus && !this.destroyed) this.container.focus({ preventScroll: true });
  }

  private commitNotes(options: { keepOpen: boolean }): 'none' | 'changed' | 'error' {
    const notes = this.notes;
    if (!notes) return 'none';
    const text = notes.field.value;
    if (text === notes.original) {
      if (!options.keepOpen) this.closeNotes();
      return 'none';
    }
    const before = this.historyEntry();
    const result = this.apply({ type: 'setNotes', node: notes.nodeId, text });
    if (!result) return 'error';
    notes.original = text;
    if (result.edits.length) this.history.push(before);
    if (options.keepOpen) {
      notes.field.focus({ preventScroll: true });
      this.positionNotes();
    } else {
      this.closeNotes();
    }
    return result.edits.length ? 'changed' : 'none';
  }

  private positionNotes(): void {
    const notes = this.notes;
    if (!notes) return;
    const rect = this.view.screenRect(notes.nodeId);
    if (!rect) {
      this.closeNotes();
      return;
    }
    const box = this.container.getBoundingClientRect();
    const margin = 8;
    const width = Math.max(0, Math.min(400, box.width - margin * 2));
    notes.panel.style.width = `${width}px`;
    notes.panel.style.maxHeight = `${Math.max(80, box.height / 2)}px`;
    const height = notes.panel.getBoundingClientRect().height || 220;
    const below = rect.y + rect.height + margin;
    const above = rect.y - margin - height;
    const preferred = below + height <= box.y + box.height ? below : above;
    const top = Math.max(box.y + margin, Math.min(preferred, box.y + box.height - margin - height));
    const left = Math.max(
      box.x + margin,
      Math.min(rect.x + rect.width / 2 - width / 2, box.x + box.width - margin - width),
    );
    notes.panel.style.left = `${left - box.x}px`;
    notes.panel.style.top = `${top - box.y}px`;
  }

  private formatNotes(format: NoteFormat): void {
    const notes = this.notes;
    if (!notes) return;
    const field = notes.field;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const value = field.value;
    const selected = value.slice(start, end);
    if (format === 'bold') {
      this.wrapNotes(field, '**', '**');
      return;
    }
    if (format === 'italic') {
      this.wrapNotes(field, '_', '_');
      return;
    }
    if (format === 'code') {
      const run = '`'.repeat(backtickRun(selected));
      this.wrapNotes(field, run, run);
      return;
    }
    if (format === 'link') {
      const url = start + selected.length + 3;
      field.value = `${value.slice(0, start)}[${selected}](url)${value.slice(end)}`;
      field.focus({ preventScroll: true });
      field.setSelectionRange(url, url + 3);
      this.positionNotes();
      return;
    }
    if (format === 'quote') {
      if (!selected) {
        const from = value.lastIndexOf('\n', start - 1) + 1;
        const caret = start + 2;
        field.value = `${value.slice(0, from)}> ${value.slice(from)}`;
        field.focus({ preventScroll: true });
        field.setSelectionRange(caret, caret);
        this.positionNotes();
        return;
      }
      const from = value.lastIndexOf('\n', start - 1) + 1;
      const lineEnd = value.indexOf('\n', end);
      const to = lineEnd === -1 ? value.length : lineEnd;
      const quoted = value
        .slice(from, to)
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
      field.value = value.slice(0, from) + quoted + value.slice(to);
      field.focus({ preventScroll: true });
      field.setSelectionRange(from, from + quoted.length);
      this.positionNotes();
      return;
    }
    const fence = '`'.repeat(Math.max(3, backtickRun(selected)));
    const body = selected
      ? `${fence}\n${selected}${selected.endsWith('\n') ? '' : '\n'}${fence}`
      : `${fence}\n\n${fence}`;
    const caret = start + fence.length + 1;
    field.value = value.slice(0, start) + body + value.slice(end);
    field.focus({ preventScroll: true });
    field.setSelectionRange(caret, caret);
    this.positionNotes();
  }

  private wrapNotes(field: HTMLTextAreaElement, prefix: string, suffix: string): void {
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const value = field.value;
    const selected = value.slice(start, end);
    field.value = `${value.slice(0, start)}${prefix}${selected}${suffix}${value.slice(end)}`;
    const caret = start + prefix.length;
    field.focus({ preventScroll: true });
    field.setSelectionRange(caret, selected ? caret + selected.length : caret);
    this.positionNotes();
  }

  private insertAndEdit(kind: 'insertSibling' | 'insertChild'): void {
    const id = this.selectedId;
    if (!id) return;
    const node = this.doc.nodes.get(id);
    if (!node) return;
    if (kind === 'insertSibling' && node.kind === 'root') {
      if (this.canCreateRoot(node)) {
        this.startEditing(id, { selectAll: true });
        return;
      }
      if (!node.block) {
        const refusal = this.rootRefusal(node);
        if (refusal) this.onError?.(refusal);
        return;
      }
      kind = 'insertChild';
    }
    const result = this.run({ type: kind, node: id, text: this.placeholder });
    if (result) this.editCreated(result);
  }

  private editCreated(result: EditResult): void {
    const created = nodeAtOffset(result.document, result.selection);
    if (!created) return;
    this.select(created.id);
    this.startEditing(created.id, { selectAll: true });
  }

  private runSelected(command: CommandWithoutNode): EditResult | null {
    const id = this.selectedId;
    if (!id) return null;
    return this.run({ ...command, node: id });
  }

  private run(command: Command): EditResult | null {
    const before = this.historyEntry();
    const result = this.apply(command);
    if (result && this.doc.source !== before.source) this.history.push(before);
    return result;
  }

  private apply(command: Command): EditResult | null {
    try {
      return this.applyResult(applyCommand(this.doc, command), command);
    } catch (error) {
      this.onError?.(error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  }

  private applyDraft(draft: EditResult, command: Command): EditResult | null {
    try {
      return this.applyResult(draft, command);
    } catch (error) {
      this.onError?.(error instanceof Error ? error : new Error(String(error)));
      return null;
    }
  }

  private applyResult(result: EditResult, command: Command): EditResult {
    const folds = this.captureFolds(this.doc);
    const editing = this.editing;
    const source = this.doc.source;
    this.doc = result.document;
    if (this.doc.source === source) return result;
    if (!result.edits.length) return result;
    if (editing && command.type === 'setLabel' && command.node === editing.nodeId) {
      const target = nodeAtOffset(result.document, result.selection);
      if (target) {
        editing.nodeId = target.id;
        editing.previewId = target.id;
      }
    }
    if (this.renderedSource !== this.doc.source) {
      if (editing) {
        editing.preview = false;
        editing.previewId = editing.nodeId;
      }
      this.render(this.doc.source, result.tree);
    }
    this.restoreFolds(folds, result);
    if (command.type === 'moveNodes') {
      const children = result.document.nodes.get(command.parent)?.children ?? [];
      const moved = children.slice(command.index, command.index + command.nodes.length);
      const anchor = moved[0];
      this.selectionOffset = this.offsetOf(anchor);
      this.selectGroup(moved, anchor, { reveal: false });
    } else if (command.type === 'createGroup') {
      this.selectedRelationRef = null;
      this.selectedBoundaryIndex = result.document.graph.groups.length - 1;
      this.selectedId = null;
      this.selectedIds = [];
      this.paintSelection();
    } else if (command.type === 'deleteGroup') {
      this.selectedBoundaryIndex = null;
      this.selectAt(result.selection, { reveal: false });
    } else if (command.type === 'setGroupLabel') {
      this.selectedRelationRef = null;
      this.selectedBoundaryIndex = command.groupIndex;
      this.selectedId = null;
      this.selectedIds = [];
      this.paintSelection();
    } else if (
      command.type === 'createEdge' ||
      command.type === 'deleteEdge' ||
      command.type === 'setEdgeLabel'
    ) {
      if (command.type === 'deleteEdge') {
        this.selectRelation(null);
      } else if (command.type === 'createEdge') {
        const edges = result.document.graph?.edges;
        const edge = edges && edges.length > 0 ? edges[edges.length - 1] : undefined;
        this.selectRelation(edge ? { from: edge.from, to: edge.to } : null);
      } else if (command.type === 'setEdgeLabel') {
        this.selectRelation({ from: command.from, to: command.to });
      }
    } else {
      this.selectAt(result.selection, { reveal: false });
    }
    if (command.type === 'setNotes') this.select(command.node, { reveal: false });
    if (command.type === 'setLayout') {
      this.layout = command.layout;
      if (this.pendingLayoutRelation) {
        this.selectRelation(this.pendingLayoutRelation);
      } else if (this.pendingLayoutBoundary !== null && this.pendingLayoutBoundary !== undefined) {
        this.selectBoundary(this.pendingLayoutBoundary);
      } else if (this.pendingLayoutGroup && this.pendingLayoutGroup.length > 1) {
        const ids = this.pendingLayoutGroup.filter((id) => this.doc.nodes.has(id));
        if (ids.length > 1) {
          const anchor = command.node && ids.includes(command.node) ? command.node : ids[0];
          this.selectionOffset = this.offsetOf(anchor);
          this.selectGroup(ids, anchor, { reveal: false });
        }
      } else if (command.node && this.doc.nodes.has(command.node)) {
        this.select(command.node, { reveal: false });
      }
      this.pendingLayoutRelation = null;
      this.pendingLayoutBoundary = null;
      this.pendingLayoutGroup = null;
    }
    this.emitChange();
    return result;
  }

  private commitEditing(options: { history?: boolean } = {}): 'none' | 'changed' | 'error' {
    const editing = this.editing;
    if (!editing) return 'none';
    const text = editing.field.value;
    if (text === editing.original || (editing.blank && text === '')) {
      this.completeEditing('cancel');
      return 'none';
    }
    const before = this.historyEntry();
    const source = this.doc.source;
    const command = this.labelCommand(editing, text);
    const draft =
      editing.draft && editing.draftText === text && editing.draftBase === this.doc.source
        ? editing.draft
        : null;
    const result = draft ? this.applyDraft(draft, command) : this.apply(command);
    if (!result) return 'error';
    if (this.doc.source === source) {
      this.completeEditing('cancel');
      return 'none';
    }
    if (options.history !== false) this.history.push(before);
    this.completeEditing('commit', false);
    return 'changed';
  }

  private cancelEditing(): void {
    this.completeEditing('cancel');
  }

  private commitAndInsert(kind: 'insertChild' | 'outdent'): void {
    const before = this.historyEntry();
    const source = this.doc.source;
    const state = this.commitEditing({ history: false });
    if (state === 'error') return;
    const node = this.selectedNode();
    if (!node) return;
    if (kind === 'outdent') {
      this.apply({ type: 'outdent', node: node.id });
      if (this.doc.source !== source) this.history.push(before);
      return;
    }
    const result = this.apply({
      type: kind,
      node: node.id,
      text: this.placeholder,
    });
    if (this.doc.source !== source) this.history.push(before);
    if (result) this.editCreated(result);
  }

  private previewEditing(): void {
    const editing = this.editing;
    if (!editing) return;
    const text = editing.field.value;
    if (text === editing.original || (editing.blank && text === '')) {
      this.restorePreview(editing, true);
      return;
    }
    const base = this.doc.source;
    try {
      const result = applyCommand(this.doc, this.labelCommand(editing, text));
      editing.draft = result;
      editing.draftText = text;
      editing.draftBase = base;
      this.schedulePreview();
      const source = result.document.source;
      if (source === this.doc.source) {
        const emitted = editing.emitted;
        editing.emitted = null;
        this.publishBaseline(emitted);
      } else if (editing.emitted !== source) {
        editing.emitted = source;
        this.emitDraftChange({
          source,
          selection: result.selection,
          document: result.document,
        });
      }
    } catch {
      return;
    }
  }

  private snapshotDraft(editing: Editing, text: string): string {
    const draft = editing.draft;
    if (draft && editing.draftText === text && editing.draftBase === this.doc.source) {
      return draft.document.source;
    }
    if (editing.draftBase === this.doc.source) return editing.emitted ?? this.doc.source;
    try {
      return applyCommand(this.doc, this.labelCommand(editing, text)).document.source;
    } catch {
      return this.doc.source;
    }
  }

  private labelCommand(editing: Editing, text: string): Command {
    return editing.createRoot
      ? { type: 'createRootHeading', node: editing.nodeId, text }
      : { type: 'setLabel', node: editing.nodeId, text };
  }

  private render(source: string, tree: MarkmapNode): void {
    this.view.setGraph?.(this.doc.graph, this.doc.identities);
    this.view.setTree(tree);
    this.renderedSource = source;
  }

  private schedulePreview(): void {
    if (this.previewFrame !== null) return;
    this.previewFrame = window.requestAnimationFrame(this.renderPreview);
  }

  private cancelPreview(): void {
    if (this.previewFrame === null) return;
    window.cancelAnimationFrame(this.previewFrame);
    this.previewFrame = null;
  }

  private renderPreview = (): void => {
    this.previewFrame = null;
    const editing = this.editing;
    if (!editing || !editing.draft) return;
    if (editing.draftBase !== this.doc.source) return;
    const result = editing.draft;
    const folds = this.captureFolds(this.doc);
    this.previewing = true;
    try {
      this.render(result.document.source, result.tree);
      this.restoreFolds(folds, result);
    } finally {
      this.previewing = false;
    }
    const target = nodeAtOffset(result.document, result.selection);
    editing.previewId = target?.id ?? editing.previewId;
    editing.preview = true;
    this.positionEditing();
    this.paintSelection();
    this.paintEditing();
  };

  private restorePreview(editing: Editing, notifyBaseline = false): void {
    this.cancelPreview();
    if (editing.preview) {
      const parsed = parseDocument(this.doc.source);
      this.previewing = true;
      try {
        this.render(this.doc.source, parsed.tree);
        this.view.setFoldedIds(editing.folds, { animate: false });
      } finally {
        this.previewing = false;
      }
      editing.preview = false;
      editing.previewId = editing.nodeId;
      this.selectedId = editing.nodeId;
      this.selectedIds = [editing.nodeId];
    }
    editing.draft = null;
    editing.draftText = null;
    editing.draftBase = null;
    const emitted = editing.emitted;
    editing.emitted = null;
    if (notifyBaseline) this.publishBaseline(emitted);
  }

  private setMode(editing: boolean): void {
    this.container.classList.toggle(MODE_EDIT, editing);
    this.container.classList.toggle(MODE_SELECT, !editing);
  }

  private completeEditing(reason: 'commit' | 'cancel' | 'lost' | 'switch', restore = true): void {
    const editing = this.editing;
    if (!editing) return;
    const emitted = editing.emitted;
    this.stopEditingUi(restore);
    if ((reason === 'cancel' || reason === 'lost') && emitted !== null) {
      this.publishBaseline(emitted);
    }
  }

  private publishBaseline(emitted: string | null): void {
    if (emitted === null || emitted === this.doc.source) return;
    this.emitDraftChange(this.committedChange());
  }

  private stopEditingUi(restore = true): void {
    if (!this.editing) return;
    this.cancelPreview();
    if (restore) this.restorePreview(this.editing);
    this.editing.field.style.display = 'none';
    this.editing = null;
    this.setMode(false);
    this.paintEditing();
    this.paintSelection();
    this.container.focus({ preventScroll: true });
  }

  private positionEditing(): void {
    const editing = this.editing;
    if (!editing) return;
    const rect = this.view.screenRect(editing.previewId);
    if (!rect) {
      this.completeEditing('lost');
      return;
    }
    const box = this.container.getBoundingClientRect();
    const field = editing.field;
    const scale = this.view.scale;
    const label = this.view.labelStyle?.(editing.previewId);
    const fontSize =
      label?.font.size ?? (Number.parseFloat(getComputedStyle(field).fontSize) || 16);
    const lineHeight = label?.font.lineHeight ?? 20;
    const padding = label?.padding ?? [0, 8, 0, 8];
    if (label) {
      field.style.fontFamily = label.font.family;
      field.style.fontSize = `${label.font.size}px`;
      field.style.fontWeight = String(label.font.weight);
      field.style.fontStyle = label.font.style;
      field.style.lineHeight = `${label.font.lineHeight}px`;
      field.style.color = label.fill;
    }
    field.style.padding = `${padding[0]}px ${padding[1]}px ${padding[2]}px ${padding[3]}px`;
    const context = field.ownerDocument.createElement('canvas').getContext('2d');
    if (context) context.font = getComputedStyle(field).font;
    const textWidth =
      field.value.split('\n').reduce((max, line) => {
        if (!context) return Math.max(max, line.length * fontSize * 0.85);
        return Math.max(max, context.measureText(line).width);
      }, 0) +
      padding[1] +
      padding[3];
    const width = Math.max(rect.width / scale, textWidth, 40);
    const rows = field.value.split('\n').length;
    const direction = this.view.direction(editing.previewId);
    const align =
      label?.align ??
      (direction === 'left'
        ? 'right'
        : direction === 'top' || direction === 'bottom'
          ? 'center'
          : 'left');
    const textAlign = align === 'start' ? 'left' : align === 'end' ? 'right' : align;
    const left =
      textAlign === 'center'
        ? rect.x + rect.width / 2 - (width * scale) / 2
        : textAlign === 'right'
          ? rect.x + rect.width - width * scale
          : rect.x;
    field.style.left = `${left - box.x}px`;
    field.style.top = `${rect.y - box.y}px`;
    field.style.width = `${width}px`;
    field.style.height = `${Math.max(
      1,
      rect.height / scale,
      rows * lineHeight + padding[0] + padding[2],
    )}px`;
    field.style.textAlign = textAlign;
    field.style.transform = `scale(${scale})`;
  }

  private navigate(key: string): void {
    const node = this.selectedNode();
    if (!node) return;
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const parent = node.parent ? this.doc.nodes.get(node.parent) : undefined;
      if (!parent) return;
      const index = parent.children.indexOf(node.id);
      const next = parent.children[index + (key === 'ArrowUp' ? -1 : 1)];
      if (next) this.select(next);
      return;
    }
    if (key === 'ArrowLeft') {
      if (node.parent) this.select(node.parent);
      return;
    }
    if (this.view.foldedIds.has(node.id)) {
      this.view.setFolded(node.id, false);
      return;
    }
    const child = node.children[0];
    if (child) this.select(child);
  }

  private selectFromClick(id: string, event: MouseEvent): void {
    const node = this.doc.nodes.get(id);
    if (!node) return;
    const anchor = this.selectedNode();
    const parentId = node.parent;
    const sameParent = anchor !== undefined && parentId !== null && anchor.parent === parentId;
    if (sameParent && anchor) {
      const parent = this.doc.nodes.get(node.parent ?? this.doc.root);
      if (parent) {
        if (event.shiftKey) {
          const from = parent.children.indexOf(anchor.id);
          const to = parent.children.indexOf(node.id);
          const start = Math.min(from, to);
          const end = Math.max(from, to);
          this.selectionOffset = this.offsetOf(anchor.id);
          this.selectGroup(parent.children.slice(start, end + 1), anchor.id, { reveal: false });
          return;
        } else if (event.metaKey || event.ctrlKey) {
          if (node.id === anchor.id) {
            this.selectionOffset = this.offsetOf(anchor.id);
            return;
          }
          const ids = this.selectedIds.includes(node.id)
            ? this.selectedIds.filter((selected) => selected !== node.id)
            : [...this.selectedIds, node.id];
          this.selectionOffset = this.offsetOf(anchor.id);
          this.selectGroup(ids, anchor.id, { reveal: false });
          return;
        }
      }
    }
    this.selectionOffset = this.offsetOf(node.id);
    this.select(node.id, { reveal: false });
  }

  private offsetOf(id: string): number {
    const node = this.doc.nodes.get(id);
    return node?.label?.start ?? node?.block?.start ?? this.selectionOffset;
  }

  private selectedIdsInOrder(ids: readonly string[]): string[] {
    const selected = new Set(ids.filter((id) => this.doc.nodes.has(id)));
    return this.doc.order.filter((id) => selected.has(id));
  }

  private selectAt(offset: number, options: { reveal?: boolean } = {}): void {
    this.selectionOffset = offset;
    const node = nodeAtOffset(this.doc, offset);
    const fallback = this.doc.nodes.size === 1 ? this.doc.root : null;
    this.select(node?.id ?? fallback, options);
  }

  private select(id: string | null, options: { reveal?: boolean } = {}): void {
    this.selectGroup(id ? [id] : [], id, options);
  }

  private selectGroup(
    ids: readonly string[],
    anchor: string | null,
    options: { reveal?: boolean } = {},
  ): void {
    this.selectedRelationRef = null;
    const ordered = this.selectedIdsInOrder(ids);
    this.selectedIds = ordered;
    this.selectedId = anchor && ordered.includes(anchor) ? anchor : (ordered[0] ?? null);
    this.paintSelection();
    if (this.selectedId && options.reveal !== false) this.ensureVisible(this.selectedId);
  }

  private ensureVisible(id: string): void {
    const rect = this.view.screenRect(id);
    const box = this.container.getBoundingClientRect();
    if (!rect) {
      this.view.focusNode(id, { animate: false });
      return;
    }
    const margin = 8;
    const outside =
      rect.x < box.x + margin ||
      rect.y < box.y + margin ||
      rect.x + rect.width > box.x + box.width - margin ||
      rect.y + rect.height > box.y + box.height - margin;
    if (outside) this.view.focusNode(id, { animate: false });
  }

  private selectedNode(): EditNode | undefined {
    return this.selectedId ? this.doc.nodes.get(this.selectedId) : undefined;
  }

  private canCreateRoot(node: EditNode | undefined): boolean {
    return node?.kind === 'root' && this.doc.rootPolicy.canCreateHeading;
  }

  private rootRefusal(node: EditNode): EditError | null {
    return node.kind === 'root' ? rootHeadingRefusal(this.doc, node.id) : null;
  }

  private isEmptyLabel(node: EditNode | undefined): boolean {
    if (node === undefined) return false;
    const label = labelText(this.doc, node);
    const empty = label === EMPTY_LABEL || label.trim() === '';
    return empty && (node.kind === 'root' || node.capabilities.editLabel);
  }

  private historyEntry(): HistoryEntry {
    const group = this.selectedIdsInOrder(this.selectedIds);
    const entry: HistoryEntry = {
      source: this.doc.source,
      selection: this.selectedId ? this.offsetOf(this.selectedId) : this.selectionOffset,
      folded: [...this.view.foldedIds],
      selectedGroup: this.selectedBoundaryIndex,
      selectedRelation: this.selectedRelationRef ? { ...this.selectedRelationRef } : null,
    };
    if (group.length > 1) entry.group = group.map((id) => this.offsetOf(id));
    return entry;
  }

  private restore(entry: HistoryEntry): void {
    const parsed = parseDocument(entry.source);
    this.closeNotes(false);
    this.completeEditing('switch', false);
    this.doc = parsed.document;
    this.title = typeof parsed.frontmatter.title === 'string' ? parsed.frontmatter.title : '';
    this.layout = extractLayout(parsed.frontmatter);
    this.render(this.doc.source, parsed.tree);
    this.view.setFoldedIds(entry.folded, { animate: false });
    this.restoreSelection(entry);
    this.emitChange();
  }

  private restoreSelection(entry: HistoryEntry): void {
    if (entry.selectedRelation) {
      this.selectRelation(entry.selectedRelation);
      return;
    }
    if (
      entry.selectedGroup !== undefined &&
      entry.selectedGroup !== null &&
      entry.selectedGroup >= 0 &&
      entry.selectedGroup < this.doc.graph.groups.length
    ) {
      this.selectBoundary(entry.selectedGroup);
      return;
    }
    this.selectBoundary(null);
    const group = entry.group;
    if (group?.length) {
      const ids: string[] = [];
      for (const offset of group) {
        const node = nodeAtOffset(this.doc, offset);
        if (node && !ids.includes(node.id)) ids.push(node.id);
      }
      const anchor = nodeAtOffset(this.doc, entry.selection);
      const anchorId = anchor && ids.includes(anchor.id) ? anchor.id : ids[0];
      this.selectionOffset = this.offsetOf(anchorId);
      this.selectGroup(ids, anchorId, { reveal: false });
      return;
    }
    this.selectAt(entry.selection, { reveal: false });
  }

  private captureFolds(doc: MarkdownDocument): Array<{ offset: number }> {
    const anchors: Array<{ offset: number }> = [];
    for (const id of this.view.foldedIds) {
      const node = doc.nodes.get(id);
      if (node?.block) anchors.push({ offset: node.block.start });
    }
    return anchors;
  }

  private restoreFolds(anchors: Array<{ offset: number }>, result: EditResult): void {
    const ids = new Set<string>();
    for (const anchor of anchors) {
      if (result.edits.some((edit) => anchor.offset >= edit.from && anchor.offset < edit.to)) {
        continue;
      }
      const offset = mapOffset(result.edits, anchor.offset);
      const node = nodeAtOffset(result.document, offset);
      if (node?.block?.start === offset) ids.add(node.id);
    }
    if (!ids.size) return;
    this.view.setFoldedIds(new Set([...this.view.foldedIds, ...ids]), { animate: false });
  }

  private paintSelection(): void {
    this.paintRelationPaths();
    this.view.element.querySelectorAll('.mm-editor-selected').forEach((element) => {
      element.classList.remove('mm-editor-selected');
    });
    this.view.element.querySelectorAll('.mm-editor-group-selected').forEach((element) => {
      element.classList.remove('mm-editor-group-selected');
    });
    this.view.element.querySelectorAll('.mm-editor-relation-selected').forEach((element) => {
      element.classList.remove('mm-editor-relation-selected');
    });
    for (const box of this.extraSelectionBoxes) box.remove();
    this.extraSelectionBoxes.length = 0;

    if (this.selectedBoundaryIndex !== null) {
      const groupEl = this.view.element.querySelector(
        `g[data-group-id="group-${this.selectedBoundaryIndex}"]`,
      );
      if (groupEl) groupEl.classList.add('mm-editor-group-selected');
      const rect = this.view.groupScreenRect?.(this.selectedBoundaryIndex);
      if (rect) {
        const box = this.container.getBoundingClientRect();
        this.selectionBox.style.display = 'block';
        this.selectionBox.style.left = `${rect.x - box.x - 2}px`;
        this.selectionBox.style.top = `${rect.y - box.y - 2}px`;
        this.selectionBox.style.width = `${rect.width + 4}px`;
        this.selectionBox.style.height = `${rect.height + 4}px`;
        this.connectHandle.style.display = 'none';
        return;
      }
    }

    if (this.selectedRelationRef) {
      const { from, to } = this.selectedRelationRef;
      const relEl = this.view.element.querySelector(`[data-key="relation:${from}:${to}"]`);
      relEl?.classList.add('mm-editor-relation-selected');
      this.selectionBox.style.display = 'none';
      this.connectHandle.style.display = 'none';
      return;
    }

    const painted = this.editing ? [this.editing.previewId] : this.selectedIds;
    for (const id of painted) this.nodeGroup(id)?.classList.add('mm-editor-selected');
    const id = this.editing?.previewId ?? this.selectedId;
    if (!id) {
      this.selectionBox.style.display = 'none';
      this.connectHandle.style.display = 'none';
      return;
    }
    const selected = this.doc.nodes.get(id);
    if (!this.editing && selected?.kind === 'root' && this.doc.source.trim() === '') {
      this.selectionBox.style.display = 'none';
      this.connectHandle.style.display = 'none';
      return;
    }
    if (this.drag?.active || this.connectDrag?.active) {
      this.selectionBox.style.display = 'none';
      this.connectHandle.style.display = 'none';
      return;
    }
    const boxes: HTMLDivElement[] = [this.selectionBox];
    while (boxes.length < painted.length) {
      const box = this.container.ownerDocument.createElement('div');
      box.className = 'mm-editor-selection';
      this.layer.insertBefore(box, this.indicator);
      this.extraSelectionBoxes.push(box);
      boxes.push(box);
    }
    const box = this.container.getBoundingClientRect();
    for (const [index, nodeId] of painted.entries()) {
      const frame = boxes[index];
      if (!frame) continue;
      const rect = this.view.screenRect(nodeId);
      if (!rect) {
        frame.style.display = 'none';
        continue;
      }
      frame.style.display = 'block';
      frame.style.left = `${rect.x - box.x - 2}px`;
      frame.style.top = `${rect.y - box.y - 2}px`;
      frame.style.width = `${rect.width + 4}px`;
      frame.style.height = `${rect.height + 4}px`;
    }

    if (
      this.selectedIds.length === 1 &&
      !this.editing &&
      !this.notes &&
      !this.drag?.active &&
      !this.connectDrag?.active &&
      selected &&
      !selected.opaque
    ) {
      const handlePoint = this.connectHandlePosition(selected.id);
      if (handlePoint) {
        const layerRect = this.layer.getBoundingClientRect();
        this.connectHandle.style.left = `${handlePoint.x - layerRect.x}px`;
        this.connectHandle.style.top = `${handlePoint.y - layerRect.y}px`;
        this.connectHandle.style.display = 'block';
      } else {
        this.connectHandle.style.display = 'none';
      }
    } else {
      this.connectHandle.style.display = 'none';
    }
  }

  private paintRelationPaths(): void {
    for (const relation of this.view.element.querySelectorAll('[data-key^="relation:"]')) {
      for (const path of relation.querySelectorAll<SVGPathElement>(':scope > path')) {
        path.classList.remove('mm-relation-line', 'mm-relation-arrow');
        if (path.style.stroke && path.style.stroke !== 'transparent') {
          path.classList.add('mm-relation-line');
        }
        if (path.style.fill && path.style.fill !== 'none') {
          path.classList.add('mm-relation-arrow');
        }
      }
    }
  }

  private connectHandlePosition(nodeId: string): ConnectHandlePosition | undefined {
    const rect = this.view.screenRect(nodeId);
    if (!rect) return undefined;
    const containerRect = this.container.getBoundingClientRect();
    const viewRect = this.view.element.getBoundingClientRect();
    const bounds = viewRect.width > 0 && viewRect.height > 0 ? viewRect : containerRect;
    const scale = this.view.scale > 0 ? this.view.scale : 1;
    const margin = CONNECT_FOLD_HIT_RADIUS * scale + CONNECT_HANDLE_HALF_SIZE + CONNECT_HANDLE_GAP;
    const direction = this.view.direction(nodeId);

    if (direction === 'bottom') {
      const right = rect.x + rect.width + margin;
      const left = rect.x - margin;
      const rightFits = right + CONNECT_HANDLE_HALF_SIZE <= bounds.right;
      const leftFits = left - CONNECT_HANDLE_HALF_SIZE >= bounds.left;
      const side: ConnectHandleSide = rightFits || !leftFits ? 'right' : 'left';
      return {
        x: side === 'right' ? right : left,
        y: rect.y + rect.height / 2,
        side,
      };
    }

    const above = rect.y - margin;
    const below = rect.y + rect.height + margin;
    const aboveFits = above - CONNECT_HANDLE_HALF_SIZE >= bounds.top;
    const side: ConnectHandleSide = aboveFits ? 'top' : 'bottom';
    return {
      x: rect.x + rect.width / 2,
      y: side === 'top' ? above : below,
      side,
    };
  }

  private connectHandleCenter(nodeId: string): ConnectHandlePosition | undefined {
    const position = this.connectHandlePosition(nodeId);
    if (!position) return undefined;
    const rect = this.connectHandle.getBoundingClientRect();
    if (this.connectHandle.style.display !== 'none' && rect.width > 0 && rect.height > 0) {
      return {
        ...position,
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
      };
    }
    return position;
  }

  private handleConnectHandlePointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') return;
    if (event.button !== 0 || event.isPrimary === false) return;
    const sourceId = this.selectedId;
    if (!sourceId) return;
    event.preventDefault();
    event.stopPropagation();
    const win = this.container.ownerDocument.defaultView ?? window;
    this.connectDrag = {
      sourceId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
      targetId: null,
      win,
    };
    win.addEventListener('pointermove', this.handleConnectPointerMove, true);
    win.addEventListener('pointerup', this.handleConnectPointerUp, true);
    win.addEventListener('pointercancel', this.handleConnectPointerCancel, true);
    win.addEventListener('keydown', this.handleConnectDragKey, true);
  };

  private handleConnectPointerMove = (event: PointerEvent): void => {
    const drag = this.connectDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) {
        return;
      }
      drag.active = true;
      this.container.classList.add('mm-editor-connecting');
    }
    this.updateConnectDrag(drag);
  };

  private handleConnectPointerUp = (event: PointerEvent): void => {
    const drag = this.connectDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      this.finishConnectDrag(false);
      return;
    }
    drag.clientX = event.clientX;
    drag.clientY = event.clientY;
    this.finishConnectDrag(false);
  };

  private handleConnectPointerCancel = (): void => {
    this.finishConnectDrag(true);
  };

  private handleConnectDragKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.finishConnectDrag(true);
    }
  };

  private updateConnectDrag(drag: ConnectDragState): void {
    let candidateId: string | null = null;
    const hit = this.hitAt(drag);
    if (hit?.kind === 'node' && hit.nodeId) {
      candidateId = hit.nodeId;
    } else {
      const elem = drag.win.document.elementFromPoint(drag.clientX, drag.clientY);
      const nodeElem = elem?.closest('[data-key^="node:"]');
      const attr = nodeElem?.getAttribute('data-key');
      if (attr && attr.startsWith('node:')) {
        candidateId = attr.slice('node:'.length);
      }
    }
    const targetId =
      candidateId && this.isValidConnectTarget(drag.sourceId, candidateId) ? candidateId : null;
    if (drag.targetId !== targetId) {
      if (drag.targetId) {
        this.nodeGroup(drag.targetId)?.classList.remove('mm-editor-connect-target');
      }
      drag.targetId = targetId;
      if (drag.targetId) {
        this.nodeGroup(drag.targetId)?.classList.add('mm-editor-connect-target');
      }
    }
    this.updateConnectPreview(drag);
  }

  private updateConnectPreview(drag: ConnectDragState): void {
    const handlePosition = this.connectHandleCenter(drag.sourceId);
    const sRect = this.view.screenRect(drag.sourceId);
    if (!handlePosition || !sRect) {
      this.connectPreviewSvg.style.display = 'none';
      return;
    }
    const [sX, sY] = this.view.layoutPoint(handlePosition.x, handlePosition.y);
    let [tX, tY] = this.view.layoutPoint(drag.clientX, drag.clientY);

    if (drag.targetId) {
      const tRect = this.view.screenRect(drag.targetId);
      if (tRect) {
        const tDir = this.view.direction(drag.targetId);
        const targetX = tDir === 'left' ? tRect.x + tRect.width : tRect.x;
        const targetY = tRect.y + tRect.height / 2;
        [tX, tY] = this.view.layoutPoint(targetX, targetY);
      }
    }

    const dx = tX - sX;
    const dy = tY - sY;
    const dist = Math.hypot(dx, dy);
    const transform = this.view.transform;
    const scale = transform.k > 0 ? transform.k : 1;
    const offset = Math.max(20, Math.min(dist * scale * 0.4, 120)) / scale;
    const cp1X =
      handlePosition.side === 'left'
        ? sX - offset
        : handlePosition.side === 'right'
          ? sX + offset
          : sX;
    const cp1Y =
      handlePosition.side === 'top'
        ? sY - offset
        : handlePosition.side === 'bottom'
          ? sY + offset
          : sY;
    const cp2X = dx >= 0 ? tX - offset : tX + offset;
    const cp2Y = tY;

    const viewRect = this.view.element.getBoundingClientRect();
    const layerRect = this.layer.getBoundingClientRect();
    this.connectPreviewGroup.setAttribute(
      'transform',
      `translate(${viewRect.x - layerRect.x + transform.x},${viewRect.y - layerRect.y + transform.y}) scale(${scale})`,
    );
    const d = `M${sX},${sY}C${cp1X},${cp1Y} ${cp2X},${cp2Y} ${tX},${tY}`;
    this.connectPreviewLine.setAttribute('d', d);

    const angle = dx >= 0 ? 0 : Math.PI;
    const baseX = tX - (8 / scale) * Math.cos(angle);
    const baseY = tY - (8 / scale) * Math.sin(angle);
    const w1X = baseX - (4 / scale) * Math.sin(angle);
    const w1Y = baseY + (4 / scale) * Math.cos(angle);
    const w2X = baseX + (4 / scale) * Math.sin(angle);
    const w2Y = baseY - (4 / scale) * Math.cos(angle);
    const arrowD = `M${tX},${tY}L${w1X},${w1Y}L${w2X},${w2Y}Z`;
    this.connectPreviewArrow.setAttribute('d', arrowD);
    this.connectPreviewSvg.style.display = 'block';
  }

  private finishConnectDrag(cancelled: boolean): void {
    const drag = this.connectDrag;
    if (!drag) return;
    drag.win.removeEventListener('pointermove', this.handleConnectPointerMove, true);
    drag.win.removeEventListener('pointerup', this.handleConnectPointerUp, true);
    drag.win.removeEventListener('pointercancel', this.handleConnectPointerCancel, true);
    drag.win.removeEventListener('keydown', this.handleConnectDragKey, true);
    if (drag.targetId) {
      this.nodeGroup(drag.targetId)?.classList.remove('mm-editor-connect-target');
    }
    this.container.classList.remove('mm-editor-connecting');
    this.connectPreviewSvg.style.display = 'none';
    const targetId = !cancelled && drag.active ? drag.targetId : null;
    const sourceId = drag.sourceId;
    this.connectDrag = null;
    if (targetId && this.isValidConnectTarget(sourceId, targetId)) {
      const created = this.createEdge(sourceId, targetId);
      if (created) {
        this.startEditingRelationLabel();
      }
    }
  }

  private isValidConnectTarget(sourceId: string, targetId: string): boolean {
    if (targetId === sourceId) return false;
    const sourceNode = this.doc.nodes.get(sourceId);
    const targetNode = this.doc.nodes.get(targetId);
    if (!sourceNode || !targetNode || sourceNode.opaque || targetNode.opaque) return false;
    const fromMarker = sourceNode.identity?.id ?? (sourceNode.id === this.doc.root ? 'root' : null);
    const toMarker = targetNode.identity?.id ?? (targetNode.id === this.doc.root ? 'root' : null);
    const duplicate = this.doc.graph?.edges.some((edge) => {
      const edgeFromNodeId =
        edge.from === 'root' ? this.doc.root : (this.doc.identities?.get(edge.from) ?? edge.from);
      const edgeToNodeId =
        edge.to === 'root' ? this.doc.root : (this.doc.identities?.get(edge.to) ?? edge.to);
      return (
        (edge.from === sourceId || edge.from === fromMarker || edgeFromNodeId === sourceId) &&
        (edge.to === targetId || edge.to === toMarker || edgeToNodeId === targetId)
      );
    });
    return !duplicate;
  }

  private positionRelationField(from: string, to: string): void {
    const relEl = this.view.element.querySelector(`[data-key="relation:${from}:${to}"]`);
    const relationLabel = relEl?.querySelector<SVGTextElement>(':scope > text');
    const box = this.layer.getBoundingClientRect();
    if (relationLabel) {
      const labelRect = relationLabel.getBoundingClientRect();
      if (labelRect.width > 0 && labelRect.height > 0) {
        this.relationField.style.left = `${labelRect.x - box.x + labelRect.width / 2}px`;
        this.relationField.style.top = `${labelRect.y - box.y + labelRect.height / 2}px`;
        return;
      }
    }
    const midpoint = this.view.element.querySelector(
      `[data-key="relation-midpoint:${from}:${to}"]`,
    );
    const midpointRect = midpoint
      ?.querySelector<SVGRectElement>(':scope > rect')
      ?.getBoundingClientRect();
    if (midpointRect && midpointRect.width > 0 && midpointRect.height > 0) {
      this.relationField.style.left = `${midpointRect.x - box.x + midpointRect.width / 2}px`;
      this.relationField.style.top = `${midpointRect.y - box.y + midpointRect.height / 2}px`;
      return;
    }
    const srcNodeId = from === 'root' ? this.doc.root : (this.doc.identities.get(from) ?? from);
    const tgtNodeId = to === 'root' ? this.doc.root : (this.doc.identities.get(to) ?? to);
    const sRect = this.view.screenRect(srcNodeId);
    const tRect = this.view.screenRect(tgtNodeId);
    if (sRect && tRect) {
      const midX = (sRect.x + sRect.width / 2 + tRect.x + tRect.width / 2) / 2;
      const midY = (sRect.y + sRect.height / 2 + tRect.y + tRect.height / 2) / 2;
      this.relationField.style.left = `${midX - box.x}px`;
      this.relationField.style.top = `${midY - box.y}px`;
      return;
    }
    this.relationField.style.left = '50%';
    this.relationField.style.top = '50%';
  }

  private handleRelationFieldKey = (event: KeyboardEvent): void => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      this.commitRelationLabel();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.relationField.style.display = 'none';
      this.container.focus({ preventScroll: true });
    }
  };

  private handleRelationFieldBlur = (): void => {
    if (this.relationField.style.display !== 'none') {
      this.commitRelationLabel();
    }
  };

  private commitRelationLabel(): void {
    if (!this.selectedRelationRef) {
      this.relationField.style.display = 'none';
      return;
    }
    const { from, to } = this.selectedRelationRef;
    const newText = this.relationField.value.trim();
    const edge = this.doc.graph?.edges.find((e) => e.from === from && e.to === to);
    const currentLabel = edge?.label ?? '';
    this.relationField.style.display = 'none';
    this.container.focus({ preventScroll: true });
    if (newText === currentLabel) return;
    const label = newText === '' ? null : newText;
    const before = this.historyEntry();
    const result = this.apply({ type: 'setEdgeLabel', from, to, label });
    if (result && this.doc.source !== before.source) {
      this.history.push(before);
    }
  }

  private paintEditing(): void {
    this.view.element.querySelectorAll('.mm-editor-editing').forEach((element) => {
      element.classList.remove('mm-editor-editing');
    });
    if (this.editing) this.nodeGroup(this.editing.previewId)?.classList.add('mm-editor-editing');
  }

  private nodeGroup(id: string): Element | null {
    return this.view.element.querySelector(`[data-key="node:${id}"]`);
  }

  private hitAt(event: { clientX: number; clientY: number }):
    | {
        kind: string;
        nodeId?: string;
        groupId?: string;
      }
    | undefined {
    const [x, y] = this.view.layoutPoint(event.clientX, event.clientY);
    return this.view.hitAt(x, y);
  }

  private committedChange(): EditorChange {
    return {
      source: this.doc.source,
      selection: this.selectionOffset,
      document: this.doc,
    };
  }

  private emitDraftChange(change: EditorChange): void {
    this.onDraftChange?.(change);
  }

  private emitChange(change?: EditorChange): void {
    this.onChange?.(change ?? this.committedChange());
  }
}
