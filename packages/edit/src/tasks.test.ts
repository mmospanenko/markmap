import {
  buildDocument,
  labelText,
  orderedTaskEntries,
  parseDocument,
  taskEntries,
  validateConventions,
  type Document,
  type EditNode,
} from '@markmap/model';
import { describe, expect, it } from 'vitest';
import { applyCommand, copyBlock, EditError, planCommand } from '.';

function find(doc: Document, label: string): EditNode {
  for (const id of doc.order) {
    const node = doc.nodes.get(id);
    if (node && labelText(doc, node) === label) return node;
  }
  throw new Error(`No node labelled ${label}`);
}

function editError(fn: () => unknown): EditError {
  try {
    fn();
  } catch (error) {
    if (error instanceof EditError) return error;
    throw error;
  }
  throw new Error('Expected an EditError');
}

function titles(source: string): string[] {
  return orderedTaskEntries(parseDocument(source).document).map((entry) => entry.title);
}

function moveTask(source: string, label: string, index: number, random: () => number = () => 0) {
  const doc = buildDocument(source);
  return applyCommand(doc, {
    type: 'moveTask',
    node: find(doc, label).id,
    index,
    random,
  });
}

const TASKS = '# Root\n\n- ○ A\n- ○ B\n- ○ C\n';

const ALL_IDENTITIES = (() => {
  const alphabet = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'];
  const ids: string[] = [];
  for (const first of alphabet) {
    ids.push(first, ...alphabet.map((second) => `${first}${second}`));
    for (const second of alphabet) {
      for (const third of alphabet) ids.push(`${first}${second}${third}`);
    }
  }
  return ids;
})();

