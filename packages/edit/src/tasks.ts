import {
  isTaskNode,
  mintIdentity,
  orderedTaskEntries,
  parseDocument,
  readTaskPanelState,
  taskEntries,
  TASK_WEIGHT_GAP,
  type Document,
  type EditNode,
  type NodeIdentity,
  type RandomSource,
  type Range,
  type TaskEntry,
  type TaskPanelState,
} from '@markmap/model';
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument as parseYamlDocument,
  visit,
  type Pair,
  type Scalar,
  type YAMLMap,
} from 'yaml';
import type { Plan } from './commands';
import { EditError } from './errors';
import { lineEnding } from './format';
import type { Splice } from './splice';

const MAX_WEIGHT = Number.MAX_SAFE_INTEGER;
const TASK_KEYS = ['open', 'hideCompleted'] as const;
type TaskKey = (typeof TASK_KEYS)[number];

function noopVerify(): void {}

function yamlRange(node: unknown): [number, number] {
  if (!isScalar(node) && !isMap(node) && !isSeq(node)) {
    throw new EditError('E_INVALID_COMMAND', 'Cannot locate frontmatter node');
  }
  const range = node.range;
  if (!range) throw new EditError('E_INVALID_COMMAND', 'Cannot locate frontmatter node');
  return [range[0], range[1]];
}

function isNullScalar(node: unknown): boolean {
  return isScalar(node) && node.value === null;
}

function mapPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((item) => isScalar(item.key) && item.key.value === key);
}

function validateYaml(yaml: string): ReturnType<typeof parseYamlDocument> {
  const yamlDoc = parseYamlDocument(yaml);
  if (yamlDoc.errors.length > 0) {
    throw new EditError('E_INVALID_COMMAND', 'Frontmatter contains YAML errors');
  }
  let unsupported = false;
  visit(yamlDoc, {
    Node(_key, node) {
      if (isAlias(node) || node.anchor !== undefined || node.tag !== undefined) {
        unsupported = true;
        return visit.BREAK;
      }
    },
  });
  if (unsupported) {
    throw new EditError(
      'E_INVALID_COMMAND',
      'Cannot modify task panel through YAML aliases, anchors or tags',
    );
  }
  const root = yamlDoc.contents;
  if (root !== null && !isMap(root)) {
    throw new EditError('E_INVALID_COMMAND', 'Top-level frontmatter must be a mapping');
  }
  if (root === null) return yamlDoc;
  const markmap = root.get('markmap', true);
  if (markmap !== undefined && !isMap(markmap) && !isNullScalar(markmap)) {
    throw new EditError('E_INVALID_COMMAND', 'markmap is not a mapping');
  }
  if (isMap(markmap)) {
    const tasks = markmap.get('tasks', true);
    if (tasks !== undefined && !isMap(tasks) && !isNullScalar(tasks)) {
      throw new EditError('E_INVALID_COMMAND', 'markmap.tasks is not a mapping');
    }
    if (isMap(tasks)) {
      for (const key of TASK_KEYS) {
        const value = tasks.get(key, true);
        if (value === undefined || isNullScalar(value)) continue;
        if (!isScalar(value)) {
          throw new EditError('E_INVALID_COMMAND', `markmap.tasks.${key} is not a scalar`);
        }
        if (value.type === 'BLOCK_LITERAL' || value.type === 'BLOCK_FOLDED') {
          throw new EditError('E_INVALID_COMMAND', `Cannot modify markmap.tasks.${key}`);
        }
      }
    }
  }
  return yamlDoc;
}

function lineStartAt(text: string, offset: number): number {
  const index = text.lastIndexOf('\n', offset - 1);
  return index === -1 ? 0 : index + 1;
}

function lineEndAt(text: string, offset: number): number {
  const index = text.indexOf('\n', offset);
  return index === -1 ? text.length : index;
}

function lineContentEnd(text: string, offset: number): number {
  let end = lineEndAt(text, offset);
  if (end > 0 && text[end - 1] === '\r') end -= 1;
  return end;
}

function lineEndIncludingNewline(text: string, offset: number): number {
  const end = lineEndAt(text, offset);
  return end < text.length ? end + 1 : end;
}

function keyIndent(text: string, key: Scalar): string {
  const start = yamlRange(key)[0];
  return text.slice(lineStartAt(text, start), start);
}

