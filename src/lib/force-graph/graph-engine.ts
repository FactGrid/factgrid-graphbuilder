/* eslint-disable @typescript-eslint/prefer-readonly */

import {ForceEngine} from './force-engine';
import {ElkEngine} from './elk-engine';
import {SparqlGraphData} from './graph-data';
import {layoutConnectedSubgraph} from './simple-layered-layout';
import {lightPalette, darkPalette, defaultShortcutsColor} from './palette';
import {loadNodeDetails, loadNodeImages} from './node-details';
import {
	arrowSizeBase, blockCornerRadius, compactLabelFont, coverCrop, detailFont, detailOffsetY, hasImageSlot, imageCornerRadius,
	imageSlotHeight, imageSlotOffset, imageSlotWidth, labelOffsetY, refinedLabelFont, textOffsetX,
} from './node-shape';
import type {Canvas, CanvasContext, GraphLayout, GraphEngineNotifier, LayoutEngine, LinkObject, NodeObject, Point, SearchObject, ShortcutsMode, VisParameters, GraphNotifier, ElkDirection, GraphExportPayload, GraphExportBounds, GraphExportOptions, SearchResult, HighlightInfo, NodeDetailsConfig} from './types';

type DragObject = NodeObject & {
	__initialDragPos?: {x: number; y: number; fx: number | undefined; fy: number | undefined};
	x: number;
	y: number;
	fx: number | undefined;
	fy: number | undefined;
};

type DrawNode = NodeObject & {
	x: number;
	y: number;
};

type ZoomSettings = {x: number; y: number; k: number};

export class GraphEngine implements GraphEngineNotifier {
	private engine!: LayoutEngine;
	private hoverObject: SearchObject | undefined;

	private graphData: SparqlGraphData = new SparqlGraphData();
	private devicePixelRatio = 1;

	private abortController: AbortController | undefined;
	private shortcutAbortController: AbortController | undefined;
	private imagesAbortController: AbortController | undefined;
	// Nodes whose forward/reverse connections are highlighted, in the order they were added.
	// Several can be active at once; the drawn forward/reverse sets are their union.
	private highlightedNodes = new Map<string, NodeObject>();
	// Undirected hop distance from the root to every node, built lazily for the highlights list.
	private rootDistances: Map<NodeObject, number> | undefined;
	private layoutErrorPending = false;
	private layoutUpdateToken = 0;
	private zoomTransform: ZoomSettings = {x: 0, y: 0, k: 1};
	private focusedNodes: Set<NodeObject> | undefined;
	private focusedLinks: Set<LinkObject> | undefined;

	private backgroundColor = lightPalette.backgroundColor;

	private shortcutsColor = '#4a6c93';
	private shortcutsWidth = 1;
	private showLabels = true;
	private showHighlightLabels = true;
	private linksColor = lightPalette.linksColor;
	private linksWidth = 1;
	private pointOffset = 1;
	private forwardHighlightColor = lightPalette.forwardHighlightColor;
	private reverseHighlightColor = lightPalette.reverseHighlightColor;
	private highlightSourceColor = lightPalette.highlightSourceColor;
	private highlightLinksWidth = 5;

	private nodeStrokeColor = lightPalette.nodeStrokeColor;
	private hoverStrokeColor = lightPalette.hoverStrokeColor;
	private hoverFillColor = lightPalette.hoverFillColor;
	private textStrokeColor = lightPalette.textStrokeColor;
	private textFillColor = lightPalette.textFillColor;
	private detailTextColor = lightPalette.detailTextColor;
	private refinedLinksColor = lightPalette.refinedLinksColor;
	private refinedPointFill = lightPalette.refinedPointFill;
	private refinedBlockFill = lightPalette.refinedBlockFill;
	private refinedBlockStroke = lightPalette.refinedBlockStroke;
	private refinedRootBlockFill = lightPalette.refinedRootBlockFill;
	private rootStrokeColor = lightPalette.rootStrokeColor;
	private refinedHoverStroke = lightPalette.refinedHoverStroke;
	private imagePlaceholderColor = lightPalette.imagePlaceholderColor;
	private imageBorderColor = lightPalette.imageBorderColor;

	private forwardNodes = new Set<NodeObject>();
	private forwardLinks = new Set<LinkObject>();

	private reverseNodes = new Set<NodeObject>();
	private reverseLinks = new Set<LinkObject>();

	private animationFrameRequestId: number | undefined;

	private readonly canvas: Canvas;
	private readonly shadowCanvas: Canvas;
	private readonly ctx: CanvasContext;
	private readonly shadowCtx: CanvasContext;

	private needsRedraw = false;

	private autoPauseRedraw = true;

	private isZoomDragging = false;
	private isPointerDragging = false;
	private pointerPos: Point = {x: -1e12, y: -1e12};

	private hoverNode: NodeObject | undefined = undefined;
	private nodeLineWidth = 2;

	private pointFill = lightPalette.pointFill;
	private blockFill = lightPalette.blockFill;
	private rootNodePointFill = lightPalette.rootNodePointFill;
	private rootNodeBlockFill = lightPalette.rootNodeBlockFill;

	constructor(canvas: Canvas, visParameters: VisParameters, private readonly graphNotifier: GraphNotifier) {
		this.setVisParameters(visParameters);

		this.canvas = canvas;
		if (typeof OffscreenCanvas === 'undefined') {
			this.shadowCanvas = new HTMLCanvasElement();
			this.shadowCanvas.width = canvas.width;
			this.shadowCanvas.height = canvas.height;
		} else {
			this.shadowCanvas = new OffscreenCanvas(canvas.width, canvas.height);
		}

		this.ctx = this.canvas.getContext('2d', {alpha: false}) as CanvasContext;
		this.shadowCtx = this.shadowCanvas.getContext('2d', {willReadFrequently: true, alpha: false})! as CanvasContext;

		this.animate();
	}

	public onZoomTransform(t: ZoomSettings) {
		this.isZoomDragging = true;
		this.zoomTransform = t;

		for (const ctx of [this.ctx, this.shadowCtx]) {
			ctx.setTransform(this.devicePixelRatio, 0, 0, this.devicePixelRatio, 0, 0);
			ctx.translate(t.x, t.y);
			ctx.scale(t.k, t.k);
		}

		this.needsRedraw = true;
	}

	public onZoomTransformEnd() {
		this.isZoomDragging = false;
	}

	public onLayoutComplete(x: number, y: number, width: number, height: number) {
		// Only ever reached on the success path (a failed layout calls onLayoutError instead, which
		// sets 'error' and never onLayoutComplete afterward) — safe to unconditionally clear a
		// 'loading' state set by setLayoutOptions for a layout switch that's now finished.
		this.graphNotifier.setState('ok');
		this.notifyLabelsHidden();
		this.graphNotifier.onLayoutComplete(x, y, width, height);
	}

	public onLayoutError(message: string) {
		this.layoutErrorPending = true;
		this.graphNotifier.setError(message);
		this.graphNotifier.setState('error');
	}

