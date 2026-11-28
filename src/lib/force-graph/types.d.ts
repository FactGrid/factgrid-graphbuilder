
type Canvas = OffscreenCanvas | HTMLCanvasElement;
type CanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export type GraphEngineNotifier = {
	load(query: string, rootNode: string | undefined, details?: NodeDetailsConfig): Promise<void>;
	requestRedraw(): void;
	adjustCanvasSize(width: number, height: number, devicePixelRatio: number): void;
	onZoomTransform(transform: {x: number; y: number; k: number}): void;
	onZoomTransformEnd(): void;
	onDragStart(nodeId: string, active: number): void;
	onDrag(nodeId: string, dragPos: Point): void;
	onDragEnd(nodeId: string): void;
	onPointerDown(): void;
	setPointerPos(point: Point): void;
	onPointerUp(button: number): void;
	destroy(): void;
	setVisParameters(visParameters: VisParameters): void;
	setTheme(theme: 'light' | 'dark'): void;
	onLayoutComplete(x: number, y: number, width: number, height: number): void;
	onLayoutError(message: string): void;
	exportGraph(requestId: string, options: GraphExportOptions): void;
	setHighlightLabels(show: boolean): void;
	toggleHighlight(nodeId: string): void;
	removeHighlight(nodeId: string): void;
	clearHighlights(): void;
	computeShortcuts(): void;
	setIsolatedConnections(nodeId: string | undefined): void;
	zoomToFit(): void;
	zoomToRoot(): void;
	zoomToNode(nodeId: string): void;
	searchNodes(query: string): void;
};

export type GraphState = 'loading' | 'ok' | 'error';

export type NodeDetailsConfig = {
	properties: string[];
	imageProperty: string | undefined;
	language: string;
};

export type ShortcutStatus = {
	skipped: boolean;
	largeGraph: boolean;
	progress?: {processed: number; total: number};
};

export type NodeContextMenuInfo = {
	nodeId: string;
	url: string;
	label: string;
	pos: Point;
	canIsolateConnections: boolean;
};

export type SearchResult = {
	id: string;
	label: string;
};

// The node an isolated-connections view is shown for, and how much of the graph it contains.
export type IsolatedConnectionsInfo = {
	id: string;
	label: string;
	url: string;
	// Nodes reachable from this one following links forward (descendants) / backward (ancestors).
	forwardCount: number;
	reverseCount: number;
};

export type HighlightInfo = {
	id: string;
	label: string;
	// Nodes reachable from this one following links forward / backward.
	forwardCount: number;
	reverseCount: number;
	// Nodes on the shortest path between this node and the root (exclusive of both);
	// undefined when there is no root or no path to it, or the node is the root itself.
	nodesToRoot: number | undefined;
	isRoot: boolean;
};

export type GraphExportOptions = {
	includeHighlights: boolean;
	// Labels for highlighted nodes even where the graph's labels are otherwise hidden.
	highlightLabels: boolean;
	area: 'full' | 'visible';
};

export type GraphNotifier = {
	setTooltip(contents: string | undefined): void;
	setHoverNodeId(nodeId: string | undefined): void;
	onLayoutComplete(x: number, y: number, width: number, height: number): void;
	setState(state: GraphState): void;
	setError(error: string | undefined): void;
	onNodeClicked(url: string): void;
	onGraphExportReady(requestId: string, payload: GraphExportPayload): void;
	onNodeContextMenu(info: NodeContextMenuInfo): void;
	setShortcutStatus(status: ShortcutStatus): void;
	setIsolatedConnectionsInfo(info: IsolatedConnectionsInfo | undefined): void;
	zoomToBounds(x: number, y: number, width: number, height: number): void;
	setSearchResults(results: SearchResult[]): void;
	setHighlights(highlights: HighlightInfo[]): void;
	setHasGraph(hasGraph: boolean): void;
	setLabelsHidden(labelsHidden: boolean): void;
};

export type GraphExportBounds = {x: number; y: number; width: number; height: number};

export type GraphExportNode = {
	x: number;
	y: number;
	radius: number;
	textWidth: number;
	textHeight: number;
	label: string;
	showLabel: boolean;
	isRoot: boolean;
	// Block shape only, absolute positions computed by the engine (see node-shape.ts).
	textX?: number;
	labelY?: number;
	details?: Array<{text: string; y: number}>;
	imageSlot?: {x: number; y: number; width: number; height: number};
	image?: {dataUrl: string; cropped: boolean};
	highlightForward?: boolean;
	highlightReverse?: boolean;
	isHighlightSource?: boolean;
};

export type GraphExportLink = {
	sections?: Array<[number, number]>;
	source: {x: number; y: number; radius: number};
	target: {x: number; y: number; radius: number};
	isShortcut: boolean;
	highlightForward?: boolean;
	highlightReverse?: boolean;
};

export type GraphExportPayload = {
	bounds: GraphExportBounds;
	isPointShape: boolean;
	shortcutsColor: string;
	shortcutsWidth: number;
	// Regular graphs use the refined node style, large graphs the compact one (see node-shape.ts).
	refined: boolean;
	nodes: GraphExportNode[];
	links: GraphExportLink[];
};

export type NodeObject = {
	id: string;
	label: string;
	tooltip: string;
	url: string;
	size?: number;
	edgesIn: LinkObject[];
	edgesOut: LinkObject[];
	radius: number;

	// Box content size the layouts work with — see setNodeShape in node-shape.ts, which derives it
	// from the label width (points) or label + detail lines + image slot (blocks).
	textWidth: number;
	textHeight: number;
	labelWidth: number;
	shape: NodeShape;

	details?: string[];
	detailWidths?: number[];
	imageUrl?: string;
	// `cropped`: already cut to the slot's aspect ratio (see coverCrop in node-shape.ts).
	image?: {bitmap: ImageBitmap; width: number; height: number; dataUrl?: string; cropped: boolean};
	box?: {padX: number; padY: number; labelHeight: number; separatorGap: number; refined: boolean};

	x?: number;
	y?: number;
	indexColor: string;
};

export type LinkObject = {
	id: string;
	source: NodeObject;
	target: NodeObject;
	isShortcut: boolean;
	label?: string;
	sections?: Array<[number, number]>;
	indexColor: string;
};

export type NodeShape = 'block' | 'point';

export type LayoutEngine = {
	setGraphData(graphData: GraphData, replace: boolean = true): void;
	onDrag?(): void;
	onDragEnd?(): void;
	isEngineRunning(): boolean;
	tickFrame?(): void;
};

export type Point = {x: number; y: number};

export type ShortcutsMode = 'preserve' | 'remove' | 'relax';

export type SearchObject = {type: 'Link'; object: LinkObject} | {type: 'Node'; object: NodeObject};

export type GraphData = {
	public nodes: NodeObject[];
	public shortcutsMode: ShortcutsMode = 'preserve';

	get forceLinks(): LinkObject[];
	get viewLinks(): LinkObject[];

	lookup(color: Uint8ClampedArray): SearchObject;
	getConnectedNodes(source: NodeObject, direction: 'forward' | 'reverse'): {
		childrenNodes: Set<NodeObject>;
		childrenLinks: Set<LinkObject>;
	};
};

export type ElkDirection = 'down' | 'up' | 'right' | 'left';
export type GraphLayout = 'none' | ElkDirection;

export type VisParameters = {
	shortcutsMode: ShortcutsMode;
	shortcutsColor: string;
	shortcutsWidth: number;
	graphDirection: GraphLayout;
	showLabels: boolean;
};
