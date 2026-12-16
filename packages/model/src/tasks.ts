import type { Document, EditNode } from './types';

export const TASK_MARKERS = ['○', '◔', '◑', '◐', '◕', '◓', '✅'] as const;

export type TaskMarker = (typeof TASK_MARKERS)[number];

export const TASK_WEIGHT_GAP = 1_000_000;

export interface TaskEntry {
  nodeId: string;
  marker: TaskMarker;
  title: string;
  completed: boolean;
  defaultWeight: number;
  weight: number | null;
  effectiveWeight: number;
}

export interface TaskPanelState {
  open: boolean;
  hideCompleted: boolean;
}

export function taskMarkerOf(text: string): TaskMarker | null {
  const trimmed = text.trimStart();
  for (const marker of TASK_MARKERS) {
    if (trimmed.startsWith(marker)) return marker;
  }
  return null;
}

export function taskTitleOf(text: string): string {
  const trimmed = text.trimStart();
  const marker = taskMarkerOf(trimmed);
  if (marker === null) return trimmed.trim();
  return trimmed.slice(marker.length).trim();
}

function labelOf(doc: Document, node: EditNode): string {
  const label = node.label;
  return label ? doc.source.slice(label.start, label.end) : '';
}

function taskMarkerOfNode(doc: Document, node: EditNode): TaskMarker | null {
  if (node.id === doc.root || node.list?.checked != null) return null;
  return taskMarkerOf(labelOf(doc, node));
}

export function isTaskNode(doc: Document, node: EditNode): boolean {
  return taskMarkerOfNode(doc, node) !== null;
}

export function taskEntries(doc: Document): TaskEntry[] {
  const entries: TaskEntry[] = [];
  let index = 0;
  doc.order.forEach((id) => {
    const node = doc.nodes.get(id);
    if (!node) return;
    const marker = taskMarkerOfNode(doc, node);
    if (marker === null) return;
    index += 1;
    const label = labelOf(doc, node);
    const defaultWeight = index * TASK_WEIGHT_GAP;
    const weight = node.identity?.weight ?? null;
    entries.push({
      nodeId: node.id,
      marker,
      title: taskTitleOf(label),
      completed: marker === '✅',
      defaultWeight,
      weight,
      effectiveWeight: weight ?? defaultWeight,
    });
  });
  return entries;
}

export function orderedTaskEntries(doc: Document): TaskEntry[] {
  return taskEntries(doc)
    .map((entry, index) => ({ entry, index }))
    .toSorted(
      (left, right) =>
        left.entry.effectiveWeight - right.entry.effectiveWeight || left.index - right.index,
    )
    .map((item) => item.entry);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readTaskPanelState(frontmatter: unknown): TaskPanelState {
  const empty: TaskPanelState = { open: false, hideCompleted: false };
  if (!isRecord(frontmatter)) return empty;
  const markmap = frontmatter['markmap'];
  if (!isRecord(markmap)) return empty;
  const tasks = markmap['tasks'];
  if (!isRecord(tasks)) return empty;
  return {
    open: tasks['open'] === true,
    hideCompleted: tasks['hideCompleted'] === true,
  };
}

export function taskPanelStateError(frontmatter: unknown): string | null {
  if (!isRecord(frontmatter)) return null;
  const markmap = frontmatter['markmap'];
  if (markmap === undefined || markmap === null) return null;
  if (!isRecord(markmap)) return 'markmap must be a mapping';
  const tasks = markmap['tasks'];
  if (tasks === undefined || tasks === null) return null;
  if (!isRecord(tasks)) return 'markmap.tasks must be a mapping';
  for (const key of ['open', 'hideCompleted'] as const) {
    const value = tasks[key];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') return `markmap.tasks.${key} must be a boolean`;
  }
  return null;
}