	// The force-directed layout keeps ticking (and moving nodes) for up to 15s after load
	// (see ForceEngine's cooldownTime), so `lastBounds` — captured once right after the initial
	// warmup ticks in onLayoutComplete — goes stale and can crop the export. Recomputing the
	// bounds from the nodes' current positions at export time keeps it correct for both layouts.
	private computeExportBounds(
		isPointShape: boolean,
		showLabel: (node: NodeObject) => boolean,
		nodes: Iterable<NodeObject> = this.graphData.nodes,
	): GraphExportBounds {
		const padding = 10;
		let minX = Number.POSITIVE_INFINITY;
		let minY = Number.POSITIVE_INFINITY;
		let maxX = Number.NEGATIVE_INFINITY;
		let maxY = Number.NEGATIVE_INFINITY;

		for (const node of nodes) {
			const x = node.x!;
			const y = node.y!;

			if (isPointShape) {
				const withLabel = showLabel(node);
				const labelWidth = withLabel ? this.pointOffset + node.textWidth : 0;
				const halfTextHeight = withLabel ? node.textHeight / 2 : 0;
				minX = Math.min(minX, x - node.radius);
				maxX = Math.max(maxX, x + node.radius + labelWidth);
				minY = Math.min(minY, y - Math.max(node.radius, halfTextHeight));
				maxY = Math.max(maxY, y + Math.max(node.radius, halfTextHeight));
			} else {
				minX = Math.min(minX, x);
				maxX = Math.max(maxX, x + node.textWidth + 10);
				minY = Math.min(minY, y);
				maxY = Math.max(maxY, y + node.textHeight + 10);
			}
		}

		if (!Number.isFinite(minX)) {
			return {x: 0, y: 0, width: 100, height: 100};
		}

		return {
			x: minX - padding,
			y: minY - padding,
			width: (maxX - minX) + (2 * padding),
			height: (maxY - minY) + (2 * padding),
		};
	}

	// Whether the graph's own labels are hidden on screen: always on large force-directed graphs
	// (see paintCanvas), otherwise when the "show labels" toggle is off. Hierarchical (block)
	// layouts always show labels — the text is the node itself.
	private get labelsHidden() {
		const isPoint = this.graphData.nodes[0]?.shape === 'point';
		return isPoint && (this.graphData.isLargeGraph || !this.showLabels);
	}

	private isHighlighted(node: NodeObject) {
		return this.highlightedNodes.has(node.id) || this.forwardNodes.has(node) || this.reverseNodes.has(node);
	}

	private notifyLabelsHidden() {
		this.graphNotifier.setLabelsHidden(this.labelsHidden);
	}

	public setHighlightLabels(show: boolean) {
		this.showHighlightLabels = show;
		this.needsRedraw = true;
	}

	public exportGraph(requestId: string, options: GraphExportOptions) {
		const isPointShape = this.graphData.nodes[0]?.shape === 'point';
		const rootNode = this.graphData.rootNode;
		const withHighlights = options.includeHighlights && this.highlightedNodes.size > 0;
		const refined = this.refinedStyle;
		// Large force-directed graphs export without labels, same as on screen: thousands of
		// overlapping labels make the file unreadable and huge. Highlighted nodes can still get theirs.
		const labelsHidden = this.labelsHidden;
		const showLabel = (node: NodeObject) => !labelsHidden
			|| (withHighlights && options.highlightLabels && this.isHighlighted(node));

		// An isolated-connections view only shows (and lays out) its own subset — export that.
		let nodes: NodeObject[] = this.focusedNodes ? [...this.focusedNodes] : this.graphData.nodes;
		let links: LinkObject[] = this.focusedLinks ? [...this.focusedLinks] : this.graphData.viewLinks;
		let bounds: GraphExportBounds;

		if (options.area === 'visible') {
			const view = this.getVisibleBounds(0);
			bounds = {x: view.minX, y: view.minY, width: view.maxX - view.minX, height: view.maxY - view.minY};
			// Anything whose box touches the viewport — the SVG viewBox clips the rest, and leaving
			// out what's entirely off-screen keeps a zoomed-in export of a huge graph small.
			const margin = 50;
			const inView = (x: number, y: number) => x >= view.minX - margin && x <= view.maxX + margin && y >= view.minY - margin && y <= view.maxY + margin;
			nodes = nodes.filter(node => inView(node.x!, node.y!)
				|| (!isPointShape && node.x! <= view.maxX && node.x! + node.textWidth + 10 >= view.minX && node.y! <= view.maxY && node.y! + node.textHeight + 10 >= view.minY)
				|| (isPointShape && showLabel(node) && node.x! <= view.maxX && node.x! + node.radius + node.textWidth >= view.minX && Math.abs(node.y! - ((view.minY + view.maxY) / 2)) <= ((view.maxY - view.minY) / 2) + node.textHeight));
			links = links.filter(link => {
				const xs = link.sections ? link.sections.map(p => p[0]) : [link.source.x!, link.target.x!];
				const ys = link.sections ? link.sections.map(p => p[1]) : [link.source.y!, link.target.y!];
				return Math.min(...xs) <= view.maxX && Math.max(...xs) >= view.minX && Math.min(...ys) <= view.maxY && Math.max(...ys) >= view.minY;
			});
		} else {
			bounds = this.computeExportBounds(isPointShape, showLabel, nodes);
		}

		const payload: GraphExportPayload = {
			bounds,
			isPointShape,
			shortcutsColor: this.effectiveShortcutsColor(refined ? lightPalette.refinedLinksColor : lightPalette.linksColor),
			shortcutsWidth: this.shortcutsWidth,
			refined,
			nodes: nodes.map(node => ({
				x: node.x!,
				y: node.y!,
				radius: node.radius,
				textWidth: node.textWidth,
				textHeight: node.textHeight,
				label: node.label,
				showLabel: showLabel(node),
				isRoot: node === rootNode,
				...(!isPointShape && this.blockExportGeometry(node)),
				...(withHighlights && {
					highlightForward: this.forwardNodes.has(node),
					highlightReverse: this.reverseNodes.has(node),
					isHighlightSource: this.highlightedNodes.has(node.id),
				}),
			})),
			links: links.map(link => ({
				sections: link.sections,
				source: {x: link.source.x!, y: link.source.y!, radius: link.source.radius},
				target: {x: link.target.x!, y: link.target.y!, radius: link.target.radius},
				isShortcut: link.isShortcut,
				...(withHighlights && {
					highlightForward: this.forwardLinks.has(link),
					highlightReverse: this.reverseLinks.has(link),
				}),
			})),
		};

		this.graphNotifier.onGraphExportReady(requestId, payload);
	}

	// Absolute positions of a block node's label, detail lines and image slot, so the
	// export doesn't need to know the style geometry (see node-shape.ts).
	private blockExportGeometry(node: NodeObject) {
		const x = node.x!;
		const y = node.y!;
		const textX = x + textOffsetX(node);
		const {dx, dy} = imageSlotOffset(node);
		return {
			textX,
			labelY: y + labelOffsetY(node),
			details: node.details?.map((text, index) => ({text, y: y + detailOffsetY(node, index)})),
			imageSlot: hasImageSlot(node) ? {x: x + dx, y: y + dy, width: imageSlotWidth, height: imageSlotHeight} : undefined,
			image: node.image?.dataUrl ? {dataUrl: node.image.dataUrl, cropped: node.image.cropped} : undefined,
		};
	}

