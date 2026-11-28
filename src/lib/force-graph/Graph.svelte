<script lang="ts">
    import { Graph } from "./graph";
    import { onDestroy, onMount } from "svelte";
    import { writable } from "svelte/store";
    import { fade } from "svelte/transition";
    import {
        mdiAlert,
        mdiChevronDown,
        mdiChevronUp,
        mdiClose,
        mdiCrosshairs,
        mdiHome,
        mdiMagnify,
    } from "@mdi/js";
    import IconEx from "$lib/components/common/IconEx.svelte";
    import Spinner from "$lib/components/common/Spinner.svelte";
    import type {
        GraphExportOptions,
        GraphState,
        HighlightInfo,
        NodeContextMenuInfo,
        SearchResult,
        ShortcutStatus,
        VisParameters,
    } from "./types";
    import { theme } from "$lib/theme";
    import {
        buildGraphSvg,
        downloadGraphPdf,
        downloadGraphPng,
        downloadGraphSvg,
    } from "./graph-export";

    export let query: string;
    export let rootNode: string | undefined;
    export let visParameters: VisParameters;
    // Node details, as primitives so unrelated parameter changes don't trigger a reload.
    export let detailProperties = "";
    export let imageProperty: string | undefined = undefined;
    export let language = "en";
    export let shortcutStatus = writable<ShortcutStatus>({ skipped: false, largeGraph: false });
    // Read-only outputs for the page (bind:canExport / bind:hasHighlights / bind:labelsHidden).
    export let canExport = false;
    export let hasHighlights = false;
    export let labelsHidden = false;

    export const exportGraph = async (format: "svg" | "pdf" | "png", options: GraphExportOptions) => {
        const payload = await graph.requestExportData(options);
        const svg = buildGraphSvg(payload, { transparent: format === "png" });
        const name = options.area === "visible" ? "factgrid-graph-view" : "factgrid-graph";

        if (format === "svg") {
            downloadGraphSvg(svg, `${name}.svg`);
        } else if (format === "pdf") {
            await downloadGraphPdf(svg, payload.bounds, `${name}.pdf`);
        } else {
            await downloadGraphPng(svg, payload.bounds, `${name}.png`);
        }
    };

    export const computeShortcuts = () => {
        graph?.computeShortcuts();
    };

    let canvas: HTMLCanvasElement;
    let graph: Graph;

    $: graph?.load(query, rootNode, {
        properties: detailProperties ? detailProperties.split(",") : [],
        imageProperty,
        language,
    });
    $: graph?.setVisParameters(visParameters);
    $: graph?.setTheme($theme);

    let pointerPos = writable({ x: -1e12, y: -1e12 });
    let tooltip = writable<string | undefined>();
    let isHover = writable<boolean>(false);
    let isDragging = writable<boolean>(false);
    let state = writable<GraphState>("ok");
    let error = writable<string | undefined>();
    let contextMenu = writable<NodeContextMenuInfo | undefined>();
    let highlights = writable<HighlightInfo[]>([]);
    let hasGraph = writable<boolean>(false);
    let labelsHiddenStore = writable<boolean>(false);
    let showHighlightLabels = true;
    let isolatedConnectionsLabel = writable<string | undefined>();
    let searchResults = writable<SearchResult[]>([]);
    let badgeHover = false;
    let badgePinned = false;
    let badgeContainer: HTMLDivElement | undefined;
    let highlightsExpanded = true;
    let searchOpen = false;
    let searchQuery = "";
    let searchInput: HTMLInputElement | undefined;
    let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined;

    $: canExport = $state === "ok" && $hasGraph;
    $: hasHighlights = $highlights.length > 0;
    $: labelsHidden = $labelsHiddenStore;
    $: graph?.setHighlightLabels(showHighlightLabels);
    $: badgeOpen = badgeHover || badgePinned;
    $: if (!$shortcutStatus.largeGraph) {
        badgePinned = false;
        badgeHover = false;
    }
    $: highlightedIds = new Set($highlights.map((h) => h.id));

    onMount(async () => {
        graph = await Graph.create(canvas, visParameters);
        ({
            pointerPos,
            tooltip,
            isHover,
            isDragging,
            state,
            error,
            shortcutStatus,
            contextMenu,
            highlights,
            hasGraph,
            labelsHidden: labelsHiddenStore,
            isolatedConnectionsLabel,
            searchResults,
        } = graph);
        graph.setTheme($theme);
    });

    const onOpenInFactGrid = (url: string) => {
        graph?.onNodeClicked(url);
        contextMenu.set(undefined);
    };

    const onToggleHighlight = (nodeId: string) => {
        graph?.toggleHighlight(nodeId);
        contextMenu.set(undefined);
    };

    const onRemoveHighlight = (nodeId: string) => {
        graph?.removeHighlight(nodeId);
    };

    const onClearHighlights = () => {
        graph?.clearHighlights();
    };

    const onWindowPointerDown = (event: PointerEvent) => {
        if (badgePinned && badgeContainer && !badgeContainer.contains(event.target as Node)) {
            badgePinned = false;
        }
    };

    const onIsolateConnections = (nodeId: string) => {
        graph?.setIsolatedConnections(nodeId);
        contextMenu.set(undefined);
    };

    const onShowFullGraph = () => {
        graph?.setIsolatedConnections(undefined);
    };

    const onZoomToFit = () => {
        graph?.zoomToFit();
    };

    const onZoomToRoot = () => {
        graph?.zoomToRoot();
    };

    const closeSearch = () => {
        searchOpen = false;
        searchQuery = "";
        searchResults.set([]);
    };

    const onToggleSearch = () => {
        if (searchOpen) {
            closeSearch();
            return;
        }

        searchOpen = true;
        // Wait for the input to actually mount before focusing it.
        setTimeout(() => searchInput?.focus());
    };

    const onSearchInput = () => {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => graph?.searchNodes(searchQuery), 150);
    };

    const onSelectSearchResult = (nodeId: string) => {
        graph?.zoomToNode(nodeId);
        closeSearch();
    };

    const onSearchKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Enter" && $searchResults.length > 0) {
            onSelectSearchResult($searchResults[0].id);
        } else if (event.key === "Escape") {
            closeSearch();
        }
    };

    const onWindowKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
            contextMenu.set(undefined);
            closeSearch();
            badgePinned = false;
        }
    };

    onDestroy(() => {
        graph.destroy();
    });

    let width: number;
    let height: number;

    $: tooltipStyle = $tooltip
        ? `\
            top: ${$pointerPos.y}px; 
            left: ${$pointerPos.x}px; 
            transform: translate(-${($pointerPos.x / width) * 100}%, \
            ${height - $pointerPos.y < 100 ? "calc(-100% - 8px)" : "21px"}`
        : `display:none`;