describe('moveTask', () => {
  it('[TC-6-6-1] moves a task to the top changing only the moved task', () => {
    const result = moveTask(TASKS, '○ B', 0);
    expect(result.document.source).toBe('# Root\n\n- ○ A\n- ○ B <!-- ^0,500000 -->\n- ○ C\n');
    expect(result.edits).toHaveLength(1);
    expect(titles(result.document.source)).toEqual(['B', 'A', 'C']);
    expect(validateConventions(result.document)).toEqual([]);

    const tiedDoc = buildDocument('# Root\n\n- ○ A <!-- ^a,2000000 -->\n- ○ B\n- ○ C\n');
    const tied = applyCommand(tiedDoc, {
      type: 'moveTask',
      node: find(tiedDoc, '○ C').id,
      index: 0,
    });
    expect(tied.document.source).toMatch(/<!-- \^[A-Za-z0-9]{1,3},1000000 -->/);
    expect(titles(tied.document.source)).toEqual(['C', 'A', 'B']);
  });

  it('[TC-6-6-2] mints a fresh identity marker skipping taken ids', () => {
    const source = '# Root\n\n- ○ A\n- ○ B <!-- ^0,2000000 -->\n- ○ C\n';
    const result = moveTask(source, '○ C', 0);
    expect(result.document.source).toBe(
      '# Root\n\n- ○ A\n- ○ B <!-- ^0,2000000 -->\n- ○ C <!-- ^1,500000 -->\n',
    );
    expect(titles(result.document.source)).toEqual(['C', 'A', 'B']);

    const invalid = buildDocument('# Root\n\n- ○ A\n- ○ B <!-- ^bad,0 -->\n- ○ C\n');
    const fixed = applyCommand(invalid, {
      type: 'moveTask',
      node: find(invalid, '○ B').id,
      index: 0,
      random: () => 0,
    });
    expect(fixed.document.source).toBe('# Root\n\n- ○ A\n- ○ B <!-- ^0,500000 -->\n- ○ C\n');

    const exhausted = buildDocument(TASKS);
    for (const id of ALL_IDENTITIES) exhausted.identities.set(id, 'x');
    expect(
      editError(() =>
        applyCommand(exhausted, {
          type: 'moveTask',
          node: find(exhausted, '○ B').id,
          index: 0,
          random: () => 0,
        }),
      ).code,
    ).toBe('E_SHAPE');
  });

  it('[TC-6-6-3] uses half of the first weight clamped to at least 1 at the top', () => {
    const five = moveTask('# Root\n\n- ○ A <!-- ^a,5 -->\n- ○ B\n- ○ C\n', '○ B', 0);
    expect(five.document.source).toBe(
      '# Root\n\n- ○ A <!-- ^a,5 -->\n- ○ B <!-- ^0,2 -->\n- ○ C\n',
    );
    const two = moveTask('# Root\n\n- ○ A <!-- ^a,2 -->\n- ○ B\n- ○ C\n', '○ B', 0);
    expect(two.document.source).toBe('# Root\n\n- ○ A <!-- ^a,2 -->\n- ○ B <!-- ^0,1 -->\n- ○ C\n');
  });

  it('[TC-6-6-4] uses the integer midpoint between neighbors', () => {
    const source = '# Root\n\n- ○ A <!-- ^a,100000 -->\n- ○ B\n- ○ C <!-- ^c,300000 -->\n';
    const result = moveTask(source, '○ B', 1);
    expect(result.document.source).toBe(
      '# Root\n\n- ○ A <!-- ^a,100000 -->\n- ○ B <!-- ^0,200000 -->\n- ○ C <!-- ^c,300000 -->\n',
    );
    expect(titles(result.document.source)).toEqual(['A', 'B', 'C']);
  });

  it('[TC-6-6-5] uses one full step after the last task at the bottom', () => {
    const result = moveTask(TASKS, '○ A', 2);
    expect(result.document.source).toBe('# Root\n\n- ○ A <!-- ^0,4000000 -->\n- ○ B\n- ○ C\n');
    expect(titles(result.document.source)).toEqual(['B', 'C', 'A']);
  });

  it('[TC-6-7-1] removes an unreferenced weight and marker at the default position', () => {
    const source = '# Root\n\n- ○ A\n- ○ B <!-- ^b,500000 -->\n- ○ C\n';
    const result = moveTask(source, '○ B', 1);
    expect(result.document.source).toBe(TASKS);
    expect(titles(result.document.source)).toEqual(['A', 'B', 'C']);
    expect(validateConventions(result.document)).toEqual([]);
  });

  it('[TC-6-7-2] keeps a referenced identity without its weight at the default position', () => {
    const source =
      '# Root\n\n- ○ A\n- ○ B <!-- ^b,500000 -->\n- ○ C\n\n<!-- markmap: graph\nedges:\n  - from: b\n    to: root\n-->\n';
    const expected =
      '# Root\n\n- ○ A\n- ○ B <!-- ^b -->\n- ○ C\n\n<!-- markmap: graph\nedges:\n  - from: b\n    to: root\n-->\n';
    const result = moveTask(source, '○ B', 1);
    expect(result.document.source).toBe(expected);
    expect(validateConventions(result.document)).toEqual([]);

    const grouped =
      '# Root\n\n- ○ A\n- ○ B <!-- ^b,500000 -->\n- ○ C\n\n<!-- markmap: graph\ngroups:\n  - roots: [b]\n    label: G\n-->\n';
    const kept = moveTask(grouped, '○ B', 1);
    expect(kept.document.source).toContain('- ○ B <!-- ^b -->');
    expect(kept.document.graph.groups).toHaveLength(1);
  });

  it('[TC-6-7-3] preserves other explicit weights when removing the moved weight', () => {
    const source = '# Root\n\n- ○ A <!-- ^a,500000 -->\n- ○ B <!-- ^b,4000000 -->\n- ○ C\n';
    const fixed = moveTask(source, '○ B', 1);
    expect(fixed.document.source).toBe('# Root\n\n- ○ A <!-- ^a,500000 -->\n- ○ B\n- ○ C\n');
    expect(titles(fixed.document.source)).toEqual(['A', 'B', 'C']);
  });

  it('[TC-6-7-4] restores bytes when a task is dropped back on its default position', () => {
    const moved = moveTask(TASKS, '○ C', 0);
    expect(titles(moved.document.source)).toEqual(['C', 'A', 'B']);
    const returned = applyCommand(moved.document, {
      type: 'moveTask',
      node: find(moved.document, '○ C').id,
      index: 2,
      random: () => 0,
    });
    expect(returned.document.source).toBe(TASKS);
    expect(validateConventions(returned.document)).toEqual([]);
  });

  it('[TC-6-8-1] rebalances explicit weights between default anchors when the gap is exhausted', () => {
    const source = '# Root\n\n- ○ A\n- ○ B\n- ○ C\n- ○ X <!-- ^x,1000001 -->\n';
    const result = moveTask(source, '○ C', 1);
    expect(titles(result.document.source)).toEqual(['A', 'C', 'X', 'B']);
    const entries = taskEntries(result.document);
    const byTitle = new Map(entries.map((entry) => [entry.title, entry]));
    expect(byTitle.get('A')?.weight).toBeNull();
    expect(byTitle.get('B')?.weight).toBeNull();
    const cWeight = byTitle.get('C')?.weight;
    const xWeight = byTitle.get('X')?.weight;
    expect(cWeight).not.toBeNull();
    expect(xWeight).not.toBeNull();
    if (cWeight === null || cWeight === undefined || xWeight === null || xWeight === undefined) {
      throw new Error('Missing rebalanced weights');
    }
    expect(cWeight).toBeGreaterThan(1_000_000);
    expect(cWeight).toBeLessThan(xWeight);
    expect(xWeight).toBeLessThan(2_000_000);
    expect(byTitle.get('X')?.effectiveWeight).toBe(xWeight);
    expect(find(result.document, '○ X').identity?.id).toBe('x');
    expect(result.document.source).toContain('- ○ A\n- ○ B');
    expect(result.edits).toHaveLength(2);
    expect(validateConventions(result.document)).toEqual([]);

    const adjacentAnchorsSource = '# Root\n\n- ○ A\n- ○ B\n- ○ C <!-- ^c,2000001 -->\n- ○ D\n';
    const adjacent = moveTask(adjacentAnchorsSource, '○ D', 2);
    expect(titles(adjacent.document.source)).toEqual(['A', 'B', 'D', 'C']);
    const adjacentEntries = new Map(
      taskEntries(adjacent.document).map((entry) => [entry.title, entry]),
    );
    expect(adjacentEntries.get('A')?.weight).toBeNull();
    expect(adjacentEntries.get('B')?.weight).toBeNull();
    expect(adjacentEntries.get('C')?.weight).toBeGreaterThan(2_000_000);
    expect(adjacentEntries.get('D')?.weight).toBeGreaterThan(2_000_000);
  });

  it('[TC-6-8-2] rebalances with a moved default task when the top weight is 1', () => {
    const source = '# Root\n\n- ○ A <!-- ^a,1 -->\n- ○ B\n- ○ C\n';
    const result = moveTask(source, '○ C', 0);
    expect(titles(result.document.source)).toEqual(['C', 'A', 'B']);
    const entries = taskEntries(result.document);
    const byTitle = new Map(entries.map((entry) => [entry.title, entry]));
    const cWeight = byTitle.get('C')?.weight;
    const aWeight = byTitle.get('A')?.weight;
    expect(byTitle.get('B')?.weight).toBeNull();
    expect(cWeight).not.toBeNull();
    expect(aWeight).not.toBeNull();
    if (cWeight === null || cWeight === undefined || aWeight === null || aWeight === undefined) {
      throw new Error('Missing rebalanced weights');
    }
    expect(cWeight).toBeGreaterThanOrEqual(1);
    expect(cWeight).toBeLessThan(aWeight);
    expect(aWeight).toBeLessThan(2_000_000);
    expect(find(result.document, '○ A').identity?.id).toBe('a');
    expect(validateConventions(result.document)).toEqual([]);

    const noAnchorsDoc = buildDocument(
      '# Root\n\n- ○ A <!-- ^a,1 -->\n- ○ B <!-- ^b,2 -->\n- ○ C\n',
    );
    const noAnchors = applyCommand(noAnchorsDoc, {
      type: 'moveTask',
      node: find(noAnchorsDoc, '○ C').id,
      index: 1,
      random: () => 0,
    });
    expect(titles(noAnchors.document.source)).toEqual(['A', 'C', 'B']);
    const rebalanced = taskEntries(noAnchors.document);
    expect(rebalanced.every((entry) => entry.weight !== null)).toBe(true);
    const orderedWeights = orderedTaskEntries(noAnchors.document).map(
      (entry) => entry.effectiveWeight,
    );
    expect(orderedWeights).toEqual([...orderedWeights].toSorted((a, b) => a - b));
  });

  it('[TC-6-8-3] rebalances at the bottom when adding a step overflows a safe integer', () => {
    const source = '# Root\n\n- ○ A\n- ○ B\n- ○ C <!-- ^c,9007199254740991 -->\n';
    const result = moveTask(source, '○ A', 2);
    expect(titles(result.document.source)).toEqual(['B', 'C', 'A']);
    const entries = taskEntries(result.document);
    const byTitle = new Map(entries.map((entry) => [entry.title, entry]));
    const cWeight = byTitle.get('C')?.weight;
    const aWeight = byTitle.get('A')?.weight;
    expect(byTitle.get('B')?.weight).toBeNull();
    expect(cWeight).not.toBeNull();
    expect(aWeight).not.toBeNull();
    if (cWeight === null || cWeight === undefined || aWeight === null || aWeight === undefined) {
      throw new Error('Missing rebalanced weights');
    }
    expect(cWeight).toBeGreaterThan(2_000_000);
    expect(aWeight).toBeGreaterThan(cWeight);
    expect(aWeight).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
    expect(find(result.document, '○ C').identity?.id).toBe('c');
    expect(validateConventions(result.document)).toEqual([]);
  });

  it('[TC-6-9-1] treats moving a task to its current position as a no-op', () => {
    const doc = buildDocument(TASKS);
    const plan = planCommand(doc, {
      type: 'moveTask',
      node: find(doc, '○ A').id,
      index: 0,
    });
    expect(plan.edits).toEqual([]);
    const weighted = buildDocument('# Root\n\n- ○ A <!-- ^a,500000 -->\n- ○ B\n');
    const weightedPlan = planCommand(weighted, {
      type: 'moveTask',
      node: find(weighted, '○ A').id,
      index: 0,
    });
    expect(weightedPlan.edits).toEqual([]);
    const result = applyCommand(weighted, {
      type: 'moveTask',
      node: find(weighted, '○ A').id,
      index: 0,
    });
    expect(result.document.source).toBe(weighted.source);
    const moveDoc = buildDocument(TASKS);
    const movePlan = planCommand(moveDoc, {
      type: 'moveTask',
      node: find(moveDoc, '○ B').id,
      index: 0,
    });
    expect(() => movePlan.verify(moveDoc, 0)).toThrow(EditError);
  });

  it('[TC-6-9-2] refuses non-tasks, roots and missing nodes without modifying bytes', () => {
    const source = '# Root\n\n- Plain\n- ○ A\n';
    const doc = buildDocument(source);
    expect(
      editError(() =>
        applyCommand(doc, { type: 'moveTask', node: find(doc, 'Plain').id, index: 0 }),
      ).code,
    ).toBe('E_INVALID_COMMAND');
    expect(
      editError(() => applyCommand(doc, { type: 'moveTask', node: doc.root, index: 0 })).code,
    ).toBe('E_INVALID_COMMAND');
    expect(
      editError(() => applyCommand(doc, { type: 'moveTask', node: 'missing', index: 0 })).code,
    ).toBe('E_NODE');
    expect(doc.source).toBe(source);
  });

  it('[TC-6-9-3] refuses out-of-range and non-integer task indexes', () => {
    const source = TASKS;
    const doc = buildDocument(source);
    const id = find(doc, '○ B').id;
    for (const index of [-1, 3, 1.5, Number.NaN]) {
      const error = editError(() => applyCommand(doc, { type: 'moveTask', node: id, index }));
      expect(error.code).toBe('E_INVALID_COMMAND');
    }
    expect(doc.source).toBe(source);
  });
});