	// Same per-node box math as computeExportBounds, but for a single node plus a fixed margin —
	// used by the "zoom to root"/search-result navigation controls to frame one node with enough
	// surrounding context to be readable, rather than zooming in tight on just its own box.
	private computeNodeZoomBounds(node: NodeObject): GraphExportBounds {
		const margin = 250;
		const isPointShape = node.shape === 'point';
		let minX: number;
		let maxX: number;
		let minY: number;
		let maxY: number;

		if (isPointShape) {
			const labelWidth = this.showLabels ? this.pointOffset + node.textWidth : 0;
			const halfTextHeight = this.showLabels ? node.textHeight / 2 : 0;
			minX = node.x! - node.radius;
			maxX = node.x! + node.radius + labelWidth;
			minY = node.y! - Math.max(node.radius, halfTextHeight);
			maxY = node.y! + Math.max(node.radius, halfTextHeight);
		} else {
			minX = node.x!;
			maxX = node.x! + node.textWidth + 10;
			minY = node.y!;
			maxY = node.y! + node.textHeight + 10;
		}

		return {
			x: minX - margin,
			y: minY - margin,
			width: (maxX - minX) + (2 * margin),
			height: (maxY - minY) + (2 * margin),
		};
	}

	public zoomToFit() {
		const isPointShape = this.graphData.nodes[0]?.shape === 'point';
		const showLabels = !isPointShape || this.showLabels;
		const bounds = this.computeExportBounds(isPointShape, () => showLabels);
		this.graphNotifier.zoomToBounds(bounds.x, bounds.y, bounds.width, bounds.height);
	}

	public zoomToRoot() {
		const rootNode = this.graphData.rootNode;
		if (!rootNode) {
			return;
		}

		const bounds = this.computeNodeZoomBounds(rootNode);
		this.graphNotifier.zoomToBounds(bounds.x, bounds.y, bounds.width, bounds.height);
	}

	public zoomToNode(nodeId: string) {
		const node = this.graphData.nodesMap.get(nodeId);
		if (!node) {
			return;
		}

		const bounds = this.computeNodeZoomBounds(node);
		this.graphNotifier.zoomToBounds(bounds.x, bounds.y, bounds.width, bounds.height);
	}

	public searchNodes(query: string) {
		const trimmed = query.trim().toLowerCase();
		if (!trimmed) {
			this.graphNotifier.setSearchResults([]);
			return;
		}

		const maxResults = 50;
		const results: SearchResult[] = [];
		for (const node of this.graphData.nodes) {
			if (node.label.toLowerCase().includes(trimmed) || node.id.toLowerCase().includes(trimmed)) {
				results.push({id: node.id, label: node.label});
				if (results.length >= maxResults) {
					break;
				}
			}
		}

		this.graphNotifier.setSearchResults(results);
	}

	public setVisParameters(visParameters: VisParameters) {
		this.setLayoutOptions(visParameters.graphDirection);

		this.shortcutsMode = visParameters.shortcutsMode;
		this.shortcutsWidth = visParameters.shortcutsWidth;
		this.shortcutsColor = visParameters.shortcutsColor;
		this.showLabels = visParameters.showLabels;
		this.notifyLabelsHidden();

		this.needsRedraw = true;
	}

	public setTheme(theme: 'light' | 'dark') {
		const palette = theme === 'dark' ? darkPalette : lightPalette;
		Object.assign(this, palette);
		this.needsRedraw = true;
	}

	public requestRedraw() {
		this.needsRedraw = true;
	}

	public async load(query: string, rootNode: string | undefined, details?: NodeDetailsConfig) {
		this.abort();
		this.imagesAbortController?.abort();
		this.imagesAbortController = undefined;
		this.shortcutAbortController?.abort();
		this.shortcutAbortController = undefined;
		this.highlightedNodes.clear();
		this.rootDistances = undefined;
		this.updateHighlightSets();
		this.graphNotifier.setHighlights([]);
		this.graphNotifier.setHasGraph(false);
		this.layoutErrorPending = false;
		this.focusedNodes = undefined;
		this.focusedLinks = undefined;
		this.graphNotifier.setIsolatedConnectionsInfo(undefined);

		this.graphNotifier.setState('loading');
		this.graphNotifier.setShortcutStatus({skipped: false, largeGraph: false});

		this.abortController = new AbortController();
		try {
			await this.graphData.loadFromSparql(
				query,
				rootNode,
				this.abortController.signal,
			);
			await this.loadDetails(details, this.abortController.signal);
			this.clearCanvas(this.ctx, this.backgroundColor);
			this.clearCanvas(this.shadowCtx);
			this.engine.setGraphData(this.graphData);
			// setGraphData() can synchronously call onLayoutError (e.g. ElkEngine refusing a graph
			// that's too large) — don't clobber that with 'ok' if it just happened.
			if (!this.layoutErrorPending) {
				this.graphNotifier.setState('ok');
				this.graphNotifier.setShortcutStatus(this.getShortcutStatus());
				this.graphNotifier.setHasGraph(this.graphData.nodes.length > 0);
				this.notifyLabelsHidden();
				this.startImageLoading();
			}
		} catch (error_: unknown) {
			if ((error_ as Error).name !== 'AbortError') {
				this.graphNotifier.setError((error_ as Error).message);
				this.graphNotifier.setState('error');
			}
		} finally {
			this.abortController = undefined;
		}
	}

	// Node details (extra property lines + image) are skipped for large graphs: tens of thousands of
	// lookups would take long, and the boxes would make the huge layout even bigger. A failure here
	// never fails the graph itself — it just shows without details.
	private async loadDetails(details: NodeDetailsConfig | undefined, signal: AbortSignal) {
		if (!details || (details.properties.length === 0 && !details.imageProperty) || this.graphData.isLargeGraph) {
			return;
		}

		try {
			await loadNodeDetails(this.graphData.nodes, details, (text, font) => this.graphData.measurer.getTextWidthWithFont(text, font), signal);
		} catch (error: unknown) {
			if ((error as Error).name === 'AbortError') {
				throw error;
			}

			console.warn('Could not load node details', error);
		}
	}

	private startImageLoading() {
		if (!this.graphData.nodes.some(node => node.imageUrl)) {
			return;
		}

		const controller = new AbortController();
		this.imagesAbortController = controller;
		void loadNodeImages(this.graphData.nodes, () => {
			this.needsRedraw = true;
		}, controller.signal);
	}

	public async computeShortcuts() {
		this.shortcutAbortController?.abort();
		const abortController = new AbortController();
		this.shortcutAbortController = abortController;

		await this.graphData.computeShortcuts(
			(processed, total) => {
				if (abortController.signal.aborted) {
					return;
				}

				this.graphNotifier.setShortcutStatus({
					...this.getShortcutStatus(),
					progress: processed < total ? {processed, total} : undefined,
				});
				this.needsRedraw = true;
			},
			abortController.signal,
		);

		if (abortController.signal.aborted) {
			return;
		}

		this.shortcutAbortController = undefined;
		this.graphNotifier.setShortcutStatus(this.getShortcutStatus());
		// Shortcut flags feed into getConnectedNodes and the root distances — keep highlights in sync.
		this.rootDistances = undefined;
		this.onHighlightsChanged();
		this.needsRedraw = true;
	}

