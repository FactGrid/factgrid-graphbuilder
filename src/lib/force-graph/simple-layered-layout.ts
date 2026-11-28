import type {SparqlGraphData} from './graph-data';
import type {ElkDirection, LinkObject, NodeObject} from './types';

const siblingGap = 20;
const depthGap = 40;
const verticalSpacing = 80;

// Real ELK positions block-shape nodes by their top-left corner, sized textWidth+10 x
// textHeight+10 (see elk-engine.ts's non-large-graph path) — matched here so labels aren't
// squeezed into less space than they need.
const ownWidth = (node: NodeObject) => node.textWidth + 10;
const ownHeight = (node: NodeObject) => node.textHeight + 10;

// Siblings are laid out side by side along the "along" axis and levels are stacked along the
// "across" axis. Which screen axis is which depends on the direction: for down/up the tree grows
// vertically, so siblings sit side by side horizontally (along = width) and levels stack
// vertically (across = height); for left/right it's the other way around. Using the wrong node
// dimension for either axis is exactly what let boxes overlap in left/right layouts — a wide
// label needs its width respected on whichever axis it actually occupies.
const isVerticalTree = (direction: ElkDirection) => direction === 'down' || direction === 'up';
const alongSize = (node: NodeObject, direction: ElkDirection) => (isVerticalTree(direction) ? ownWidth(node) : ownHeight(node));
const acrossSize = (node: NodeObject, direction: ElkDirection) => (isVerticalTree(direction) ? ownHeight(node) : ownWidth(node));

// Box-edge midpoints, used as the fixed start/end anchors for the orthogonal connectors below —
// matches where a real ELK-routed edge touches a block-shape node (the middle of whichever side
// faces the other node), so the fallback layout's edges read the same way ELK's do.
const rightMid = (node: NodeObject): [number, number] => [node.x! + ownWidth(node), node.y! + (ownHeight(node) / 2)];
const leftMid = (node: NodeObject): [number, number] => [node.x!, node.y! + (ownHeight(node) / 2)];
const bottomMid = (node: NodeObject): [number, number] => [node.x! + (ownWidth(node) / 2), node.y! + ownHeight(node)];
const topMid = (node: NodeObject): [number, number] => [node.x! + (ownWidth(node) / 2), node.y!];

// Real ELK's orthogonal edge routing is itself part of the recursive "layered" algorithm this
// fallback exists to avoid (see computeSimpleLayeredLayout's own doc comment) — but a strict,
// single-bend elbow connector (out of the source's facing side, across, into the target's facing
// side) is O(1) per edge and needs none of that: it's exactly what a tree layout's edges look like
// once node positions are already known. This runs for every link (not just spanning-tree edges),
// so extra parents from cycles/DAG merges still get a reasonable (if not crossing-minimized) path.
const setTreeEdgeSections = (links: Iterable<LinkObject>, direction: ElkDirection) => {
	for (const link of links) {
		const {source, target} = link;
		let start: [number, number];
		let end: [number, number];
		let bend1: [number, number];
		let bend2: [number, number];

		switch (direction) {
			case 'right': {
				start = rightMid(source);
				end = leftMid(target);
				const bendX = (start[0] + end[0]) / 2;
				bend1 = [bendX, start[1]];
				bend2 = [bendX, end[1]];
				break;
			}

			case 'left': {
				start = leftMid(source);
				end = rightMid(target);
				const bendX = (start[0] + end[0]) / 2;
				bend1 = [bendX, start[1]];
				bend2 = [bendX, end[1]];
				break;
			}

			case 'down': {
				start = bottomMid(source);
				end = topMid(target);
				const bendY = (start[1] + end[1]) / 2;
				bend1 = [start[0], bendY];
				bend2 = [end[0], bendY];
				break;
			}

			case 'up': {
				start = topMid(source);
				end = bottomMid(target);
				const bendY = (start[1] + end[1]) / 2;
				bend1 = [start[0], bendY];
				bend2 = [end[0], bendY];
				break;
			}
		}

		link.sections = [start, bend1, bend2, end];
	}
};

