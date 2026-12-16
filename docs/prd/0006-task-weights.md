# [PRD-6] Task weight markers and panel state

## Context

Task nodes carry a progress marker at the start of their label. Planning a flat task list needs a deterministic default order from the tree, an optional explicit priority stored in the trailing node identity comment, and persisted panel visibility in frontmatter. The model owns the weight convention and marker validation, the edit package owns atomic weight and panel-state commands, and the DOM editor exposes them as undoable actions.

## Requirements

- [REQ-6-1] A node line may end with a weighted identity marker `<!-- ^id,weight -->`, where the weight is a positive safe integer without leading zeros; valid weights are exposed on the node identity and invalid weights report `E_IDENTITY` without changing bytes.
- [REQ-6-2] A weight on the document root or on a non-task node reports `E_IDENTITY`, is ignored for ordering, and leaves the source bytes unchanged.
- [REQ-6-3] A non-root node is a task when its label starts with one of the task markers `○`, `◔`, `◑`, `◐`, `◕`, `◓`, `✅`; task entries expose the marker, title, completed state, default weight, explicit weight, and effective weight.
- [REQ-6-4] A task's default weight is its one-based pre-order task index times `1_000_000`; explicit weights override defaults, and ordered tasks sort by ascending effective weight with ties broken by tree order.
- [REQ-6-5] An unreferenced node identity is invalid unless it is attached to a weighted task node; a weighted task marker without an edge or group reference produces no convention issue.
- [REQ-6-6] Moving a task to a final ordered index changes only the moved task in the common case, mints a fresh identity marker when the task has none, uses half of the first weight clamped to at least 1 at the top, the integer midpoint between neighbors, and one full step after the last task at the bottom.
- [REQ-6-7] Moving a task to the position it would occupy with its default weight removes its explicit weight; the identity marker is removed when no edge or group references it and kept without a weight otherwise.
- [REQ-6-8] When no positive safe integer fits between the neighbors, the move command rebalances all explicit task weights in the target order inside the fixed weights of unweighted default anchors in one atomic edit and one undo entry.
- [REQ-6-9] Moving a task to its current position is a no-op without edits; moving a non-task, a missing node, or using an out-of-range index refuses the command without modifying the document.
- [REQ-6-10] Copying a subtree or the whole root and pasting a block drop explicit weights from copied node markers while keeping referenced identities; graph cleanup on deleting an unrelated edge or group keeps weighted unreferenced task markers, while deleting a subtree still removes its markers and references.
- [REQ-6-11] A `setTaskPanel` command stores non-default `markmap.tasks.open` and `markmap.tasks.hideCompleted` boolean keys, removes default keys and containers left empty, preserves other frontmatter fields, comments, blank lines, BOM, line endings, and the Markdown body, and is a no-op when the requested state already matches.
- [REQ-6-12] Frontmatter with YAML errors, aliases, anchors, non-mapping conflicts, or non-boolean task panel values refuses the panel state command without modifying bytes; the editor exposes `moveTask` and `setTaskPanelState` as single history steps and `selectNode` to unfold, center, and select a node.

## Acceptance tests

| Requirement | Tests                   |
| ----------- | ----------------------- |
| REQ-6-1     | TC-6-1-1 ... TC-6-1-4   |
| REQ-6-2     | TC-6-2-1 ... TC-6-2-3   |
| REQ-6-3     | TC-6-3-1 ... TC-6-3-3   |
| REQ-6-4     | TC-6-4-1 ... TC-6-4-3   |
| REQ-6-5     | TC-6-5-1 ... TC-6-5-2   |
| REQ-6-6     | TC-6-6-1 ... TC-6-6-5   |
| REQ-6-7     | TC-6-7-1 ... TC-6-7-4   |
| REQ-6-8     | TC-6-8-1 ... TC-6-8-3   |
| REQ-6-9     | TC-6-9-1 ... TC-6-9-3   |
| REQ-6-10    | TC-6-10-1 ... TC-6-10-4 |
| REQ-6-11    | TC-6-11-1 ... TC-6-11-5 |
| REQ-6-12    | TC-6-12-1 ... TC-6-12-5 |