	private getShortcutStatus() {
		return {skipped: this.graphData.shortcutDetectionSkipped, largeGraph: this.graphData.isLargeGraph};
	}

	public toggleHighlight(nodeId: string) {
		if (this.highlightedNodes.has(nodeId)) {
			this.removeHighlight(nodeId);
			return;
		}

		const node = this.graphData.nodesMap.get(nodeId);
		if (!node) {
			return;
		}

		this.highlightedNodes.set(nodeId, node);
		this.onHighlightsChanged();
	}

	public removeHighlight(nodeId: string) {
		if (this.highlightedNodes.delete(nodeId)) {
			this.onHighlightsChanged();
		}
	}

	public clearHighlights() {
		if (this.highlightedNodes.size > 0) {
			this.highlightedNodes.clear();
			this.onHighlightsChanged();
		}
	}

	private onHighlightsChanged() {
		this.updateHighlightSets();
		const rootNode = this.graphData.rootNode;
		const distances = this.highlightedNodes.size > 0 ? this.getRootDistances() : undefined;
		const highlights: HighlightInfo[] = [...this.highlightedNodes.values()].map(node => {
			const distance = distances?.get(node);
			return {
				id: node.id,
				label: node.label,
				forwardCount: this.graphData.getConnectedNodes(node, 'forward').childrenNodes.size,
				reverseCount: this.graphData.getConnectedNodes(node, 'reverse').childrenNodes.size,
				nodesToRoot: distance === undefined || distance === 0 ? undefined : distance - 1,
				isRoot: node === rootNode,
			};
		});
		this.graphNotifier.setHighlights(highlights);
	}

	// Breadth-first search from the root ignoring link direction, so it works for forward,
	// reverse and bidirectional graphs alike. Shortcut links (A→C next to A→B→C) are skipped —
	// otherwise they'd hide the intermediate nodes the count is meant to show.
	private getRootDistances() {
		if (this.rootDistances) {
			return this.rootDistances;
		}

		const distances = new Map<NodeObject, number>();
		const rootNode = this.graphData.rootNode;
		if (rootNode) {
			distances.set(rootNode, 0);
			let frontier: NodeObject[] = [rootNode];
			while (frontier.length > 0) {
				const next: NodeObject[] = [];
				for (const node of frontier) {
					const distance = distances.get(node)! + 1;
					for (const link of node.edgesOut) {
						if (!link.isShortcut && !distances.has(link.target)) {
							distances.set(link.target, distance);
							next.push(link.target);
						}
					}

					for (const link of node.edgesIn) {
						if (!link.isShortcut && !distances.has(link.source)) {
							distances.set(link.source, distance);
							next.push(link.source);
						}
					}
				}

				frontier = next;
			}
		}

		this.rootDistances = distances;
		return distances;
	}

	// Rebuilds the drawn forward/reverse sets: the union over all pinned highlights if there are
	// any, otherwise the hover preview (small graphs only — see onNodeHover), otherwise nothing.
	// A union rather than drawing each highlight separately, because the highlight colors are
	// translucent and overlapping highlights would otherwise stack into darker patches.
	private updateHighlightSets() {
		this.forwardNodes = new Set();
		this.forwardLinks = new Set();
		this.reverseNodes = new Set();
		this.reverseLinks = new Set();

		const sources = this.highlightedNodes.size > 0
			? this.highlightedNodes.values()
			: (this.hoverNode && !this.graphData.isLargeGraph ? [this.hoverNode] : []);

		for (const node of sources) {
			const forward = this.graphData.getConnectedNodes(node, 'forward');
			const reverse = this.graphData.getConnectedNodes(node, 'reverse');
			for (const n of forward.childrenNodes) {
				this.forwardNodes.add(n);
			}

			for (const l of forward.childrenLinks) {
				this.forwardLinks.add(l);
			}

			for (const n of reverse.childrenNodes) {
				this.reverseNodes.add(n);
			}

			for (const l of reverse.childrenLinks) {
				this.reverseLinks.add(l);
			}
		}

		this.needsRedraw = true;
	}

	// Shows exactly what "Highlight connections" highlights (everything reachable forward and
	// reverse from one node) as its own small, clean tree — for a huge, densely-branching graph,
	// drawing everything else is both slow and beside the point once you've picked a specific node
	// to trace. The full graph's data and positions are never discarded, so switching back is just
	// re-running the (already fast, O(V+E)) layout again rather than restoring a cache.
	public setIsolatedConnections(nodeId: string | undefined) {
		if (nodeId === undefined) {
			this.clearIsolatedConnections();
			this.engine.setGraphData(this.graphData);
			this.needsRedraw = true;
			return;
		}

		const targetNode = this.graphData.nodesMap.get(nodeId);
		if (!targetNode) {
			return;
		}

		// Only reachable on the large-graph hierarchical layout (canIsolateConnections), so the
		// engine is always an ElkEngine here — its direction is the one the isolated tree follows.
		const direction = this.engine instanceof ElkEngine ? this.engine.graphLayout : 'down';
		const {childrenNodes: forwardNodes, childrenLinks: forwardLinks} = this.graphData.getConnectedNodes(targetNode, 'forward');
		const {childrenNodes: reverseNodes, childrenLinks: reverseLinks} = this.graphData.getConnectedNodes(targetNode, 'reverse');

		const bounds = layoutConnectedSubgraph(targetNode, forwardLinks, reverseLinks, direction);

		this.focusedNodes = new Set([targetNode, ...forwardNodes, ...reverseNodes]);
		this.focusedLinks = new Set([...forwardLinks, ...reverseLinks]);
		this.graphNotifier.setIsolatedConnectionsInfo({
			id: targetNode.id,
			label: targetNode.label,
			url: targetNode.url,
			forwardCount: forwardNodes.size,
			reverseCount: reverseNodes.size,
		});
		this.graphNotifier.onLayoutComplete(bounds.x, bounds.y, bounds.width, bounds.height);
		this.needsRedraw = true;
	}

	// Drops the isolated view without re-running the layout — for callers that are about to lay
	// out the full graph anyway (layout switch, shortcut reload). Keeping the focus across those
	// would show the isolated subset scattered at its positions in the new full layout.
	private clearIsolatedConnections() {
		if (!this.focusedNodes) {
			return;
		}

		this.focusedNodes = undefined;
		this.focusedLinks = undefined;
		this.graphNotifier.setIsolatedConnectionsInfo(undefined);
	}

	public setPointerPos(point: Point) {
		this.pointerPos = point;
	}

	public onDragStart(nodeId: string, active: number) {
		const node = this.graphData.nodesMap.get(nodeId)! as DragObject;
		node.__initialDragPos = {x: node.x, y: node.y, fx: node.fx, fy: node.fy};

		// Keep engine running at low intensity throughout drag
		if (!active) {
			node.fx = node.x;
			node.fy = node.y; // Fix points
		}
	}