type TreeShape = {
	depthOf: Map<NodeObject, number>;
	children: Map<NodeObject, NodeObject[]>;
	bfsOrder: NodeObject[];
};

// Each node's required slot size along the "along" axis, in pixels — either its own size on that
// axis (a leaf, or a node bigger than its children combined) or the sum of its children's slot
// sizes, whichever is larger. bfsOrder is non-decreasing in depth, so scanning it in reverse
// guarantees every child is processed before its parent — the dependency a recursive post-order
// traversal would normally provide.
const computeSlotWidths = (shape: TreeShape, sizeOf: (node: NodeObject) => number): Map<NodeObject, number> => {
	const slotWidth = new Map<NodeObject, number>();
	for (let i = shape.bfsOrder.length - 1; i >= 0; i--) {
		const node = shape.bfsOrder[i];
		const kids = shape.children.get(node);
		if (!kids || kids.length === 0) {
			slotWidth.set(node, sizeOf(node) + siblingGap);
			continue;
		}

		let childrenWidth = 0;
		for (const kid of kids) {
			childrenWidth += slotWidth.get(kid)!;
		}

		slotWidth.set(node, Math.max(sizeOf(node) + siblingGap, childrenWidth));
	}

	return slotWidth;
};

// Top-down: forward bfsOrder has every parent before its children, so each node's slot start
// (pixel offset) is known before its children need theirs.
const assignSlotStarts = (shape: TreeShape, slotWidth: Map<NodeObject, number>, roots: NodeObject[]): Map<NodeObject, number> => {
	const slotStart = new Map<NodeObject, number>();
	let rootCursor = 0;
	for (const root of roots) {
		slotStart.set(root, rootCursor);
		rootCursor += slotWidth.get(root)!;
	}

	for (const node of shape.bfsOrder) {
		const kids = shape.children.get(node);
		if (!kids) {
			continue;
		}

		let childCursor = slotStart.get(node)!;
		for (const kid of kids) {
			slotStart.set(kid, childCursor);
			childCursor += slotWidth.get(kid)!;
		}
	}

	return slotStart;
};

