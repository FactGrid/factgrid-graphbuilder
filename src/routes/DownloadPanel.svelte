<script lang="ts">
    import { mdiDownload, mdiMenuUp } from "@mdi/js";
    import IconEx from "$lib/components/common/IconEx.svelte";
    import Checkbox from "$lib/components/common/Checkbox.svelte";
    import { Button } from "$lib/components/ui/button/index.js";
    import * as Popover from "$lib/components/ui/popover/index.js";
    import type { GraphExportOptions } from "$lib/force-graph/types";

    type Format = "svg" | "pdf" | "png";

    export let canExport: boolean;
    export let hasHighlights: boolean;
    // Whether the graph's own labels are hidden (large force-directed graphs, or "show labels"
    // off) — only then is "labels of highlighted nodes" a real choice.
    export let labelsHidden: boolean;
    export let exportGraph: (format: Format, options: GraphExportOptions) => Promise<void>;

    let open = false;
    let exporting: Format | undefined;
    let includeHighlights = true;
    let highlightLabels = true;
    let area: GraphExportOptions["area"] = "full";

    $: if (!canExport) {
        open = false;
    }

    const formats: Array<{ format: Format; label: string; hint: string }> = [
        { format: "svg", label: "SVG", hint: "Vector" },
        { format: "pdf", label: "PDF", hint: "Vector" },
        { format: "png", label: "PNG", hint: "Transparent" },
    ];

    const areas: Array<{ value: GraphExportOptions["area"]; label: string }> = [
        { value: "full", label: "Whole graph" },
        { value: "visible", label: "Visible area" },
    ];

    const onDownload = async (format: Format) => {
        if (exporting || !canExport) {
            return;
        }

        exporting = format;
        try {
            await exportGraph(format, {
                includeHighlights: hasHighlights && includeHighlights,
                highlightLabels,
                area,
            });
            open = false;
        } catch (error) {
            console.error("Graph export failed", error);
        } finally {
            exporting = undefined;
        }
    };
</script>

<Popover.Root bind:open>
    <Popover.Trigger disabled={!canExport}>
        {#snippet child({ props })}
            <Button
                {...props}
                variant="outline"
                disabled={!canExport}
                class="flex items-center gap-2"
            >
                <IconEx path={mdiDownload} class="w-4 h-4 fill-current" />
                {exporting ? "Downloading…" : "Download"}
                <IconEx path={mdiMenuUp} class="fill-current h-4 w-4" role="presentation" />
            </Button>
        {/snippet}
    </Popover.Trigger>
    <Popover.Content
        side="top"
        align="start"
        class="w-72 gap-4 border border-brand-200 bg-white text-brand-800 dark:border-brand-700 dark:bg-brand-900 dark:text-brand-100"
    >
        <div class="text-base font-semibold">Download</div>

        <div class="space-y-1">
            <div class="text-xs font-medium text-brand-500 dark:text-brand-400">Highlights</div>
            {#if hasHighlights}
                <Checkbox label="Include highlights" bind:value={includeHighlights} />
                {#if includeHighlights && labelsHidden}
                    <div class="pl-5">
                        <Checkbox label="With labels of highlighted nodes" bind:value={highlightLabels} />
                    </div>
                {/if}
            {:else}
                <p class="text-xs text-brand-500 dark:text-brand-400">
                    None set — click a node and choose “Highlight connections”.
                </p>
            {/if}
        </div>

        <div class="space-y-1.5">
            <div class="text-xs font-medium text-brand-500 dark:text-brand-400">Area</div>
            <div
                class="grid grid-cols-2 rounded-md border border-brand-200 dark:border-brand-700 overflow-hidden"
                role="radiogroup"
                aria-label="Area"
            >
                {#each areas as option (option.value)}
                    <button
                        type="button"
                        role="radio"
                        aria-checked={area === option.value}
                        class="px-2 py-1.5 text-sm transition-colors
                        {area === option.value
                            ? 'bg-brand-800 text-white dark:bg-brand-100 dark:text-brand-900'
                            : 'hover:bg-brand-50 dark:hover:bg-brand-800'}"
                        on:click={() => (area = option.value)}
                    >
                        {option.label}
                    </button>
                {/each}
            </div>
        </div>

        <div class="space-y-1.5">
            <div class="text-xs font-medium text-brand-500 dark:text-brand-400">Format</div>
            <div class="grid grid-cols-3 gap-2">
                {#each formats as { format, label, hint } (format)}
                    <button
                        type="button"
                        disabled={exporting !== undefined}
                        class="flex flex-col items-center rounded-md border border-brand-300 px-2 py-2
                        hover:bg-brand-100 disabled:opacity-50 transition-colors
                        dark:border-brand-700 dark:hover:bg-brand-800"
                        on:click={() => onDownload(format)}
                    >
                        <span class="font-semibold">{exporting === format ? "…" : label}</span>
                        <span class="text-xs text-brand-500 dark:text-brand-400">{hint}</span>
                    </button>
                {/each}
            </div>
        </div>
    </Popover.Content>
</Popover.Root>