	public onDrag(nodeId: string, dragPos: Point) {
		this.isPointerDragging = true;

		const node = this.graphData.nodesMap.get(nodeId)! as DragObject;
		node.x = dragPos.x;
		node.fx = dragPos.x;
		node.y = dragPos.y;
		node.fy = dragPos.y;

		this.engine.onDrag?.();
		this.needsRedraw = true;
	}

	public onDragEnd(nodeId: string) {
		this.isPointerDragging = false;

		const node = this.graphData.nodesMap.get(nodeId)! as DragObject;

		const initPos = node.__initialDragPos!;
		if (initPos.fx === undefined) {
			node.fx = undefined;
		}

		if (initPos.fy === undefined) {
			node.fy = undefined;
		}

		delete (node.__initialDragPos);

		this.engine.onDragEnd?.();
	}

	// eslint-disable-next-line @typescript-eslint/no-empty-function
	public onPointerDown() {}

	public onPointerUp(button: number) {
		if (this.isPointerDragging || this.isZoomDragging) {
			this.isPointerDragging = false;
			return; // Don't trigger click events after pointer drag (pan / node drag functionality)
		}

		requestAnimationFrame(() => { // Trigger click events asynchronously, to allow hoverObj to be set (on frame)
			if (button === 0 && this.hoverObject?.type === 'Node') {
				const node = this.hoverObject.object;
				this.graphNotifier.onNodeContextMenu({
					nodeId: node.id,
					url: node.url,
					label: node.label,
					pos: this.pointerPos,
					canIsolateConnections: this.graphData.treeParent !== undefined,
				});
			}
		});
	}

	public adjustCanvasSize(width: number, height: number, devicePixelRatio: number) {
		this.devicePixelRatio = devicePixelRatio;
		let curWidth = this.canvas.width;
		let curHeight = this.canvas.height;
		if (curWidth === 300 && curHeight === 150) {
			curWidth = 0;
			curHeight = 0;
		}

		// Resize canvases
		for (const canvas of [this.canvas, this.shadowCanvas]) {
			// Memory size (scaled to avoid blurriness)
			canvas.width = width * devicePixelRatio;
			canvas.height = height * devicePixelRatio;

			// Normalize coordinate system to use css pixels (on init only)
			if (!curWidth && !curHeight) {
				this.ctx.scale(devicePixelRatio, devicePixelRatio);
			}
		}

		this.needsRedraw = true;
	}

	public pauseAnimation() {
		if (this.animationFrameRequestId) {
			window.cancelAnimationFrame(this.animationFrameRequestId);
			this.animationFrameRequestId = undefined;
		}
	}

	public resumeAnimation() {
		if (!this.animationFrameRequestId) {
			this.animate();
		}
	}

	public destroy() {
		this.abort();
		this.imagesAbortController?.abort();
		this.pauseAnimation();
	}

	private clearCanvas(ctx: CanvasContext, color = '#000000') {
		ctx.save();
		ctx.setTransform(this.devicePixelRatio, 0, 0, this.devicePixelRatio, 0, 0);
		if (color === '#000000') {
			ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
		} else {
			ctx.fillStyle = color;
			ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
		}

		ctx.restore(); // Restore transforms
	}

	private abort() {
		if (this.abortController) {
			this.abortController.abort();
			this.abortController = undefined;
			this.graphNotifier.setState('ok');
		}
	}

	private onLinkHover?(link: LinkObject | undefined, previousLink: LinkObject | undefined): void;
	private onNodeHover(node: NodeObject | undefined, previousNode: NodeObject | undefined) {
		this.hoverNode = node ?? undefined;
		// Small graphs preview a node's connections on hover — but only while nothing is pinned,
		// so the hover preview never muddles which connections belong to the actual highlights.
		// Large graphs skip the preview: the traversal is too costly to run on every hover change.
		if (!this.graphData.isLargeGraph && this.highlightedNodes.size === 0) {
			this.updateHighlightSets();
		}

		this.needsRedraw = true;
	}

	// eslint-disable-next-line complexity
	// Large graphs keep every node/link positioned at all times, but only bother drawing (and, for
	// hierarchical layouts, label-rendering) whatever actually falls in the current viewport — with
	// a tree of tens of thousands of labeled boxes, redrawing the entire graph on every pan/zoom
	// frame is what makes panning feel sluggish, and almost none of it is ever on screen at once.
	// A world-space margin around the viewport avoids nodes visibly popping in/out right at the edge.
	private getVisibleBounds(margin = 200) {
		const cssWidth = this.canvas.width / this.devicePixelRatio;
		const cssHeight = this.canvas.height / this.devicePixelRatio;
		const {x: tx, y: ty, k} = this.zoomTransform;
		return {
			minX: (-tx / k) - margin,
			maxX: ((cssWidth - tx) / k) + margin,
			minY: (-ty / k) - margin,
			maxY: ((cssHeight - ty) / k) + margin,
		};
	}

	private isNodeInBounds(node: NodeObject, bounds: {minX: number; maxX: number; minY: number; maxY: number}) {
		return node.x! >= bounds.minX && node.x! <= bounds.maxX && node.y! >= bounds.minY && node.y! <= bounds.maxY;
	}

	// Regular graphs use the refined style (rounded boxes, hairlines, lighter links — see
	// node-shape.ts); large graphs keep the original compact style, which is cheaper to draw.
	private get refinedStyle() {
		return !this.graphData.isLargeGraph;
	}

	// The default shortcut color is the light theme's link color — it means "same as the other
	// links", so it follows whatever link color the current style and theme use.
	private effectiveShortcutsColor(linksColor: string) {
		return this.shortcutsColor.toLowerCase() === defaultShortcutsColor ? linksColor : this.shortcutsColor;
	}

