<script lang="ts">
    import { page } from "$app/stores";
    import { parseUrlParameters, updateUrl, type AppParameters } from "./app";
    import { generateQuery, type QueryParameters } from "./sparql-gen";
    import QueryForm from "./QueryForm.svelte";
    import Graph from "$lib/force-graph/Graph.svelte";
    import About from "./About.svelte";
    import Logo from "$lib/components/common/Logo.svelte";
    import ThemeToggle from "$lib/components/common/ThemeToggle.svelte";
    import Heading2 from "$lib/components/common/Heading2.svelte";
    import EditorSettingsPanel from "./EditorSettingsPanel.svelte";
    import DownloadPanel from "./DownloadPanel.svelte";
    import isEqual from "lodash.isequal";
    import { writable } from "svelte/store";
    import type { GraphLayout, ShortcutStatus, VisParameters } from "$lib/force-graph/types";

    let graphComponent: Graph;
    let canExport = false;
    let hasHighlights = false;
    let labelsHidden = false;
    let shortcutStatus = writable<ShortcutStatus>({ skipped: false, largeGraph: false });

    const onComputeShortcuts = () => {
        graphComponent?.computeShortcuts();
    };


    let query: string | undefined = undefined;

    let appParameters: AppParameters = parseUrlParameters();

    let queryParameters: QueryParameters | undefined = undefined;
    let visParameters: VisParameters = appParameters.visParameters;

    $: appParameters = parseUrlParameters($page.url.searchParams);
    $: onAppParametersUpdate(appParameters);
    $: query = generateQuery(queryParameters);

    const onAppParametersUpdate = (appParameters: AppParameters) => {
        if (!isEqual(queryParameters, appParameters.queryParameters)) {
            queryParameters = appParameters.queryParameters;
        }
        if (!isEqual(visParameters, appParameters.visParameters)) {
            visParameters = appParameters.visParameters;
        }
    };

    const rootPage = $page.url.origin + $page.url.pathname;

    const onQueryFormSubmit = async (event: CustomEvent<{queryParameters: QueryParameters; graphDirection: GraphLayout}>) => {
        const {queryParameters: submittedQuery, graphDirection} = event.detail;
        await updateUrl(submittedQuery, {...appParameters.visParameters, graphDirection}, false);
    };

    const onViewFormSubmit = async (event: CustomEvent<VisParameters>) => {
        await updateUrl(appParameters.queryParameters, event.detail, true);
    };
</script>

<svelte:head>
    <title>FactGrid Graph Builder</title>
</svelte:head>

{#if query}
    <div class="relative h-screen max-h-screen w-full bg-white dark:bg-brand-950">
        <Graph
            bind:this={graphComponent}
            bind:shortcutStatus
            bind:canExport
            bind:hasHighlights
            bind:labelsHidden
            {query}
            rootNode={appParameters.queryParameters.item}
            detailProperties={appParameters.queryParameters.detailProperties.join(",")}
            imageProperty={appParameters.queryParameters.imageProperty}
            language={appParameters.queryParameters.language}
            visParameters={appParameters.visParameters}
        />

        <div
            class="absolute top-4 left-4 flex flex-col items-start gap-3 max-w-[calc(100vw-2rem)]"
        >
            <Logo href={rootPage} class="drop-shadow-sm" />
            <EditorSettingsPanel
                {appParameters}
                {visParameters}
                shortcutStatus={$shortcutStatus}
                on:querysubmit={onQueryFormSubmit}
                on:vissubmit={onViewFormSubmit}
                on:computeshortcuts={onComputeShortcuts}
            />
        </div>

        <div class="absolute top-4 right-4">
            <ThemeToggle />
        </div>

        <div class="absolute bottom-4 left-4">
            <DownloadPanel
                {canExport}
                {hasHighlights}
                {labelsHidden}
                exportGraph={(format, options) => graphComponent.exportGraph(format, options)}
            />
        </div>
    </div>
{:else}
    <div class="min-h-screen w-full bg-white dark:bg-brand-950 px-6 py-10 md:px-20 md:py-16">
        <div class="flex items-center justify-between max-w-7xl mx-auto mb-16">
            <Logo href={rootPage} />
            <ThemeToggle />
        </div>

        <div class="grid md:grid-cols-2 gap-x-20 gap-y-12 max-w-7xl mx-auto">
            <About />

            <div>
                <Heading2 class="mt-0 text-2xl font-semibold mb-4">Start over</Heading2>
                <QueryForm {appParameters} on:submit={onQueryFormSubmit} />
            </div>
        </div>
    </div>
{/if}
