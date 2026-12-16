import { describe, expect, it } from 'vitest';
import {
  buildDocument,
  isTaskNode,
  labelText,
  orderedTaskEntries,
  parseDocument,
  readTaskPanelState,
  taskEntries,
  taskPanelStateError,
  taskTitleOf,
  validateConventions,
  type Document,
  type EditNode,
} from '.';

function find(doc: Document, label: string): EditNode {
  for (const id of doc.order) {
    const node = doc.nodes.get(id);
    if (node && labelText(doc, node) === label) return node;
  }
  throw new Error(`No node labelled ${label}`);
}

function messages(doc: Document): string {
  return validateConventions(doc)
    .map((issue) => issue.message)
    .join(' ');
}

describe('task weights', () => {
  it('[TC-6-1-1] attaches a valid weight to a task identity marker', () => {
    const source = '# Root\n\n- ○ First <!-- ^a,250 -->\n- ◐ Second <!-- ^b,1000000 -->\n';
    const doc = parseDocument(source).document;
    expect(find(doc, '○ First').identity).toMatchObject({ id: 'a', weight: 250 });
    expect(find(doc, '◐ Second').identity).toMatchObject({ id: 'b', weight: 1_000_000 });
    expect(validateConventions(doc)).toEqual([]);
    expect(doc.source).toBe(source);
  });

  it('[TC-6-1-2] rejects invalid weights without changing bytes', () => {
    for (const payload of ['a,0', 'a,01', 'a,-1', 'a,abc', 'a,1.5', 'a,', 'a,9007199254740992']) {
      const source = `# Root\n\n- ○ Task <!-- ^${payload} -->\n`;
      const doc = parseDocument(source).document;
      expect(find(doc, '○ Task').identity).toBeNull();
      expect(messages(doc)).toMatch(/weight/i);
      expect(doc.source).toBe(source);
    }
  });

  it('[TC-6-1-3] accepts the largest safe integer weight', () => {
    const doc = buildDocument('# Root\n\n- ○ Task <!-- ^a,9007199254740991 -->\n');
    expect(find(doc, '○ Task').identity).toMatchObject({
      id: 'a',
      weight: 9_007_199_254_740_991,
    });
    expect(validateConventions(doc)).toEqual([]);
  });

  it('[TC-6-1-4] rejects a weighted marker on the source-heading root', () => {
    const doc = parseDocument('# Root <!-- ^a,10 -->\n').document;
    expect(doc.nodes.get(doc.root)?.identity).toEqual({ id: 'root', range: null, weight: null });
    expect(messages(doc)).toMatch(/root/i);
  });

  it('[TC-6-2-1] ignores a weight on a non-task node and reports an issue', () => {
    const source =
      '# Root\n\n- Note <!-- ^a,500 -->\n\n<!-- markmap: graph\nedges:\n  - from: a\n    to: root\n-->\n';
    const doc = parseDocument(source).document;
    const node = find(doc, 'Note');
    expect(node.identity?.id).toBe('a');
    expect(node.identity?.weight).toBeNull();
    expect(messages(doc)).toMatch(/task/i);
    expect(validateConventions(doc).map((issue) => issue.code)).toEqual(['E_IDENTITY']);
    expect(doc.source).toBe(source);
  });

  it('[TC-6-2-2] accepts an unweighted graph-referenced identity on a non-task node', () => {
    const source =
      '# Root\n\n- Note <!-- ^a -->\n\n<!-- markmap: graph\nedges:\n  - from: a\n    to: root\n-->\n';
    const doc = parseDocument(source).document;
    expect(find(doc, 'Note').identity).toMatchObject({ id: 'a', weight: null });
    expect(validateConventions(doc)).toEqual([]);
  });

  it('[TC-6-2-3] keeps a root marker issue and byte-identical source', () => {
    const source = '# Root <!-- ^a,20 -->\n\n- ○ Task\n';
    const doc = parseDocument(source).document;
    expect(validateConventions(doc).some((issue) => issue.code === 'E_IDENTITY')).toBe(true);
    expect(doc.source).toBe(source);
  });
});