function childIndentFromMap(text: string, map: YAMLMap): string {
  const first = map.items[0];
  if (first && isScalar(first.key)) return keyIndent(text, first.key);
  return '  ';
}

function appendLines(
  text: string,
  position: number,
  lines: string[],
  indent: string,
  newline: string,
): string {
  const body = lines.map((line) => `${indent}${line}`).join(newline);
  return `${text.slice(0, position)}${newline}${body}${text.slice(position)}`;
}

function appendBlockMapLines(
  text: string,
  map: YAMLMap,
  lines: string[],
  newline: string,
  indent: string,
): string {
  let lastEnd = 0;
  for (const item of map.items) {
    lastEnd = Math.max(lastEnd, yamlRange(item.key)[1], yamlRange(item.value)[1]);
  }
  const position = lineContentEnd(text, lastEnd);
  return appendLines(text, position, lines, indent, newline);
}

function insertAfterContainerKey(
  text: string,
  key: Scalar,
  lines: string[],
  newline: string,
): string {
  const position = lineContentEnd(text, yamlRange(key)[1]);
  return appendLines(text, position, lines, `${keyIndent(text, key)}  `, newline);
}

function flowInsert(text: string, map: YAMLMap, key: string, valueText: string): string {
  const range = yamlRange(map);
  if (map.items.length === 0) {
    const close = text.indexOf('}', range[0]);
    return `${text.slice(0, range[0] + 1)} ${key}: ${valueText} ${text.slice(close)}`;
  }
  let lastEnd = range[0];
  for (const item of map.items) {
    lastEnd = Math.max(lastEnd, yamlRange(item.key)[1], yamlRange(item.value)[1]);
  }
  return `${text.slice(0, lastEnd)}, ${key}: ${valueText}${text.slice(lastEnd)}`;
}

function blockRemovePair(text: string, pair: Pair): string {
  const keyRange = yamlRange(scalarKey(pair));
  const start = lineStartAt(text, keyRange[0]);
  let removeStart = start;
  let end = yamlRange(pair.value)[1];
  if (!(end > 0 && text[end - 1] === '\n')) end = lineEndIncludingNewline(text, end);
  if (end >= text.length) {
    end = text.length;
    if (start >= 2 && text[start - 2] === '\r' && text[start - 1] === '\n') removeStart = start - 2;
    else if (start > 0 && text[start - 1] === '\n') removeStart = start - 1;
  }
  return `${text.slice(0, removeStart)}${text.slice(end)}`;
}

function flowRemovePair(text: string, map: YAMLMap, pair: Pair): string {
  const index = map.items.indexOf(pair);
  const keyRange = yamlRange(scalarKey(pair));
  const valueEnd = yamlRange(pair.value)[1];
  const previous = map.items[index - 1];
  if (previous) {
    return `${text.slice(0, yamlRange(previous.value)[1])}${text.slice(valueEnd)}`;
  }
  const next = map.items[index + 1];
  if (next) {
    return `${text.slice(0, keyRange[0])}${text.slice(yamlRange(next.key)[0])}`;
  }
  return `${text.slice(0, keyRange[0])}${text.slice(valueEnd)}`;
}

function removePairFromMap(text: string, parent: YAMLMap, pair: Pair): string {
  if (parent.flow) return flowRemovePair(text, parent, pair);
  return blockRemovePair(text, pair);
}

function taskKeyLines(target: TaskPanelState): string[] {
  const lines: string[] = [];
  for (const key of TASK_KEYS) {
    if (target[key]) lines.push(`${key}: true`);
  }
  return lines;
}

function flowTasksValue(target: TaskPanelState): string {
  const parts = TASK_KEYS.flatMap((key) => (target[key] ? [`${key}: true`] : []));
  return `{ ${parts.join(', ')} }`;
}

function scalarKey(pair: Pair): Scalar {
  if (!isScalar(pair.key)) throw new EditError('E_INVALID_COMMAND', 'Invalid frontmatter key');
  return pair.key;
}

function removeTaskKey(text: string, key: TaskKey): string {
  const { contents } = validateYaml(text);
  if (!isMap(contents)) return text;
  const markmap = contents.get('markmap', true);
  if (!isMap(markmap)) return text;
  const tasks = markmap.get('tasks', true);
  if (!isMap(tasks)) return text;
  const pair = mapPair(tasks, key);
  if (!pair) return text;
  return removePairFromMap(text, tasks, pair);
}

function isEmptyContainer(value: unknown): boolean {
  return isNullScalar(value) || (isMap(value) && value.items.length === 0);
}