// A plain, iterative tree layout used in place of ElkEngine for graphs too large for elkjs's
// recursive "layered" algorithm (which reliably overflows the JS call stack well before tens of
// thousands of nodes — see elk-engine.ts). It computes an actual tree shape — not a cosmetic
// approximation — using the classic subtree-width method: each node's required horizontal space
// is the sum of its children's (or its own label width, whichever is larger), computed bottom-up,
// then children are centered under their parent top-down. Both passes are O(V+E) and use the
// existing BFS discovery order instead of recursion, so there's no stack-depth limit regardless of
// graph size. A wide tree can end up very wide in absolute terms — that's expected and correct
// (the alternative is distorting the hierarchy to fit a target aspect ratio); zooming in and
// exporting are how you inspect a tree this large, not an auto-shrunk overview. Edges beyond the
// spanning tree (extra parents from cycles/DAG merges) are still drawn as plain lines between
// wherever their endpoints ended up.
export const computeSimpleLayeredLayout = (graphData: SparqlGraphData, direction: ElkDirection) => {
	const nodes = graphData.nodes;
	const depthOf = new Map<NodeObject, number>();
	const children = new Map<NodeObject, NodeObject[]>();
	const bfsOrder: NodeObject[] = [];
	const roots: NodeObject[] = [];

	for (const node of nodes) {
		if (node.edgesIn.length === 0) {
			depthOf.set(node, 0);
			roots.push(node);
			bfsOrder.push(node);
		}
	}

	let cursor = 0;
	let nextUnseeded = 0;
	// eslint-disable-next-line no-constant-condition
	while (true) {
		while (cursor < bfsOrder.length) {
			const current = bfsOrder[cursor++];
			const depth = depthOf.get(current)!;
			for (const edge of current.edgesOut) {
				const target = edge.target;
				if (!depthOf.has(target)) {
					depthOf.set(target, depth + 1);
					bfsOrder.push(target);
					let kids = children.get(current);
					if (!kids) {
						kids = [];
						children.set(current, kids);
					}

					kids.push(target);
				}
			}
		}

		// Every node reachable from an in-degree-0 "root" now has a depth. Anything left over
		// belongs to a cyclic component with no natural entry point — seed one arbitrary node
		// from it as another root and keep going until every node has been placed.
		while (nextUnseeded < nodes.length && depthOf.has(nodes[nextUnseeded])) {
			nextUnseeded++;
		}

		if (nextUnseeded >= nodes.length) {
			break;
		}

		const node = nodes[nextUnseeded];
		depthOf.set(node, 0);
		roots.push(node);
		bfsOrder.push(node);
	}

	const shape: TreeShape = {depthOf, children, bfsOrder};
	const slotWidth = computeSlotWidths(shape, node => alongSize(node, direction));
	const slotStart = assignSlotStarts(shape, slotWidth, roots);

	// Depth levels are stacked along the "across" axis by actual box extent on that axis, not a
	// fixed spacing — a fixed gap works for down/up (where the across axis is box height, which
	// barely varies) but not for left/right (where it's box width, which can vary hugely with
	// label length), and using it there is what let adjacent columns overlap.
	let maxDepth = 0;
	const maxAcrossAtDepth = new Map<number, number>();
	for (const node of nodes) {
		const depth = depthOf.get(node)!;
		maxDepth = Math.max(maxDepth, depth);
		const size = acrossSize(node, direction);
		maxAcrossAtDepth.set(depth, Math.max(maxAcrossAtDepth.get(depth) ?? 0, size));
	}

	const acrossOffsetAtDepth = new Map<number, number>();
	let acrossCursor = 0;
	for (let depth = 0; depth <= maxDepth; depth++) {
		acrossOffsetAtDepth.set(depth, acrossCursor);
		acrossCursor += (maxAcrossAtDepth.get(depth) ?? 0) + depthGap;
	}

	for (const node of nodes) {
		// Center the node's own box within its (possibly wider, if it has many descendants) slot.
		const along = slotStart.get(node)! + ((slotWidth.get(node)! - alongSize(node, direction)) / 2);
		const across = acrossOffsetAtDepth.get(depthOf.get(node)!)!;
		switch (direction) {
			case 'down': {
				node.x = along;
				node.y = across;
				break;
			}

			case 'up': {
				node.x = along;
				node.y = -across;
				break;
			}

			case 'right': {
				node.x = across;
				node.y = along;
				break;
			}

			case 'left': {
				node.x = -across;
				node.y = along;
				break;
			}
		}
	}

	// Invert the spanning-tree children map into a parent lookup, kept for callers that need to
	// walk toward a root without recomputing anything.
	const treeParent = new Map<NodeObject, NodeObject>();
	for (const [parent, kids] of children) {
		for (const kid of kids) {
			treeParent.set(kid, parent);
		}
	}

	graphData.treeParent = treeParent;

	setTreeEdgeSections(graphData.forceLinks, direction);

	if (nodes.length === 0) {
		return {x: 0, y: 0, width: 100, height: 100};
	}

	// The tree can be legitimately enormous in one dimension (a flat, bushy hierarchy can be
	// thousands of pixels wide while only a handful of levels deep) — fitting that whole extent
	// into the viewport would force a single uniform zoom factor so small that the *other*
	// dimension collapses to a sub-pixel sliver too, making the entire canvas look blank even
	// though the layout itself is correct. So the initial view is a fixed-size window anchored on
	// the primary root instead of the full extent: enough to see the first several levels at a
	// readable scale. The rest of the tree is still fully laid out and reachable by panning/zooming
	// out, and the SVG/PDF export (computeExportBounds in graph-engine.ts) covers the true full
	// extent regardless of this initial viewport choice.
	const initialViewBreadth = 600;
	const initialViewDepth = acrossOffsetAtDepth.get(Math.min(5, maxDepth + 1)) ?? (verticalSpacing * 5);
	const root = roots[0];
	const rootX = root.x!;
	const rootY = root.y!;

	let x: number;
	let y: number;
	let width: number;
	let height: number;
	switch (direction) {
		case 'down': {
			x = rootX - (initialViewBreadth / 2);
			y = rootY;
			width = initialViewBreadth;
			height = initialViewDepth;
			break;
		}

		case 'up': {
			x = rootX - (initialViewBreadth / 2);
			y = rootY - initialViewDepth;
			width = initialViewBreadth;
			height = initialViewDepth;
			break;
		}

		case 'right': {
			x = rootX;
			y = rootY - (initialViewBreadth / 2);
			width = initialViewDepth;
			height = initialViewBreadth;
			break;
		}

		case 'left': {
			x = rootX - initialViewDepth;
			y = rootY - (initialViewBreadth / 2);
			width = initialViewDepth;
			height = initialViewBreadth;
			break;
		}
	}

	return {x, y, width, height};
};