	// eslint-disable-next-line complexity
	private paintCanvas() {
		const ctx = this.ctx;
		const isPoint = this.graphData.nodes[0]?.shape === 'point';
		const refined = this.refinedStyle;
		const cornerRadius = refined ? blockCornerRadius : 0;

		// Isolated connections (see setIsolatedConnections) always win over viewport culling — it's
		// already a small, deliberately chosen set, and should stay visible regardless of where the
		// view has been panned to since focusing.
		const bounds = (!this.focusedNodes && this.graphData.isLargeGraph) ? this.getVisibleBounds() : undefined;
		const visibleNodes = (this.focusedNodes ?? (bounds ? this.graphData.nodes.filter(node => this.isNodeInBounds(node, bounds)) : this.graphData.nodes)) as Iterable<DrawNode>;

		// Draw links
		const linksColor = refined ? this.refinedLinksColor : this.linksColor;
		const shortcutsColor = this.effectiveShortcutsColor(linksColor);
		const links = this.focusedLinks ?? (bounds
			? this.graphData.viewLinks.filter(link => this.isNodeInBounds(link.source, bounds) || this.isNodeInBounds(link.target, bounds))
			: this.graphData.viewLinks);
		if (shortcutsColor === linksColor && this.shortcutsWidth === this.linksWidth) {
			ctx.strokeStyle = linksColor;
			ctx.lineWidth = this.linksWidth;
			drawLinks(links, ctx);
		} else {
			ctx.strokeStyle = linksColor;
			ctx.lineWidth = this.linksWidth;
			drawLinks(links, ctx, x => !x.isShortcut);

			if (this.shortcutsWidth !== 0) {
				ctx.strokeStyle = shortcutsColor;
				ctx.lineWidth = this.shortcutsWidth;
				drawLinks(links, ctx, x => x.isShortcut);
			}
		}

		if (this.forwardLinks.size > 0) {
			ctx.strokeStyle = this.forwardHighlightColor;
			ctx.lineWidth = this.highlightLinksWidth;
			drawLinks(this.forwardLinks, ctx);
		}

		if (this.reverseLinks.size > 0) {
			ctx.strokeStyle = this.reverseHighlightColor;
			ctx.lineWidth = this.highlightLinksWidth;
			drawLinks(this.reverseLinks, ctx);
		}

		// Draw arrows — skipped on large force-directed graphs: at hairball density they're
		// indistinguishable dots anyway, and the per-link trigonometry is one of the more expensive
		// parts of a redraw. Large hierarchical (block-shape) layouts keep arrows — they're static,
		// far less dense per screen area, and the direction cue is worth keeping in a tree view.
		if (!(this.graphData.isLargeGraph && isPoint)) {
			const arrowsSizeBase = arrowSizeBase(isPoint, refined);
			const arrowsSize = arrowsSizeBase * Math.sqrt(this.linksWidth);
			const shortcutsArrowsSize = arrowsSizeBase * Math.sqrt(this.shortcutsWidth);

			if (shortcutsColor === linksColor && this.shortcutsWidth === this.linksWidth) {
				const arrowsFilter = this.shortcutsWidth === 0 ? ((link: LinkObject) => !link.isShortcut) : undefined;
				ctx.fillStyle = linksColor;
				drawArrows(links, arrowsSize, ctx, arrowsFilter);
			} else {
				ctx.fillStyle = linksColor;
				drawArrows(links, arrowsSize, ctx, link => !link.isShortcut);

				if (this.shortcutsWidth !== 0) {
					ctx.fillStyle = shortcutsColor;
					drawArrows(links, shortcutsArrowsSize, ctx, link => link.isShortcut);
				}
			}
		}

		// Draw nodes
		const rootNode = this.graphData.rootNode as DrawNode;
		if (refined) {
			// Points: solid dot with a thin ring in the background color, which separates it cleanly
			// from the links underneath. Blocks: light fill, 1px mid-tone hairline, small radius.
			ctx.fillStyle = isPoint ? this.refinedPointFill : this.refinedBlockFill;
			ctx.strokeStyle = isPoint ? this.backgroundColor : this.refinedBlockStroke;
			ctx.lineWidth = isPoint ? 1.5 : 1;
			drawNodes(visibleNodes, ctx, cornerRadius, true);

			if (rootNode) {
				ctx.fillStyle = isPoint ? this.rootNodePointFill : this.refinedRootBlockFill;
				ctx.strokeStyle = isPoint ? this.backgroundColor : this.rootStrokeColor;
				ctx.lineWidth = 1.5;
				drawNodes([rootNode], ctx, cornerRadius, true);
			}
		} else {
			ctx.strokeStyle = this.nodeStrokeColor;
			ctx.lineWidth = this.nodeLineWidth;
			ctx.fillStyle = isPoint ? this.pointFill : this.blockFill;
			drawNodes(visibleNodes, ctx);

			if (rootNode) {
				ctx.strokeStyle = this.nodeStrokeColor;
				ctx.lineWidth = this.nodeLineWidth;
				ctx.fillStyle = isPoint ? this.rootNodePointFill : this.rootNodeBlockFill;
				drawNodes([rootNode], ctx);
			}
		}

		if (this.forwardNodes.size > 0) {
			ctx.fillStyle = this.forwardHighlightColor;
			ctx.lineWidth = 5;
			ctx.strokeStyle = this.forwardHighlightColor;
			drawNodes(this.forwardNodes as Iterable<DrawNode>, ctx, cornerRadius);
		}

		if (this.reverseNodes.size > 0) {
			ctx.fillStyle = this.reverseHighlightColor;
			ctx.lineWidth = 5;
			ctx.strokeStyle = this.reverseHighlightColor;
			drawNodes(this.reverseNodes as Iterable<DrawNode>, ctx, cornerRadius);
		}

		if (this.highlightedNodes.size > 0) {
			ctx.lineWidth = refined ? 2 : 3;
			ctx.strokeStyle = this.highlightSourceColor;
			strokeNodes(this.highlightedNodes.values() as Iterable<DrawNode>, ctx, cornerRadius);
		}

		if (this.hoverNode) {
			if (refined) {
				// A darker outline instead of a translucent overlay — precise, no glow.
				ctx.strokeStyle = this.refinedHoverStroke;
				ctx.lineWidth = isPoint ? 2 : 1.5;
				strokeNodes([this.hoverNode as DrawNode], ctx, cornerRadius);
			} else {
				ctx.strokeStyle = this.hoverStrokeColor;
				ctx.lineWidth = 5;
				ctx.fillStyle = this.hoverFillColor;
				drawNodes([this.hoverNode as DrawNode], ctx);
			}
		}

		if (!isPoint) {
			this.paintBlockExtras(visibleNodes, refined);
		}

		// The "show labels" toggle only applies to the force-directed (point-shape) layout —
		// hierarchical (block-shape) layouts always show labels, since the text is the node itself.
		// Large force-directed graphs skip labels regardless of the setting: tens of thousands of
		// overlapping strokeText/fillText calls in a hairball are both unreadable and the single
		// biggest per-frame redraw cost. Large hierarchical layouts keep labels — the box *is* the
		// label there, and unlike the hairball the tree layout is static, not continuously animated.
		if (!(this.graphData.isLargeGraph && isPoint) && (!isPoint || this.showLabels)) {
			ctx.beginPath();
			ctx.font = refined ? refinedLabelFont : compactLabelFont;
			ctx.textAlign = 'left';
			ctx.textBaseline = isPoint ? 'middle' : 'hanging';
			ctx.lineWidth = refined ? 2 : 1;
			ctx.lineJoin = 'round';
			ctx.strokeStyle = this.textStrokeColor;
			ctx.fillStyle = this.textFillColor;

			for (const node of visibleNodes) {
				const x = isPoint ? node.x + node.radius + this.pointOffset + (refined ? 2 : 0) : node.x + textOffsetX(node);
				const y = isPoint ? node.y : node.y + labelOffsetY(node);
				if (isPoint) {
					ctx.strokeText(node.label, x, y);
				}

				ctx.fillText(node.label, x, y);
			}

			if (!isPoint) {
				ctx.font = detailFont;
				ctx.fillStyle = this.detailTextColor;
				for (const node of visibleNodes) {
					if (!node.details) {
						continue;
					}

					const x = node.x + textOffsetX(node);
					for (const [index, line] of node.details.entries()) {
						ctx.fillText(line, x, node.y + detailOffsetY(node, index));
					}
				}
			}
		} else if (this.showHighlightLabels && this.highlightedNodes.size > 0 && this.labelsHidden) {
			// Labels are hidden for this graph, but the user asked to see them for highlighted nodes.
			// Node sets come from the same viewport culling as everything else on large graphs.
			const highlighted = new Set<NodeObject>([...this.highlightedNodes.values(), ...this.forwardNodes, ...this.reverseNodes]);
			ctx.beginPath();
			ctx.font = refined ? refinedLabelFont : compactLabelFont;
			ctx.textAlign = 'left';
			ctx.textBaseline = 'middle';
			ctx.lineWidth = 3;
			ctx.lineJoin = 'round';
			ctx.strokeStyle = this.textStrokeColor;
			ctx.fillStyle = this.textFillColor;
			for (const node of highlighted as Set<DrawNode>) {
				if (bounds && !this.isNodeInBounds(node, bounds)) {
					continue;
				}

				const x = node.x + node.radius + this.pointOffset + (refined ? 2 : 0);
				ctx.strokeText(node.label, x, node.y);
				ctx.fillText(node.label, x, node.y);
			}
		}
	}