function pruneEmptyContainers(text: string): string {
  let current = text;
  for (;;) {
    const { contents } = validateYaml(current);
    if (!isMap(contents)) return current;
    const markmapPair = mapPair(contents, 'markmap');
    if (!markmapPair) return current;
    const markmap = markmapPair.value;
    if (!isMap(markmap)) {
      if (isNullScalar(markmap)) {
        current = removePairFromMap(current, contents, markmapPair);
        continue;
      }
      return current;
    }
    const tasksPair = mapPair(markmap, 'tasks');
    if (tasksPair && isEmptyContainer(tasksPair.value)) {
      current = removePairFromMap(current, markmap, tasksPair);
      continue;
    }
    if (isEmptyContainer(markmap)) {
      current = removePairFromMap(current, contents, markmapPair);
      continue;
    }
    return current;
  }
}

function setTaskKey(text: string, key: TaskKey, newline: string): string {
  const { contents: root } = validateYaml(text);
  const lines = ['markmap:', '  tasks:', `    ${key}: true`];
  if (root === null) {
    if (text.trim() === '') return lines.join(newline);
    return `${text}${newline}${lines.join(newline)}`;
  }
  if (!isMap(root)) throw new EditError('E_INVALID_COMMAND', 'Frontmatter must be a mapping');
  const markmapPair = mapPair(root, 'markmap');
  if (!markmapPair) {
    if (root.flow) {
      const tasks = flowTasksValue({
        open: key === 'open',
        hideCompleted: key === 'hideCompleted',
      });
      return flowInsert(text, root, 'markmap', `{ tasks: ${tasks} }`);
    }
    return `${text}${newline}${lines.join(newline)}`;
  }
  const markmap = markmapPair.value;
  if (isNullScalar(markmap)) {
    return insertAfterContainerKey(
      text,
      scalarKey(markmapPair),
      [`tasks:`, `  ${key}: true`],
      newline,
    );
  }
  if (!isMap(markmap)) throw new EditError('E_INVALID_COMMAND', 'markmap is not a mapping');
  const tasksPair = mapPair(markmap, 'tasks');
  if (!tasksPair) {
    if (markmap.flow) {
      return flowInsert(
        text,
        markmap,
        'tasks',
        flowTasksValue({ open: key === 'open', hideCompleted: key === 'hideCompleted' }),
      );
    }
    return appendBlockMapLines(
      text,
      markmap,
      ['tasks:', `  ${key}: true`],
      newline,
      childIndentFromMap(text, markmap),
    );
  }
  const tasks = tasksPair.value;
  if (isNullScalar(tasks)) {
    return insertAfterContainerKey(text, scalarKey(tasksPair), [`${key}: true`], newline);
  }
  if (!isMap(tasks)) throw new EditError('E_INVALID_COMMAND', 'markmap.tasks is not a mapping');
  const existing = mapPair(tasks, key);
  if (existing) {
    const valueNode = existing.value;
    if (!isScalar(valueNode)) {
      throw new EditError('E_INVALID_COMMAND', `markmap.tasks.${key} is not a scalar`);
    }
    const range = yamlRange(valueNode);
    return `${text.slice(0, range[0])}true${text.slice(range[1])}`;
  }
  if (tasks.flow) return flowInsert(text, tasks, key, 'true');
  return appendBlockMapLines(
    text,
    tasks,
    [`${key}: true`],
    newline,
    childIndentFromMap(text, tasks),
  );
}

interface FrontmatterParts {
  prefix: string;
  yaml: string;
  suffix: string;
}

function splitFrontmatter(raw: string): FrontmatterParts {
  const match = /^(---[ \t]*\r?\n)([\s\S]*?)((?:\r?\n)?---[ \t]*)$/u.exec(raw);
  if (!match) throw new EditError('E_INVALID_COMMAND', 'Frontmatter delimiters are invalid');
  return { prefix: String(match[1]), yaml: String(match[2]), suffix: String(match[3]) };
}