// Shared BFS-based tree-shape builder for layoutConnectedSubgraph below: given one starting node
// and its adjacency (restricted to the links that are actually shown), returns per-node depth, a
// children map, and discovery order. A single-seed BFS is enough here (unlike the full-graph
// layout above, which needs multi-root/cyclic-component handling) because the adjacency is built
// from exactly the links getConnectedNodes walked from that same node — everything in it is
// reachable from the start.
const buildTreeShape = (start: NodeObject, adjacency: Map<NodeObject, NodeObject[]>): TreeShape => {
	const depthOf = new Map<NodeObject, number>([[start, 0]]);
	const children = new Map<NodeObject, NodeObject[]>();
	const bfsOrder: NodeObject[] = [start];

	let cursor = 0;
	while (cursor < bfsOrder.length) {
		const current = bfsOrder[cursor++];
		const depth = depthOf.get(current)!;
		for (const next of adjacency.get(current) ?? []) {
			if (depthOf.has(next)) {
				continue;
			}

			depthOf.set(next, depth + 1);
			bfsOrder.push(next);
			let kids = children.get(current);
			if (!kids) {
				kids = [];
				children.set(current, kids);
			}

			kids.push(next);
		}
	}

	return {depthOf, children, bfsOrder};
};

const buildAdjacency = (links: Iterable<LinkObject>, direction: 'forward' | 'reverse') => {
	const adjacency = new Map<NodeObject, NodeObject[]>();
	for (const link of links) {
		const [from, to] = direction === 'forward' ? [link.source, link.target] : [link.target, link.source];
		let list = adjacency.get(from);
		if (!list) {
			list = [];
			adjacency.set(from, list);
		}

		list.push(to);
	}

	return adjacency;
};

// Largest box extent on the "across" axis per depth level, so levels are stacked by their real
// size (tall boxes with details/images, or wide boxes in left/right layouts) instead of a fixed gap.
const maxAcrossPerDepth = (shape: TreeShape, direction: ElkDirection) => {
	const maxAcross = new Map<number, number>();
	for (const node of shape.bfsOrder) {
		const depth = shape.depthOf.get(node)!;
		maxAcross.set(depth, Math.max(maxAcross.get(depth) ?? 0, acrossSize(node, direction)));
	}

	return maxAcross;
};

// Top-left "across" coordinate of a box at `depth` on one side of the target (depth 0). On the
// positive side (screen coordinates growing away from the target) a level starts after the target
// and every level in between; on the negative side it has to clear its own extent too.
const acrossOffsets = (maxAcross: Map<number, number>, side: 1 | -1) => {
	const offsets = new Map<number, number>([[0, 0]]);
	let cursor = 0;
	for (let depth = 1; maxAcross.has(depth); depth++) {
		cursor += side === 1
			? maxAcross.get(depth - 1)! + depthGap
			: maxAcross.get(depth)! + depthGap;
		offsets.set(depth, side * cursor);
	}

	return offsets;
};