	// Image slots of block nodes (refined-only in practice: images are never loaded for large graphs).
	private paintBlockExtras(nodes: Iterable<DrawNode>, refined: boolean) {
		const ctx = this.ctx;

		const radius = refined ? imageCornerRadius : 0;
		for (const node of nodes) {
			if (!hasImageSlot(node)) {
				continue;
			}

			const {dx, dy} = imageSlotOffset(node);
			const x = node.x + dx;
			const y = node.y + dy;

			ctx.beginPath();
			pathRect(ctx, x, y, imageSlotWidth, imageSlotHeight, radius);
			if (node.image) {
				ctx.save();
				ctx.clip();
				if (node.image.cropped) {
					ctx.drawImage(node.image.bitmap, x, y, imageSlotWidth, imageSlotHeight);
				} else {
					const {sx, sy, sw, sh} = coverCrop(node.image.width, node.image.height);
					ctx.drawImage(node.image.bitmap, sx, sy, sw, sh, x, y, imageSlotWidth, imageSlotHeight);
				}

				ctx.restore();
			} else {
				// Placeholder while the image loads (or if it couldn't be loaded).
				ctx.fillStyle = this.imagePlaceholderColor;
				ctx.fill();
			}

			ctx.beginPath();
			pathRect(ctx, x + 0.5, y + 0.5, imageSlotWidth - 1, imageSlotHeight - 1, radius);
			ctx.strokeStyle = this.imageBorderColor;
			ctx.lineWidth = 1;
			ctx.stroke();
		}
	}

	private paintShadowCanvas() {
		const ctx = this.shadowCtx;

		const bounds = (!this.focusedNodes && this.graphData.isLargeGraph) ? this.getVisibleBounds() : undefined;
		const nodes = (this.focusedNodes ?? (bounds ? this.graphData.nodes.filter(node => this.isNodeInBounds(node, bounds)) : this.graphData.nodes)) as Iterable<DrawNode>;
		const isPoint = this.graphData.nodes[0]?.shape === 'point';

		// Labels are only ever actually drawn under this same condition (see paintCanvas) — a large
		// force-directed graph skips them regardless of the setting. Giving a node's shadow hit-box a
		// label-sized rectangle when nothing is drawn there creates an invisible, easily 100+px-wide
		// strip that has nothing to do with where the dot visually is. In a dense point-shape graph
		// that phantom strip can extend well into a neighboring node's circle, so hovering that
		// neighbor picks up the wrong (and, from the pointer's position, seemingly unrelated) node.
		const labelHitboxVisible = isPoint && !this.graphData.isLargeGraph && this.showLabels;

		for (const node of nodes) {
			if (isPoint) {
				const {textWidth, radius, x, y, indexColor} = node;
				ctx.fillStyle = indexColor;
				// A circle here (matching the circle actually drawn in drawNodes), not a bounding
				// square — a square's corners reach past the visible dot and, in a tightly packed
				// cluster, can overlap a neighboring node's circle, again stealing its hover/tooltip.
				ctx.beginPath();
				ctx.arc(x, y, radius, 0, 2 * Math.PI);
				ctx.fill();
				if (labelHitboxVisible) {
					ctx.fillRect(x + radius + this.pointOffset, y - 5, textWidth, 10);
				}
			} else {
				const {textWidth, textHeight, x, y, indexColor} = node;
				ctx.fillStyle = indexColor;
				ctx.fillRect(
					x - (this.nodeLineWidth / 2), y - (this.nodeLineWidth / 2),
					textWidth + 10 + this.nodeLineWidth, textHeight + 10 + this.nodeLineWidth,
				);
			}
		}
	}

	private get shortcutsMode() {
		return this.graphData.shortcutsMode;
	}

	private set shortcutsMode(shortcutsMode: ShortcutsMode) {
		if (shortcutsMode === this.graphData.shortcutsMode) {
			return;
		}

		const requiresReload = this.graphData.shortcutsMode === 'preserve' || shortcutsMode === 'preserve';
		this.graphData.shortcutsMode = shortcutsMode;
		if (requiresReload) {
			this.clearIsolatedConnections();
			this.engine.setGraphData(this.graphData, false);
		}

		// getConnectedNodes skips shortcut links in 'remove' mode — recompute what's highlighted.
		this.onHighlightsChanged();
	}

	private animate() {
		const doRedraw = !this.autoPauseRedraw || this.needsRedraw || this.engine.isEngineRunning();
		this.needsRedraw = false;

		// Update tooltip and trigger onHover events
		const object = this.isPointerDragging ? undefined : this.getObjectUnderPointer(); // Don't hover during drag
		if (object !== this.hoverObject) {
			if (!object || object.type === 'Node') {
				this.graphNotifier.setHoverNodeId(object?.object.id);
				this.graphNotifier.setTooltip(object?.object.tooltip);
			}

			const previousObject = this.hoverObject;

			if (previousObject && previousObject.type !== object?.type) {
				// Hover
				if (previousObject.type === 'Link') {
					this.onLinkHover?.(undefined, previousObject.object);
				} else {
					this.onNodeHover?.(undefined, previousObject.object);
				}
			}

			if (object) {
				// Hover in
				if (object.type === 'Link') {
					this.onLinkHover?.(object.object, previousObject?.type === 'Link' ? previousObject.object : undefined);
				} else {
					this.onNodeHover?.(object.object, previousObject?.type === 'Node' ? previousObject.object : undefined);
				}
			}

			this.hoverObject = object;
		}

		if (doRedraw) {
			this.engine.tickFrame?.();
			this.clearCanvas(this.shadowCtx);
			this.paintShadowCanvas();
			this.clearCanvas(this.ctx, this.backgroundColor);
			this.paintCanvas();
		}

		this.animationFrameRequestId = requestAnimationFrame(this.animate.bind(this));
	}