describe('task copy and cleanup', () => {
  it('[TC-6-10-1] drops explicit weights when copying a subtree', () => {
    const doc = buildDocument(
      '# Root\n\n- Group\n  - ○ A <!-- ^a,500 -->\n  - ○ B <!-- ^b,250 -->\n\n<!-- markmap: graph\nedges:\n  - from: a\n    to: b\n-->\n',
    );
    const copied = copyBlock(doc, find(doc, 'Group').id, { random: () => 0 });
    expect(copied).not.toBeNull();
    if (copied === null) throw new Error('No copied block');
    expect(copied).not.toContain(',500');
    expect(copied).not.toContain(',250');
    const fragment = parseDocument(copied).document;
    expect(taskEntries(fragment).every((entry) => entry.weight === null)).toBe(true);
    expect(fragment.graph.edges).toHaveLength(1);
    expect(validateConventions(fragment)).toEqual([]);
  });

  it('[TC-6-10-2] drops explicit weights when copying the whole root', () => {
    const doc = buildDocument(
      '# Root\n\n- ○ A <!-- ^a,500 -->\n- ○ B <!-- ^b,250 -->\n\n<!-- markmap: graph\nedges:\n  - from: a\n    to: root\n-->\n',
    );
    const copied = copyBlock(doc, doc.root, { random: () => 0 });
    expect(copied).not.toBeNull();
    if (copied === null) throw new Error('No copied block');
    expect(copied).not.toContain(',500');
    expect(copied).not.toContain(',250');
    expect(copied).toContain('<!-- ^a -->');
    const fragment = parseDocument(copied).document;
    expect(taskEntries(fragment).every((entry) => entry.weight === null)).toBe(true);
    expect(validateConventions(fragment)).toEqual([]);
  });

  it('[TC-6-10-3] drops explicit weights when pasting blocks', () => {
    const target = buildDocument('# Root\n\n- A\n');
    const pasted = applyCommand(target, {
      type: 'insertBlock',
      node: find(target, 'A').id,
      text: '- ○ P <!-- ^p,500 -->\n  - ○ Q <!-- ^q,250 -->\n\n<!-- markmap: graph\nedges:\n  - from: p\n    to: q\n-->',
    });
    expect(pasted.document.source).not.toContain(',500');
    expect(pasted.document.source).not.toContain(',250');
    expect(taskEntries(pasted.document).every((entry) => entry.weight === null)).toBe(true);
    expect(pasted.document.graph.edges).toHaveLength(1);
    expect(validateConventions(pasted.document)).toEqual([]);

    const noGraphTarget = buildDocument('# Root\n\n- A\n');
    const noGraph = applyCommand(noGraphTarget, {
      type: 'insertBlock',
      node: find(noGraphTarget, 'A').id,
      text: '- ○ P <!-- ^p,500 -->',
    });
    expect(noGraph.document.source).not.toContain('^p');
    expect(taskEntries(noGraph.document).every((entry) => entry.weight === null)).toBe(true);

    const mixedTarget = buildDocument('# Root\n\n- Target\n');
    const mixed = applyCommand(mixedTarget, {
      type: 'insertBlock',
      node: find(mixedTarget, 'Target').id,
      text: '- ○ P <!-- ^p,500 -->\n  - ○ U <!-- ^u,250 -->\n\n<!-- markmap: graph\nedges:\n  - from: p\n    to: root\n-->',
    });
    expect(mixed.document.source).toContain('- ○ P <!-- ^p -->');
    expect(mixed.document.source).not.toContain('^u');
    expect(validateConventions(mixed.document)).toEqual([]);

    const exhaustedTarget = buildDocument(
      '# Root\n\n- A <!-- ^a -->\n\n<!-- markmap: graph\nedges:\n  - from: a\n    to: root\n-->\n',
    );
    for (const id of ALL_IDENTITIES) exhaustedTarget.identities.set(id, 'x');
    expect(
      editError(() =>
        applyCommand(exhaustedTarget, {
          type: 'insertBlock',
          node: find(exhaustedTarget, 'A').id,
          text: '- P <!-- ^a -->\n\n<!-- markmap: graph\nedges:\n  - from: a\n    to: root\n-->',
          random: () => 0,
        }),
      ).code,
    ).toBe('E_SHAPE');
  });

  it('[TC-6-10-4] preserves weighted unreferenced markers on cleanup and removes deleted subtrees', () => {
    const source =
      '# Root\n\n- ○ Keep <!-- ^k,300 -->\n- ○ Ref <!-- ^r,200 -->\n- Item <!-- ^i -->\n- ○ Grouped <!-- ^g,100 -->\n\n<!-- markmap: graph\nedges:\n  - from: r\n    to: root\n  - from: i\n    to: root\ngroups:\n  - roots: [g]\n    label: G\n-->\n';
    const doc = buildDocument(source);
    const afterEdge = applyCommand(doc, { type: 'deleteEdge', from: 'r', to: 'root' });
    expect(find(afterEdge.document, '○ Ref').identity).toMatchObject({ id: 'r', weight: 200 });
    const afterGroup = applyCommand(afterEdge.document, { type: 'deleteGroup', groupIndex: 0 });
    expect(find(afterGroup.document, '○ Grouped').identity).toMatchObject({ id: 'g', weight: 100 });
    expect(find(afterGroup.document, '○ Keep').identity).toMatchObject({ id: 'k', weight: 300 });
    expect(find(afterGroup.document, '○ Ref').identity).toMatchObject({ id: 'r', weight: 200 });
    const afterOtherEdge = applyCommand(afterGroup.document, {
      type: 'deleteEdge',
      from: 'i',
      to: 'root',
    });
    expect(find(afterOtherEdge.document, 'Item').identity).toBeNull();
    expect(find(afterOtherEdge.document, '○ Keep').identity).toMatchObject({
      id: 'k',
      weight: 300,
    });
    expect(validateConventions(afterOtherEdge.document)).toEqual([]);

    const subtree = buildDocument(
      '# Root\n\n- Parent\n  - ○ Child <!-- ^c,400 -->\n- Other\n\n<!-- markmap: graph\nedges:\n  - from: c\n    to: root\n-->\n',
    );
    const deleted = applyCommand(subtree, { type: 'delete', node: find(subtree, 'Parent').id });
    expect(deleted.document.source).toBe('# Root\n\n- Other\n');
    expect(deleted.document.graph.edges).toHaveLength(0);
  });
});