// Lays out exactly what "Highlight connections" highlights — everything reachable forward
// (descendants) and reverse (ancestors) from one node — as its own small, clean tree instead of a
// colored overlay on the full (often huge) graph. The target node is the shared anchor: its
// descendants grow in the layout's direction, its ancestors grow the opposite way, and both sides
// are centered on the target regardless of how wide either side's subtree is. Edge sections are
// recomputed for the shown links — the full layout's sections point to where the nodes used to be.
// If the target sits high up a very bushy tree, its descendant set can itself still be large —
// isolating it doesn't shrink the underlying data, just the rest of the graph that isn't part of it.
export const layoutConnectedSubgraph = (
	target: NodeObject,
	forwardLinks: Set<LinkObject>,
	reverseLinks: Set<LinkObject>,
	direction: ElkDirection,
) => {
	const forwardShape = buildTreeShape(target, buildAdjacency(forwardLinks, 'forward'));
	const reverseShape = buildTreeShape(target, buildAdjacency(reverseLinks, 'reverse'));

	const sizeOf = (node: NodeObject) => alongSize(node, direction);
	const forwardWidths = computeSlotWidths(forwardShape, sizeOf);
	const reverseWidths = computeSlotWidths(reverseShape, sizeOf);

	const forwardStarts = assignSlotStarts(forwardShape, forwardWidths, [target]);
	const reverseStarts = assignSlotStarts(reverseShape, reverseWidths, [target]);

	// Both trees independently center the target within its own (forward or reverse) slot width —
	// shift the reverse tree so the target ends up at the exact position both passes agree on.
	const reverseAlignOffset = ((forwardWidths.get(target)! - sizeOf(target)) / 2)
		- ((reverseWidths.get(target)! - sizeOf(target)) / 2);

	// Which way "forward" grows on screen: down/right is the positive screen axis, up/left negative.
	const forwardSide: 1 | -1 = direction === 'down' || direction === 'right' ? 1 : -1;
	const reverseSide: 1 | -1 = forwardSide === 1 ? -1 : 1;
	const forwardAcross = acrossOffsets(maxAcrossPerDepth(forwardShape, direction), forwardSide);
	const reverseAcross = acrossOffsets(maxAcrossPerDepth(reverseShape, direction), reverseSide);

	const place = (node: NodeObject, along: number, across: number) => {
		if (isVerticalTree(direction)) {
			node.x = along;
			node.y = across;
		} else {
			node.x = across;
			node.y = along;
		}
	};

	const placed = new Set<NodeObject>();
	for (const node of forwardShape.bfsOrder) {
		const along = forwardStarts.get(node)! + ((forwardWidths.get(node)! - sizeOf(node)) / 2);
		place(node, along, forwardAcross.get(forwardShape.depthOf.get(node)!)!);
		placed.add(node);
	}

	for (const node of reverseShape.bfsOrder) {
		// The target, and any node that is both ancestor and descendant (cycles), keep their
		// forward position — placing them twice would leave the forward side's edges dangling.
		if (placed.has(node)) {
			continue;
		}

		const along = reverseStarts.get(node)! + ((reverseWidths.get(node)! - sizeOf(node)) / 2) + reverseAlignOffset;
		place(node, along, reverseAcross.get(reverseShape.depthOf.get(node)!)!);
		placed.add(node);
	}

	setTreeEdgeSections(new Set([...forwardLinks, ...reverseLinks]), direction);

	// Generous, so the fitted view clears the isolation frame and the banner on top of the canvas.
	const padding = 70;
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;

	for (const node of placed) {
		minX = Math.min(minX, node.x!);
		maxX = Math.max(maxX, node.x! + ownWidth(node));
		minY = Math.min(minY, node.y!);
		maxY = Math.max(maxY, node.y! + ownHeight(node));
	}

	return {
		x: minX - padding,
		y: minY - padding,
		width: (maxX - minX) + (2 * padding),
		height: (maxY - minY) + (2 * padding),
	};
};