	private getObjectUnderPointer() {
		let object: SearchObject | undefined;
		const pxScale = this.devicePixelRatio;
		const px = (this.pointerPos.x > 0 && this.pointerPos.y > 0)
			? this.shadowCtx.getImageData(this.pointerPos.x * pxScale, this.pointerPos.y * pxScale, 1, 1)
			: undefined;
		if (px) {
			// Find object per pixel color
			object = this.graphData.lookup(px.data as any) ?? undefined;
		}

		return object;
	}

	private setLayoutOptions(graphLayout: GraphLayout) {
		const createLayoutEngine = graphLayout === 'none' ? () => new ForceEngine(this) : () => new ElkEngine(this, graphLayout);
		if (
			(graphLayout === 'none' && this.engine instanceof ForceEngine)
			|| (graphLayout !== 'none' && this.engine instanceof ElkEngine && this.engine.graphLayout === graphLayout)
		) {
			return;
		}

		const cls = graphLayout === 'none' ? ForceEngine : ElkEngine;
		const needsNewEngine = this.engine === undefined || !(this.engine instanceof cls);

		const runUpdate = () => {
			this.clearIsolatedConnections();
			if (needsNewEngine) {
				this.engine = createLayoutEngine();
				this.engine.setGraphData(this.graphData);
			} else if (this.engine instanceof ElkEngine && this.engine.graphLayout !== graphLayout) {
				this.engine.graphLayout = graphLayout as ElkDirection;
				this.engine.update();
			}
		};

		// The very first call (from the constructor, before any data has been loaded) always
		// creates the initial engine against an empty graph — instant either way, and showing a
		// loading spinner for it would just be a flash of UI before anything is even on screen.
		if (this.graphData.nodes.length === 0) {
			runUpdate();
			return;
		}

		// Switching layouts can be expensive on a large graph — most notably the force-directed
		// engine's warmup ticks, which run the full d3-force simulation synchronously (see
		// ForceEngine.update). Without this, the switch had no visible feedback at all: the canvas
		// just stopped responding for however long the recompute took, then jumped straight to the
		// result, which reads as a freeze-then-blank-out rather than a graph that's loading. Setting
		// 'loading' before scheduling the actual work (rather than right before it, in the same
		// tick) matters because setGraphData/update can otherwise start blocking before the state
		// change has had a chance to actually reach the screen — irrelevant when this engine runs in
		// its own worker (the common case — see graph.ts), but still correct for the no-OffscreenCanvas
		// fallback where engine and UI share a thread.
		this.graphNotifier.setState('loading');
		const token = ++this.layoutUpdateToken;
		requestAnimationFrame(() => {
			if (token !== this.layoutUpdateToken) {
				return; // Superseded by another layout switch before this one got to run.
			}

			runUpdate();
		});
	}
}

const drawLinks = (
	links: Iterable<LinkObject>,
	ctx: CanvasContext,
	filter: ((links: LinkObject) => boolean) | undefined = undefined,
) => {
	ctx.beginPath();

	for (const link of links) {
		if (filter && !filter(link)) {
			continue;
		}

		if (link.sections) {
			ctx.moveTo(link.sections[0][0], link.sections[0][1]);
			for (let i = 1; i < link.sections.length; i++) {
				ctx.lineTo(link.sections[i][0], link.sections[i][1]);
			}
		} else {
			const source = link.source;
			const target = link.target;
			ctx.moveTo(source.x!, source.y!);
			ctx.lineTo(target.x!, target.y!);
		}
	}

	ctx.stroke();
};

const drawArrows = (
	links: Iterable<LinkObject>,
	arrowLength: number,
	ctx: CanvasContext,
	filter: ((links: LinkObject) => boolean) | undefined = undefined,
) => {
	for (const link of links) {
		if (filter && !filter(link)) {
			continue;
		}

		let start: Point;
		let end: Point;
		let endR: number;

		if (link.sections) {
			const p1 = link.sections[link.sections.length - 2];
			const p2 = link.sections[link.sections.length - 1];
			start = {x: p1[0], y: p1[1]};
			end = {x: p2[0], y: p2[1]};
			endR = 0;
		} else {
			start = {x: link.source.x!, y: link.source.y!};
			end = {x: link.target.x!, y: link.target.y!};
			endR = link.target.radius;
		}

		const arrowWhRatio = 1.6;
		const arrowVlenRatio = 0.2;

		const arrowHalfWidth = arrowLength / arrowWhRatio / 2;

		const getCoordsAlongLine = (t: number) => ({
			x: (start.x * (1 - t)) + (end.x * t),
			y: (start.y * (1 - t)) + (end.y * t),
		});

		const lineLength = Math.sqrt(((end.x - start.x) ** 2) + ((end.y - start.y) ** 2));
		const posAlongLine = lineLength - endR;
		const arrowHead = getCoordsAlongLine(posAlongLine / lineLength);
		const arrowTail = getCoordsAlongLine((posAlongLine - arrowLength) / lineLength);
		const arrowTailVertex = getCoordsAlongLine((posAlongLine - (arrowLength * (1 - arrowVlenRatio))) / lineLength);
		const cos = (arrowHead.y - arrowTail.y) / arrowLength;
		const sin = -(arrowHead.x - arrowTail.x) / arrowLength;

		ctx.beginPath();
		ctx.moveTo(arrowHead.x, arrowHead.y);
		ctx.lineTo(arrowTail.x + (arrowHalfWidth * cos), arrowTail.y + (arrowHalfWidth * sin));
		ctx.lineTo(arrowTailVertex.x, arrowTailVertex.y);
		ctx.lineTo(arrowTail.x - (arrowHalfWidth * cos), arrowTail.y - (arrowHalfWidth * sin));
		ctx.fill();
	}
};

// Rounded rectangle path, falling back to a plain rect where roundRect isn't supported.
const pathRect = (ctx: CanvasContext, x: number, y: number, width: number, height: number, radius: number) => {
	if (radius > 0 && typeof ctx.roundRect === 'function') {
		ctx.roundRect(x, y, width, height, radius);
	} else {
		ctx.rect(x, y, width, height);
	}
};

const pathNodes = (nodes: Iterable<DrawNode>, ctx: CanvasContext, radius: number) => {
	ctx.beginPath();
	for (const node of nodes) {
		if (node.shape === 'block') {
			// roundRect starts its own subpath, so no moveTo needed.
			pathRect(ctx, node.x, node.y, node.textWidth + 10, node.textHeight + 10, radius);
		} else {
			ctx.moveTo(node.x + node.radius, node.y);
			ctx.arc(node.x, node.y, node.radius, 0, 2 * Math.PI);
		}
	}
};

// `fillFirst`: fill, then stroke on top — for the refined style's thin outlines, which the fill
// would otherwise half cover. The compact style keeps its original stroke-then-fill order.
const drawNodes = (nodes: Iterable<DrawNode>, ctx: CanvasContext, radius = 0, fillFirst = false) => {
	pathNodes(nodes, ctx, radius);
	if (fillFirst) {
		ctx.fill();
		ctx.stroke();
	} else {
		ctx.stroke();
		ctx.fill();
	}
};

const strokeNodes = (nodes: Iterable<DrawNode>, ctx: CanvasContext, radius = 0) => {
	pathNodes(nodes, ctx, radius);
	ctx.stroke();
};