function buildTaskPanelSource(doc: Document, target: TaskPanelState): string {
  const source = doc.source;
  const bomLen = source.startsWith('\uFEFF') ? 1 : 0;
  const newline = lineEnding(source);
  if (doc.frontmatterRange === null) {
    if (!target.open && !target.hideCompleted) return source;
    const lines = ['markmap:', '  tasks:', ...taskKeyLines(target).map((line) => `    ${line}`)];
    const block = `---${newline}${lines.join(newline)}${newline}---${newline}`;
    const rest = source.slice(bomLen);
    if (rest.length === 0 || rest.startsWith('\n') || rest.startsWith('\r\n')) {
      return `${source.slice(0, bomLen)}${block}${rest}`;
    }
    return `${source.slice(0, bomLen)}${block}${newline}${rest}`;
  }

  const start = doc.frontmatterRange.start;
  const end = doc.frontmatterRange.end;
  const parts = splitFrontmatter(source.slice(start, end));
  const originalState = readTaskPanelState(parseYamlDocument(parts.yaml).toJSON());
  if (originalState.open === target.open && originalState.hideCompleted === target.hideCompleted) {
    return source;
  }
  let yaml = parts.yaml;
  for (const key of TASK_KEYS) {
    if (target[key]) {
      const current = readTaskPanelState(parseYamlDocument(yaml).toJSON());
      if (!current[key]) yaml = setTaskKey(yaml, key, newline);
    } else {
      yaml = removeTaskKey(yaml, key);
    }
  }
  yaml = pruneEmptyContainers(yaml);
  if (yaml.trim() === '') {
    let removeEnd = end;
    if (source.startsWith('\r\n', removeEnd)) removeEnd += 2;
    else if (source[removeEnd] === '\n') removeEnd += 1;
    if (source.startsWith('\r\n', removeEnd)) removeEnd += 2;
    else if (source[removeEnd] === '\n') removeEnd += 1;
    return `${source.slice(0, start)}${source.slice(removeEnd)}`;
  }
  const suffixStartsNewline = parts.suffix.startsWith('\n') || parts.suffix.startsWith('\r');
  const newRaw =
    yaml !== '' && !suffixStartsNewline
      ? `${parts.prefix}${yaml}${newline}${parts.suffix}`
      : `${parts.prefix}${yaml}${parts.suffix}`;
  validateYaml(yaml);
  return `${source.slice(0, start)}${newRaw}${source.slice(end)}`;
}