</script>

<div class="h-full overflow-clip force-graph-container relative">
    <canvas
        bind:this={canvas}
        class="select-none w-full h-full
        {$isDragging ? 'cursor-grabbing' : $isHover ? 'cursor-pointer' : ''}"
        bind:clientWidth={width}
        bind:clientHeight={height}
    />
    {#if $isolatedConnectionsLabel}
        <!--
            Visual hint that only part of the graph is shown: a blue frame around the canvas, which
            appears to lie on top of it with rounded corners and a soft shadow. Pure CSS overlay —
            the canvas keeps its full size (pointer coordinates, tooltip and context menu stay
            aligned) and exports are rendered from the graph data, so none of this is downloaded.
        -->
        <div
            class="isolated-frame absolute inset-3 rounded-2xl pointer-events-none"
            transition:fade={{ duration: 150 }}
            aria-hidden="true"
        ></div>
    {/if}
    <div
        class="absolute p-1 rounded-md text-white bg-brand-900/85 dark:bg-brand-950/90 text-center"
        style={tooltipStyle}
    >
        {@html $tooltip}
    </div>

    {#if $state === "loading"}
        <div class="absolute inset-0 flex items-center justify-center">
            <Spinner class="w-16 h-16 text-accent" />
        </div>
    {/if}

    {#if $state === "error"}
        <div class="absolute inset-0 flex items-center justify-center ">
            <div
                class="flex p-4 mx-4 text-sm rounded-lg border border-brand-200 bg-white text-red-600 dark:border-brand-700 dark:bg-brand-900 dark:text-red-400 items-center"
                role="alert"
            >
                <IconEx
                    path={mdiAlert}
                    class="w-16 h-16 fill-red-600 dark:fill-red-400"
                />
                <div class="pl-4 space-y-3">
                    <div class="font-medium">Unable to load graph data</div>
                    <div>{$error}</div>
                </div>
            </div>
        </div>
    {/if}

    {#if $shortcutStatus.largeGraph}
        <div
            bind:this={badgeContainer}
            class="absolute top-4 right-16 z-30"
            on:mouseenter={() => (badgeHover = true)}
            on:mouseleave={() => (badgeHover = false)}
            role="presentation"
        >
            <button
                type="button"
                class="flex items-center h-7 mt-1 px-3 rounded-full text-xs font-semibold tracking-wide
                bg-orange-500 text-white shadow-sm hover:bg-orange-600 transition-colors"
                aria-expanded={badgeOpen}
                on:click={() => (badgePinned = !badgePinned)}
            >
                Large graph
            </button>
            {#if badgeOpen}
                <!-- pt-2 instead of a margin keeps the hover area continuous between badge and panel. -->
                <div class="absolute right-0 top-full pt-2 w-72">
                    <div
                        class="flex flex-col gap-2 px-3 py-2 text-sm rounded-lg border border-brand-200 bg-white text-brand-700 dark:border-brand-700 dark:bg-brand-900 dark:text-brand-200 shadow-md"
                        role="status"
                    >
                        {#if $shortcutStatus.progress}
                            <span
                                >Detecting shortcuts… {Math.round(
                                    ($shortcutStatus.progress.processed /
                                        $shortcutStatus.progress.total) *
                                        100,
                                )}%</span
                            >
                            <progress
                                class="w-full h-1.5 accent-accent"
                                value={$shortcutStatus.progress.processed}
                                max={$shortcutStatus.progress.total}
                            ></progress>
                        {:else if $shortcutStatus.skipped}
                            <span
                                >Shortcut-edge styling was skipped for this large
                                graph to keep it responsive.</span
                            >
                            <button
                                type="button"
                                class="self-start underline hover:no-underline"
                                on:click={computeShortcuts}
                            >
                                Detect shortcuts now
                            </button>
                        {:else}
                            <span>Shortcut edges have been detected for this graph.</span>
                        {/if}
                    </div>
                </div>
            {/if}
        </div>
    {/if}

    {#if $contextMenu}
        <div
            class="fixed inset-0 z-40"
            on:pointerdown={() => contextMenu.set(undefined)}
            role="presentation"
        ></div>
        <div
            class="absolute z-50 flex flex-col rounded-md border border-brand-200 bg-white dark:border-brand-700 dark:bg-brand-900 shadow-md text-sm overflow-hidden"
            style="top: {$contextMenu.pos.y}px; left: {$contextMenu.pos.x}px;"
            on:pointerdown|stopPropagation
            role="menu"
            tabindex="-1"
        >
            <button
                type="button"
                role="menuitem"
                class="px-3 py-2 text-left hover:bg-brand-50 dark:hover:bg-brand-800"
                on:click={() => onOpenInFactGrid($contextMenu?.url ?? "")}
            >
                Open in FactGrid
            </button>
            <button
                type="button"
                role="menuitem"
                class="px-3 py-2 text-left hover:bg-brand-50 dark:hover:bg-brand-800"
                on:click={() => onToggleHighlight($contextMenu?.nodeId ?? "")}
            >
                {highlightedIds.has($contextMenu.nodeId)
                    ? "Remove highlight"
                    : "Highlight connections"}
            </button>
            {#if $contextMenu.canIsolateConnections}
                <button
                    type="button"
                    role="menuitem"
                    class="px-3 py-2 text-left hover:bg-brand-50 dark:hover:bg-brand-800"
                    on:click={() => onIsolateConnections($contextMenu?.nodeId ?? "")}
                >
                    Isolate connections
                </button>
            {/if}
        </div>
    {/if}

    {#if $isolatedConnectionsLabel}
        <div
            class="absolute top-6 inset-x-0 flex justify-center pointer-events-none z-30"
        >
            <div
                class="pointer-events-auto flex items-center gap-3 px-3 py-2 max-w-lg text-sm rounded-lg border border-brand-200 bg-white/95 text-brand-700 dark:border-brand-700 dark:bg-brand-900/95 dark:text-brand-200 shadow"
                role="status"
            >
                <span class="truncate"
                    >Showing isolated connections for: {$isolatedConnectionsLabel}</span
                >
                <button
                    type="button"
                    class="shrink-0 underline hover:no-underline"
                    on:click={onShowFullGraph}
                >
                    Back to full view
                </button>
            </div>
        </div>
    {/if}

    {#if $highlights.length > 0}
        <div
            class="absolute bottom-4 right-4 z-20 w-72 max-w-[calc(100vw-2rem)] rounded-md border border-brand-200 bg-white dark:border-brand-700 dark:bg-brand-900 shadow-md text-sm overflow-hidden"
        >
            <div class="flex items-center">
                <button
                    type="button"
                    class="flex-1 flex items-center justify-between gap-2 px-3 py-2 text-left font-medium text-brand-800 dark:text-brand-100 hover:bg-brand-50 dark:hover:bg-brand-800"
                    aria-expanded={highlightsExpanded}
                    on:click={() => (highlightsExpanded = !highlightsExpanded)}
                >
                    Highlights ({$highlights.length})
                    <IconEx
                        path={highlightsExpanded ? mdiChevronDown : mdiChevronUp}
                        class="w-4 h-4 fill-current"
                    />
                </button>
            </div>
            {#if highlightsExpanded}
                <ul class="max-h-64 overflow-y-auto border-t border-brand-200 dark:border-brand-700">
                    {#each $highlights as highlight (highlight.id)}
                        <li class="flex items-center">
                            <button
                                type="button"
                                title="Zoom to node"
                                class="flex-1 min-w-0 px-3 py-1.5 text-left hover:bg-brand-50 dark:hover:bg-brand-800"
                                on:click={() => graph?.zoomToNode(highlight.id)}
                            >
                                <span class="block truncate text-brand-700 dark:text-brand-200">
                                    {highlight.label}
                                </span>
                                <span class="block truncate text-xs text-brand-500 dark:text-brand-400">
                                    <span title="Nodes reachable following the links forward"
                                        >{highlight.forwardCount} forward</span
                                    >
                                    ·
                                    <span title="Nodes reachable following the links backward"
                                        >{highlight.reverseCount} reverse</span
                                    >
                                    {#if highlight.isRoot}
                                        · root
                                    {:else if highlight.nodesToRoot !== undefined}
                                        ·
                                        <span title="Nodes on the shortest path between this node and the root"
                                            >{highlight.nodesToRoot} {highlight.nodesToRoot === 1 ? "node" : "nodes"} to root</span
                                        >
                                    {/if}
                                </span>
                            </button>
                            <button
                                type="button"
                                aria-label="Remove highlight for {highlight.label}"
                                title="Remove highlight"
                                class="shrink-0 flex items-center justify-center w-7 h-7 mr-1 rounded hover:bg-brand-100 dark:hover:bg-brand-800"
                                on:click={() => onRemoveHighlight(highlight.id)}
                            >
                                <IconEx
                                    path={mdiClose}
                                    class="w-4 h-4 fill-brand-400 dark:fill-brand-500"
                                />
                            </button>
                        </li>
                    {/each}
                </ul>
                {#if $labelsHiddenStore}
                    <label
                        class="flex items-center gap-2 px-3 py-1.5 border-t border-brand-200 dark:border-brand-700 text-brand-700 dark:text-brand-200 cursor-pointer"
                    >
                        <input
                            type="checkbox"
                            bind:checked={showHighlightLabels}
                            class="rounded border-brand-300 text-accent focus:ring-accent"
                        />
                        Show labels of highlighted nodes
                    </label>
                {/if}
                <div class="border-t border-brand-200 dark:border-brand-700">
                    <button
                        type="button"
                        class="w-full px-3 py-1.5 text-left text-brand-500 dark:text-brand-400 hover:bg-brand-50 dark:hover:bg-brand-800"
                        on:click={onClearHighlights}
                    >
                        Remove all highlights
                    </button>
                </div>
            {/if}
        </div>
    {/if}

    <div class="absolute right-4 top-16 flex flex-col gap-2 z-20">
        <button
            type="button"
            title="Zoom to fit"
            aria-label="Zoom to fit"
            class="flex items-center justify-center w-9 h-9 rounded-md border border-brand-300 bg-white
            text-brand-600 hover:bg-brand-100 transition-colors
            dark:bg-brand-900 dark:border-brand-700 dark:text-brand-300 dark:hover:bg-brand-800"
            on:click={onZoomToFit}
        >
            <IconEx path={mdiHome} class="w-5 h-5 fill-current" />
        </button>
        <button
            type="button"
            title="Zoom to root node"
            aria-label="Zoom to root node"
            disabled={!rootNode}
            class="flex items-center justify-center w-9 h-9 rounded-md border border-brand-300 bg-white
            text-brand-600 hover:bg-brand-100 transition-colors disabled:opacity-40 disabled:pointer-events-none
            dark:bg-brand-900 dark:border-brand-700 dark:text-brand-300 dark:hover:bg-brand-800"
            on:click={onZoomToRoot}
        >
            <IconEx path={mdiCrosshairs} class="w-5 h-5 fill-current" />
        </button>
        <div class="relative">
            <button
                type="button"
                title="Search nodes"
                aria-label="Search nodes"
                class="flex items-center justify-center w-9 h-9 rounded-md border border-brand-300 bg-white
                text-brand-600 hover:bg-brand-100 transition-colors
                dark:bg-brand-900 dark:border-brand-700 dark:text-brand-300 dark:hover:bg-brand-800"
                on:click={onToggleSearch}
            >
                <IconEx path={mdiMagnify} class="w-5 h-5 fill-current" />
            </button>

            {#if searchOpen}
                <div
                    class="fixed inset-0 z-40"
                    on:pointerdown={closeSearch}
                    role="presentation"
                ></div>
                <div
                    class="absolute z-50 right-full top-0 mr-2 w-64 rounded-md border border-brand-200 bg-white dark:border-brand-700 dark:bg-brand-900 shadow-md text-sm overflow-hidden"
                    on:pointerdown|stopPropagation
                    role="presentation"
                >
                    <input
                        type="text"
                        bind:this={searchInput}
                        bind:value={searchQuery}
                        on:input={onSearchInput}
                        on:keydown={onSearchKeyDown}
                        placeholder="Search by label or Q-id"
                        class="w-full px-3 py-2 border-b border-brand-200 dark:border-brand-700 bg-transparent text-brand-900 dark:text-brand-100 focus:outline-none"
                    />
                    {#if $searchResults.length > 0}
                        <ul class="max-h-64 overflow-y-auto">
                            {#each $searchResults as result (result.id)}
                                <li>
                                    <button
                                        type="button"
                                        class="w-full px-3 py-2 text-left truncate hover:bg-brand-50 dark:hover:bg-brand-800"
                                        on:click={() => onSelectSearchResult(result.id)}
                                    >
                                        {result.label}
                                    </button>
                                </li>
                            {/each}
                        </ul>
                    {:else if searchQuery.trim()}
                        <div class="px-3 py-2 text-brand-500 dark:text-brand-400">
                            No matches
                        </div>
                    {/if}
                </div>
            {/if}
        </div>
    </div>
</div>

<svelte:window on:keydown={onWindowKeyDown} on:pointerdown={onWindowPointerDown} />

<style>
    /* The blue frame is a huge spread shadow outside the rounded rectangle (clipped by the
       container's overflow-clip); the soft drop shadow listed first paints on top of it, so the
       canvas reads as a rounded card lying on the frame. */
    .isolated-frame {
        box-shadow:
            0 4px 18px rgb(11 15 23 / 0.28),
            0 0 0 100vmax var(--color-brand-500);
    }

    :global(.dark) .isolated-frame {
        box-shadow:
            0 4px 18px rgb(0 0 0 / 0.55),
            0 0 0 100vmax var(--color-brand-600);
    }
</style>