describe('setTaskPanel', () => {
  it('[TC-6-11-1] stores non-default panel state in frontmatter', () => {
    const noFrontmatter = '# Root\n\n- ○ A\n';
    const created = applyCommand(buildDocument(noFrontmatter), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(created.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    open: true\n---\n\n# Root\n\n- ○ A\n',
    );
    expect(created.edits).toHaveLength(1);
    const plan = planCommand(buildDocument(noFrontmatter), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(() => plan.verify(buildDocument('# Root\n'), 0)).toThrow(EditError);

    const existing =
      '---\ntitle: "Quoted"\n# note\nmarkmap:\n  colorScheme: dark\n\n# tail\n---\n# Root\n';
    const updated = applyCommand(buildDocument(existing), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: true,
    });
    expect(updated.document.source).toBe(
      '---\ntitle: "Quoted"\n# note\nmarkmap:\n  colorScheme: dark\n  tasks:\n    open: true\n    hideCompleted: true\n\n# tail\n---\n# Root\n',
    );

    const filled = applyCommand(
      buildDocument('---\nmarkmap:\n  colorScheme: dark\n---\n# Root\n'),
      { type: 'setTaskPanel', open: true, hideCompleted: false },
    );
    expect(filled.document.source).toBe(
      '---\nmarkmap:\n  colorScheme: dark\n  tasks:\n    open: true\n---\n# Root\n',
    );
    const filledNull = applyCommand(buildDocument('---\nmarkmap:\n  tasks:\n---\n# Root\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(filledNull.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n',
    );
    const emptyFrontmatter = applyCommand(buildDocument('---\n---\n# Root\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(emptyFrontmatter.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n',
    );
    const commentFrontmatter = applyCommand(buildDocument('---\n# comment\n---\n# Root\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(commentFrontmatter.document.source).toBe(
      '---\n# comment\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n',
    );
    const titleOnly = applyCommand(buildDocument('---\ntitle: Keep\n---\n# Root\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(titleOnly.document.source).toBe(
      '---\ntitle: Keep\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n',
    );
    const nullMarkmap = applyCommand(buildDocument('---\nmarkmap:\n---\n# Root\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(nullMarkmap.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n',
    );
    const rootFlow = applyCommand(buildDocument('---\n{ title: Keep }\n---\n# Root\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(rootFlow.document.source).toBe(
      '---\n{ title: Keep, markmap: { tasks: { open: true } } }\n---\n# Root\n',
    );
    const flipped = applyCommand(
      buildDocument('---\nmarkmap:\n  tasks:\n    open: false # note\n---\n# Root\n'),
      { type: 'setTaskPanel', open: true, hideCompleted: false },
    );
    expect(flipped.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    open: true # note\n---\n# Root\n',
    );
    const emptyDoc = applyCommand(buildDocument(''), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(emptyDoc.document.source).toBe('---\nmarkmap:\n  tasks:\n    open: true\n---\n');
    const leadingBlank = applyCommand(buildDocument('\n# Root\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(leadingBlank.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    open: true\n---\n\n# Root\n',
    );
    const partial = applyCommand(
      buildDocument('---\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n'),
      { type: 'setTaskPanel', open: true, hideCompleted: true },
    );
    expect(partial.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    open: true\n    hideCompleted: true\n---\n# Root\n',
    );
    const explicitTasksNull = applyCommand(
      buildDocument('---\nmarkmap:\n  tasks: null # keep\n---\n# Root\n'),
      { type: 'setTaskPanel', open: true, hideCompleted: false },
    );
    expect(explicitTasksNull.document.source).toBe(
      '---\nmarkmap:\n  tasks: # keep\n    open: true\n---\n# Root\n',
    );
    const explicitMarkmapNull = applyCommand(
      buildDocument('---\nmarkmap: null # note\n---\n# Root\n'),
      { type: 'setTaskPanel', open: true, hideCompleted: true },
    );
    expect(explicitMarkmapNull.document.source).toBe(
      '---\nmarkmap: # note\n  tasks:\n    open: true\n    hideCompleted: true\n---\n# Root\n',
    );
    const removedFromNullMarkmap = applyCommand(
      buildDocument('---\nmarkmap: null\n---\n# Root\n'),
      { type: 'setTaskPanel', open: false, hideCompleted: true },
    );
    expect(removedFromNullMarkmap.document.source).toBe(
      '---\nmarkmap:\n  tasks:\n    hideCompleted: true\n---\n# Root\n',
    );
    const removedFromComment = applyCommand(buildDocument('---\n# keep\n---\n# Root\n'), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: true,
    });
    expect(removedFromComment.document.source).toBe(
      '---\n# keep\nmarkmap:\n  tasks:\n    hideCompleted: true\n---\n# Root\n',
    );
    const removedOtherKey = applyCommand(
      buildDocument('---\nmarkmap:\n  tasks:\n    hideCompleted: true\n---\n# Root\n'),
      { type: 'setTaskPanel', open: false, hideCompleted: false },
    );
    expect(removedOtherKey.document.source).toBe('# Root\n');
  });

  it('[TC-6-11-2] removes default keys and empty containers while preserving frontmatter', () => {
    const source =
      '---\n# keep comment\ntitle: "Quoted"\nmarkmap:\n  colorScheme: dark\n  tasks:\n    open: true\n    hideCompleted: true\n---\n# Root\n';
    const cleared = applyCommand(buildDocument(source), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(cleared.document.source).toBe(
      '---\n# keep comment\ntitle: "Quoted"\nmarkmap:\n  colorScheme: dark\n---\n# Root\n',
    );

    const onlyTasks = '---\ntitle: Keep\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n';
    const removedTasks = applyCommand(buildDocument(onlyTasks), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(removedTasks.document.source).toBe('---\ntitle: Keep\n---\n# Root\n');

    const generated = '---\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n';
    const removedGenerated = applyCommand(buildDocument(generated), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(removedGenerated.document.source).toBe('# Root\n');

    const commentOnly = '---\n# keep me\nmarkmap:\n  tasks:\n    open: true\n---\n# Root\n';
    const keptComment = applyCommand(buildDocument(commentOnly), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(keptComment.document.source).toBe('---\n# keep me\n---\n# Root\n');

    const flowCleanup = applyCommand(
      buildDocument('---\nmarkmap: { colorScheme: dark, tasks: { open: true } }\n---\n# Root\n'),
      { type: 'setTaskPanel', open: false, hideCompleted: false },
    );
    expect(flowCleanup.document.source).toBe('---\nmarkmap: { colorScheme: dark }\n---\n# Root\n');

    const crlfGenerated = '---\r\nmarkmap:\r\n  tasks:\r\n    open: true\r\n---\r\n\r\n# Root\r\n';
    const crlfCleared = applyCommand(buildDocument(crlfGenerated), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(crlfCleared.document.source).toBe('# Root\r\n');
    const lfBlank = '---\nmarkmap:\n  tasks:\n    open: true\n---\n\n# Root\n';
    const lfCleared = applyCommand(buildDocument(lfBlank), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(lfCleared.document.source).toBe('# Root\n');
    const lfTwoBlank = '---\nmarkmap:\n  tasks:\n    open: true\n---\n\n\n# Root\n';
    const lfTwoCleared = applyCommand(buildDocument(lfTwoBlank), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(lfTwoCleared.document.source).toBe('\n# Root\n');
    const eofFrontmatter = '---\nmarkmap:\n  tasks:\n    open: true\n---';
    const eofCleared = applyCommand(buildDocument(eofFrontmatter), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(eofCleared.document.source).toBe('');
  });

  it('[TC-6-11-3] preserves BOM, CRLF, quotes, comments, body and flow mappings', () => {
    const crlf =
      '\uFEFF---\r\ntitle: "Keep"\r\nmarkmap:\r\n  colorScheme: dark\r\n---\r\n# Root\r\n- ○ A\r\n';
    const result = applyCommand(buildDocument(crlf), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(result.document.source).toBe(
      '\uFEFF---\r\ntitle: "Keep"\r\nmarkmap:\r\n  colorScheme: dark\r\n  tasks:\r\n    open: true\r\n---\r\n# Root\r\n- ○ A\r\n',
    );

    const flow = applyCommand(
      buildDocument('---\nmarkmap: { colorScheme: dark } # note\n---\n# Root\n'),
      { type: 'setTaskPanel', open: true, hideCompleted: false },
    );
    expect(flow.document.source).toBe(
      '---\nmarkmap: { colorScheme: dark, tasks: { open: true } } # note\n---\n# Root\n',
    );

    const flowTasks = applyCommand(
      buildDocument('---\nmarkmap: { tasks: { open: true } }\n---\n# Root\n'),
      { type: 'setTaskPanel', open: false, hideCompleted: true },
    );
    expect(flowTasks.document.source).toBe(
      '---\nmarkmap: { tasks: { hideCompleted: true } }\n---\n# Root\n',
    );
    const flowCleared = applyCommand(
      buildDocument('---\nmarkmap: { tasks: { open: true, hideCompleted: true } }\n---\n# Root\n'),
      { type: 'setTaskPanel', open: false, hideCompleted: false },
    );
    expect(flowCleared.document.source).toBe('# Root\n');

    const bomNoFrontmatter = applyCommand(buildDocument('\uFEFF# Root\n- ○ A\n'), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: false,
    });
    expect(bomNoFrontmatter.document.source).toBe(
      '\uFEFF---\nmarkmap:\n  tasks:\n    open: true\n---\n\n# Root\n- ○ A\n',
    );
  });

  it('[TC-6-11-4] produces no edits when the requested state already matches', () => {
    const noFrontmatter = buildDocument('# Root\n');
    const plan = planCommand(noFrontmatter, {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(plan.edits).toEqual([]);
    const source =
      '---\nmarkmap:\n  tasks:\n    open: true\n    hideCompleted: true\n---\n# Root\n';
    const matched = applyCommand(buildDocument(source), {
      type: 'setTaskPanel',
      open: true,
      hideCompleted: true,
    });
    expect(matched.document.source).toBe(source);
    expect(matched.edits).toEqual([]);
    const explicitDefault = '---\nmarkmap:\n  tasks:\n    open: false\n---\n# Root\n';
    const defaultPlan = planCommand(buildDocument(explicitDefault), {
      type: 'setTaskPanel',
      open: false,
      hideCompleted: false,
    });
    expect(defaultPlan.edits).toEqual([]);
  });

  it('[TC-6-12-1] refuses malformed YAML frontmatter without changing bytes', () => {
    const source = '---\nfoo: : bar\n  [invalid\n---\n# Root\n';
    const doc = buildDocument(source);
    const error = editError(() =>
      applyCommand(doc, { type: 'setTaskPanel', open: true, hideCompleted: false }),
    );
    expect(error.code).toBe('E_INVALID_COMMAND');
    expect(error.message).toBe('Frontmatter contains YAML errors');
    expect(doc.source).toBe(source);
  });

  it('[TC-6-12-2] refuses YAML aliases and anchors in frontmatter', () => {
    const alias = '---\nbase: &base\n  open: true\nmarkmap:\n  tasks: *base\n---\n# Root\n';
    const doc1 = buildDocument(alias);
    expect(
      editError(() =>
        applyCommand(doc1, { type: 'setTaskPanel', open: true, hideCompleted: false }),
      ).code,
    ).toBe('E_INVALID_COMMAND');
    expect(doc1.source).toBe(alias);

    const anchor = '---\nmarkmap: &mm\n  tasks:\n    open: true\n---\n# Root\n';
    const doc2 = buildDocument(anchor);
    expect(
      editError(() =>
        applyCommand(doc2, { type: 'setTaskPanel', open: false, hideCompleted: false }),
      ).code,
    ).toBe('E_INVALID_COMMAND');
    expect(doc2.source).toBe(anchor);
  });

  it('[TC-6-12-3] refuses non-mapping frontmatter conflicts without changing bytes', () => {
    for (const source of [
      '---\nmarkmap: dark\n---\n# Root\n',
      '---\nmarkmap:\n  tasks: true\n---\n# Root\n',
      '---\nmarkmap:\n  tasks:\n    open: [true]\n---\n# Root\n',
      '---\nmarkmap:\n  tasks:\n    open: "yes"\n---\n# Root\n',
      '---\nmarkmap:\n  tasks:\n    hideCompleted: 1\n---\n# Root\n',
      '---\nmarkmap:\n  tasks:\n    open:\n---\n# Root\n',
      '---\nmarkmap:\n  tasks:\n    open: |\n      true\n---\n# Root\n',
      '---\n- list\n---\n# Root\n',
      '---\nmarkmap: !!map {}\n---\n# Root\n',
    ]) {
      const doc = buildDocument(source);
      const error = editError(() =>
        applyCommand(doc, { type: 'setTaskPanel', open: true, hideCompleted: false }),
      );
      expect(error.code).toBe('E_INVALID_COMMAND');
      expect(doc.source).toBe(source);
    }
  });
});