describe('task entries', () => {
  it('[TC-6-3-1] detects every task marker and excludes the root, plain text and checkboxes', () => {
    const markers = ['○', '◔', '◑', '◐', '◕', '◓', '✅'];
    const lines = markers.map((marker, index) => `- ${marker} Task ${index + 1}`).join('\n');
    const doc = parseDocument(
      `# ○ Root\n\n${lines}\n- Plain\n- [ ] ○ Checkbox\n- [x] ✅ Done box\n`,
    ).document;
    const entries = taskEntries(doc);
    expect(entries.map((entry) => entry.marker)).toEqual(markers);
    expect(entries.every((entry) => entry.nodeId !== doc.root)).toBe(true);
    expect(entries.some((entry) => entry.title === 'Plain')).toBe(false);
    expect(entries.some((entry) => entry.title.includes('Checkbox'))).toBe(false);
    expect(entries.some((entry) => entry.title.includes('Done box'))).toBe(false);

    const noLabelDoc = buildDocument('# Root\n\n- ○ Unlabelled\n');
    const noLabelNode = find(noLabelDoc, '○ Unlabelled');
    noLabelNode.label = null;
    expect(isTaskNode(noLabelDoc, noLabelNode)).toBe(false);
    expect(taskEntries(noLabelDoc)).toEqual([]);
  });

  it('[TC-6-3-2] exposes marker, title, completed state and default weight', () => {
    expect(taskTitleOf('Plain text')).toBe('Plain text');
    expect(taskTitleOf('  ○ Task')).toBe('Task');
    const source = '# Root\n\n- ○ First\n- ✅ Done thing\n';
    const doc = buildDocument(source);
    const entries = taskEntries(doc);
    const missingOrder = buildDocument(source);
    expect(taskEntries({ ...missingOrder, order: [...missingOrder.order, 'missing'] })).toEqual(
      entries,
    );
    expect(entries).toEqual([
      {
        nodeId: expect.any(String),
        marker: '○',
        title: 'First',
        completed: false,
        defaultWeight: 1_000_000,
        weight: null,
        effectiveWeight: 1_000_000,
      },
      {
        nodeId: expect.any(String),
        marker: '✅',
        title: 'Done thing',
        completed: true,
        defaultWeight: 2_000_000,
        weight: null,
        effectiveWeight: 2_000_000,
      },
    ]);
  });

  it('[TC-6-3-3] counts only tasks in pre-order, including nested branches', () => {
    const doc = buildDocument(
      '# Root\n\n- Plain\n- ○ First\n  - Plain child\n  - ◔ Nested task\n- ◑ Last\n',
    );
    const entries = taskEntries(doc);
    expect(entries.map((entry) => entry.title)).toEqual(['First', 'Nested task', 'Last']);
    expect(entries.map((entry) => entry.defaultWeight)).toEqual([1_000_000, 2_000_000, 3_000_000]);
  });
});

describe('task order', () => {
  it('[TC-6-4-1] assigns deterministic default weights from tree order', () => {
    const doc = buildDocument('# Root\n\n- ○ A\n- ○ B\n- ○ C\n');
    expect(taskEntries(doc).map((entry) => entry.effectiveWeight)).toEqual([
      1_000_000, 2_000_000, 3_000_000,
    ]);
  });

  it('[TC-6-4-2] lets an explicit weight override the default order', () => {
    const doc = buildDocument('# Root\n\n- ○ A\n- ○ B <!-- ^b,500000 -->\n- ○ C\n');
    expect(orderedTaskEntries(doc).map((entry) => entry.title)).toEqual(['B', 'A', 'C']);
  });

  it('[TC-6-4-3] breaks equal effective weights by tree order', () => {
    const doc = buildDocument('# Root\n\n- ○ A <!-- ^a,3000000 -->\n- ○ B\n- ○ C\n');
    expect(orderedTaskEntries(doc).map((entry) => entry.title)).toEqual(['B', 'A', 'C']);
  });

  it('[TC-6-5-1] allows an unreferenced weighted task identity', () => {
    const doc = buildDocument('# Root\n\n- ○ A <!-- ^a,500000 -->\n');
    expect(validateConventions(doc)).toEqual([]);
  });

  it('[TC-6-5-2] still rejects an unreferenced unweighted identity', () => {
    const doc = buildDocument('# Root\n\n- ○ A <!-- ^a -->\n');
    expect(messages(doc)).toMatch(/not referenced/i);
  });
});

describe('task panel state', () => {
  it('[TC-6-11-5] reads panel booleans with closed and shown defaults', () => {
    expect(readTaskPanelState({})).toEqual({ open: false, hideCompleted: false });
    expect(readTaskPanelState({ markmap: { tasks: { open: true, hideCompleted: true } } })).toEqual(
      { open: true, hideCompleted: true },
    );
    expect(readTaskPanelState({ markmap: { tasks: { open: 'yes', hideCompleted: 1 } } })).toEqual({
      open: false,
      hideCompleted: false,
    });
    expect(readTaskPanelState({ markmap: { tasks: 'broken' } })).toEqual({
      open: false,
      hideCompleted: false,
    });
    expect(taskPanelStateError(null)).toBeNull();
    expect(taskPanelStateError({})).toBeNull();
    expect(taskPanelStateError({ markmap: null })).toBeNull();
    expect(taskPanelStateError({ markmap: {} })).toBeNull();
    expect(
      taskPanelStateError({ markmap: { tasks: { open: true, hideCompleted: false } } }),
    ).toBeNull();
    expect(taskPanelStateError({ markmap: { tasks: null } })).toBeNull();
    expect(taskPanelStateError({ markmap: 'broken' })).toBe('markmap must be a mapping');
    expect(taskPanelStateError({ markmap: { tasks: 'broken' } })).toBe(
      'markmap.tasks must be a mapping',
    );
    expect(taskPanelStateError({ markmap: { tasks: { open: 'yes' } } })).toBe(
      'markmap.tasks.open must be a boolean',
    );
    expect(taskPanelStateError({ markmap: { tasks: { hideCompleted: 1 } } })).toBe(
      'markmap.tasks.hideCompleted must be a boolean',
    );
  });
});