function singleSplice(source: string, next: string): Splice[] {
  if (source === next) return [];
  let prefix = 0;
  const limit = Math.min(source.length, next.length);
  while (prefix < limit && source[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < source.length - prefix &&
    suffix < next.length - prefix &&
    source[source.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return [
    {
      from: prefix,
      to: source.length - suffix,
      insert: next.slice(prefix, next.length - suffix),
    },
  ];
}

export function planSetTaskPanel(
  doc: Document,
  state: TaskPanelState,
  nodeId?: string | null,
): Plan {
  const node = nodeId ? doc.nodes.get(nodeId) : undefined;
  const offset = node?.label?.start ?? doc.rootPolicy.bodyStart;
  const selection: Plan['selection'] = { kind: 'source', offset };
  if (doc.frontmatterRange !== null) {
    const raw = doc.source.slice(doc.frontmatterRange.start, doc.frontmatterRange.end);
    validateYaml(splitFrontmatter(raw).yaml);
  }
  const next = buildTaskPanelSource(doc, state);
  const edits = singleSplice(doc.source, next);
  const verify = (candidate: Document): void => {
    const parsed = parseDocument(candidate.source);
    const nextState = readTaskPanelState(parsed.frontmatter);
    if (nextState.open !== state.open || nextState.hideCompleted !== state.hideCompleted) {
      throw new EditError('E_INVALID_COMMAND', 'Task panel state did not resolve');
    }
  };
  if (edits.length === 0) {
    return { edits, selection, verify: noopVerify };
  }
  verify(parseDocument(next).document);
  return { edits, selection, verify: (candidate) => verify(candidate) };
}

function referencedIdentitySet(doc: Document): Set<string> {
  const referenced = new Set<string>();
  for (const edge of doc.graph.edges) {
    referenced.add(edge.from);
    referenced.add(edge.to);
  }
  for (const group of doc.graph.groups) {
    for (const root of group.roots) referenced.add(root);
  }
  return referenced;
}

function sortedTaskIds(doc: Document, weights: Map<string, number>): string[] {
  return taskEntries(doc)
    .map((entry, index) => ({
      id: entry.nodeId,
      weight: Number(weights.get(entry.nodeId)),
      index,
    }))
    .toSorted((left, right) => left.weight - right.weight || left.index - right.index)
    .map((item) => item.id);
}

function taskLineMarkerRange(source: string, node: EditNode): Range | null {
  const anchor = node.label?.start ?? 0;
  const start = lineStartAt(source, anchor);
  const end = lineContentEnd(source, anchor);
  const line = source.slice(start, end);
  const match = /(<!--[ \t]*\^[\s\S]*?-->)[ \t]*$/u.exec(line);
  if (!match) return null;
  const marker = match[0].trimEnd();
  return { start: start + match.index, end: start + match.index + marker.length };
}

function markerRemoval(source: string, range: Range): Splice {
  let from = range.start;
  while (from > 0) {
    const char = source[from - 1];
    if (char !== ' ' && char !== '\t') break;
    from -= 1;
  }
  return { from, to: range.end, insert: '' };
}

function planMarkerEdit(
  doc: Document,
  node: EditNode,
  desiredWeight: number | null,
  referenced: boolean,
  random: RandomSource,
  taken: Set<string>,
): Splice | null {
  const identity: NodeIdentity | null = node.identity;
  if (desiredWeight !== null) {
    if (identity?.range) {
      return {
        from: identity.range.start,
        to: identity.range.end,
        insert: `<!-- ^${identity.id},${desiredWeight} -->`,
      };
    }
    const minted = mintIdentity(taken, random);
    if (minted === null) throw new EditError('E_SHAPE', 'No node identity characters remain');
    taken.add(minted);
    const marker = `<!-- ^${minted},${desiredWeight} -->`;
    const existing = taskLineMarkerRange(doc.source, node);
    if (existing) return { from: existing.start, to: existing.end, insert: marker };
    const position = lineContentEnd(doc.source, node.label?.start ?? 0);
    return { from: position, to: position, insert: ` ${marker}` };
  }
  if (!identity?.range) return null;
  if (referenced) {
    return {
      from: identity.range.start,
      to: identity.range.end,
      insert: `<!-- ^${identity.id} -->`,
    };
  }
  return markerRemoval(doc.source, identity.range);
}

function assignEven(low: number, high: number, count: number): number[] {
  if (low < 1 || high > MAX_WEIGHT || high < low || high - low + 1 < count) {
    throw new EditError('E_SHAPE', 'Cannot rebalance task weights between anchors');
  }
  const total = high - low + 1;
  const result: number[] = [];
  for (let index = 1; index <= count; index += 1) {
    result.push(low + Math.floor((index * total) / (count + 1)));
  }
  return result;
}

function rebalanceAssignments(targetEntries: TaskEntry[], movedId: string): Map<string, number> {
  const anchors: { index: number; weight: number }[] = [];
  targetEntries.forEach((entry, index) => {
    if (entry.weight === null && entry.nodeId !== movedId) {
      anchors.push({ index, weight: entry.defaultWeight });
    }
  });
  const assignments = new Map<string, number>();
  const segments: { start: number; end: number; low: number; high: number }[] = [];
  if (anchors.length === 0) {
    segments.push({ start: 0, end: targetEntries.length, low: 1, high: 0 });
  } else {
    const first = anchors[0];
    if (first && first.index > 0) {
      segments.push({ start: 0, end: first.index, low: 1, high: first.weight - 1 });
    }
    for (let index = 0; index < anchors.length - 1; index += 1) {
      const current = anchors[index];
      const next = anchors[index + 1];
      if (current && next && next.index > current.index + 1) {
        segments.push({
          start: current.index + 1,
          end: next.index,
          low: current.weight + 1,
          high: next.weight - 1,
        });
      }
    }
    const last = anchors[anchors.length - 1];
    if (last && last.index < targetEntries.length - 1) {
      const count = targetEntries.length - 1 - last.index;
      const low = last.weight + 1;
      const maxSpan = low + count * TASK_WEIGHT_GAP;
      segments.push({
        start: last.index + 1,
        end: targetEntries.length,
        low,
        high: Math.min(MAX_WEIGHT, maxSpan),
      });
    }
  }
  for (const segment of segments) {
    const entries = targetEntries.slice(segment.start, segment.end);
    const high =
      entries.length > 0 && segment.high <= 0
        ? Math.min(MAX_WEIGHT, (entries.length + 1) * TASK_WEIGHT_GAP)
        : segment.high;
    const weights = assignEven(segment.low, high, entries.length);
    entries.forEach((entry, index) => {
      assignments.set(entry.nodeId, Number(weights[index]));
    });
  }
  return assignments;
}

export function planMoveTask(
  doc: Document,
  nodeId: string,
  index: number,
  random?: RandomSource,
): Plan {
  const node = doc.nodes.get(nodeId);
  if (!node) throw new EditError('E_NODE', `No node with id ${nodeId}`, nodeId);
  const allEntries = taskEntries(doc);
  const moved = allEntries.find((entry) => entry.nodeId === nodeId);
  if (!moved || !isTaskNode(doc, node)) {
    throw new EditError('E_INVALID_COMMAND', 'The node is not a task', nodeId);
  }
  const ordered = orderedTaskEntries(doc);
  if (!Number.isInteger(index) || index < 0 || index >= ordered.length) {
    throw new EditError('E_INVALID_COMMAND', 'Task index is out of range', nodeId);
  }
  const selection: Plan['selection'] = {
    kind: 'source',
    offset: node.label?.start ?? node.block?.start ?? 0,
  };
  const currentIndex = ordered.findIndex((entry) => entry.nodeId === nodeId);
  if (currentIndex === index) {
    return { edits: [], selection, verify: noopVerify };
  }
  const remaining = ordered.filter((entry) => entry.nodeId !== nodeId);
  const targetEntries = [...remaining.slice(0, index), moved, ...remaining.slice(index)];
  const targetIds = targetEntries.map((entry) => entry.nodeId);

  const defaultWeights = new Map<string, number>();
  for (const entry of allEntries) {
    defaultWeights.set(
      entry.nodeId,
      entry.nodeId === nodeId ? entry.defaultWeight : entry.effectiveWeight,
    );
  }
  const sortedDefault = sortedTaskIds(doc, defaultWeights);
  const assignments = new Map<string, number | null>();

  if (sortedDefault.join('\u0000') === targetIds.join('\u0000')) {
    assignments.set(nodeId, null);
  } else {
    const previous = index > 0 ? remaining[index - 1] : undefined;
    const next = index < remaining.length ? remaining[index] : undefined;
    let candidate: number | null = null;
    if (!previous && next) {
      const firstWeight = next.effectiveWeight;
      const top = Math.max(1, Math.floor(firstWeight / 2));
      if (top >= 1 && top < firstWeight) candidate = top;
    } else if (previous && !next) {
      const bottom = previous.effectiveWeight + TASK_WEIGHT_GAP;
      if (Number.isSafeInteger(bottom) && bottom <= MAX_WEIGHT) candidate = bottom;
    } else if (previous && next) {
      if (next.effectiveWeight - previous.effectiveWeight >= 2) {
        const middle =
          previous.effectiveWeight +
          Math.floor((next.effectiveWeight - previous.effectiveWeight) / 2);
        if (middle > previous.effectiveWeight && middle < next.effectiveWeight) {
          candidate = middle;
        }
      }
    }

    if (candidate === null) {
      const rebalanced = rebalanceAssignments(targetEntries, nodeId);
      for (const [id, weight] of rebalanced) assignments.set(id, weight);
    } else {
      assignments.set(nodeId, candidate);
    }
  }

  const proposedWeights = new Map<string, number>();
  for (const entry of allEntries) {
    const assigned = assignments.get(entry.nodeId);
    proposedWeights.set(
      entry.nodeId,
      assigned === undefined
        ? entry.effectiveWeight
        : assigned === null
          ? entry.defaultWeight
          : assigned,
    );
  }
  if (sortedTaskIds(doc, proposedWeights).join('\u0000') !== targetIds.join('\u0000')) {
    throw new EditError('E_SHAPE', 'The task move did not produce the target order');
  }

  const referenced = referencedIdentitySet(doc);
  const taken = new Set(doc.identities.keys());
  const randomSource = random ?? Math.random;
  const edits: Splice[] = [];
  for (const [id, weight] of assignments) {
    const taskNode = doc.nodes.get(id);
    if (!taskNode) continue;
    const edit = planMarkerEdit(
      doc,
      taskNode,
      weight,
      referenced.has(taskNode.identity?.id ?? ''),
      randomSource,
      taken,
    );
    if (edit) edits.push(edit);
  }
  return {
    edits,
    selection,
    verify(next) {
      const actual = orderedTaskEntries(next).map((entry) => entry.nodeId);
      if (actual.join('\u0000') !== targetIds.join('\u0000')) {
        throw new EditError('E_SHAPE', 'The task order did not survive parsing');
      }
    },
  };
}
