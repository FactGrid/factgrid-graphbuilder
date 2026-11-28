import escape from 'lodash.escape';
import {QueryService, type QueryResponseBinding} from '$lib/query-service';
import type {NodeDetailsConfig, NodeObject} from './types';
import {coverCrop, detailFont, imageCropHeight, imageCropWidth} from './node-shape';

// Extra per-node information ("node details", configured in the settings): up to three property
// values shown as additional lines in hierarchical-layout boxes and in the tooltip, plus an
// optional Commons image. Runs wherever GraphEngine runs (usually its web worker) — it only needs
// fetch, createImageBitmap and (for export) OffscreenCanvas/Blob, all available in workers.

export const maxDetailProperties = 3;

// Values per item and property are joined; very long lines get cut so boxes stay compact.
const maxDetailLineLength = 60;
const maxValuesPerProperty = 3;
const itemsPerQuery = 150;
const commonsTitlesPerRequest = 50;
const imageFetchConcurrency = 6;
const thumbnailWidth = 120;

const entityPrefix = 'https://database.factgrid.de/entity/';

type PropertyMeta = {id: string; label: string; type: string};

type Measure = (text: string, font: string) => number;

const isTimeValue = (binding: QueryResponseBinding['value']) => binding?.type === 'literal'
	&& (binding as {datatype?: string}).datatype === 'http://www.w3.org/2001/XMLSchema#dateTime';

// Wikibase time values come as xsd:dateTime ("1745-01-30T00:00:00Z", "-0500-01-01T…") plus a
// precision: 9 = year, 10 = month, 11 = day; anything coarser is shown as the year as well.
const formatTime = (value: string, precision: number | undefined) => {
	const match = /^([+-]?)(\d+)-(\d{2})-(\d{2})/.exec(value);
	if (!match) {
		return value;
	}

	const [, sign, yearRaw, month, day] = match;
	const year = `${Number.parseInt(yearRaw, 10)}${sign === '-' ? ' BC' : ''}`;
	if (precision === undefined || precision >= 11) {
		return sign === '-' ? `${Number.parseInt(day, 10)}.${Number.parseInt(month, 10)}.${year}` : `${yearRaw.padStart(4, '0')}-${month}-${day}`;
	}

	if (precision === 10) {
		return sign === '-' ? `${Number.parseInt(month, 10)}.${year}` : `${yearRaw.padStart(4, '0')}-${month}`;
	}

	return year;
};

const formatValue = (line: QueryResponseBinding) => {
	const value = line.value;
	if (!value?.value) {
		return undefined;
	}

	if (isTimeValue(value)) {
		const precision = line.prec?.value ? Number.parseInt(line.prec.value, 10) : undefined;
		return formatTime(value.value, precision);
	}

	if (value.type === 'uri') {
		// Items: the label service fills ?valueLabel (falling back to the Q-id itself).
		if (value.value.startsWith(entityPrefix)) {
			return line.valueLabel?.value ?? value.value.slice(entityPrefix.length);
		}

		// Commons files and URLs: the file name / URL is the most useful short form.
		const file = /Special:FilePath\/(.+)$/.exec(value.value)?.[1];
		return file ? decodeURIComponent(file) : value.value;
	}

	return value.value;
};

const truncate = (text: string) => text.length > maxDetailLineLength ? text.slice(0, maxDetailLineLength - 1) + '…' : text;

const chunk = <T>(items: T[], size: number) => {
	const chunks: T[][] = [];
	for (let i = 0; i < items.length; i += size) {
		chunks.push(items.slice(i, i + size));
	}

	return chunks;
};

const languageList = (language: string) => language === 'en' ? 'en' : `${language},en`;

const loadPropertyMeta = async (properties: string[], language: string, signal: AbortSignal): Promise<Map<string, PropertyMeta>> => {
	const query = `SELECT ?p ?pLabel ?type WHERE {
  VALUES ?p { ${properties.map(p => `wd:${p}`).join(' ')} }
  ?p wikibase:propertyType ?type .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${languageList(language)}". }
}`;
	const lines = await QueryService.getInstance().get(query, {signal});
	const meta = new Map<string, PropertyMeta>();
	for (const line of lines) {
		const id = line.p.value!.slice(entityPrefix.length);
		meta.set(id, {id, label: line.pLabel?.value ?? id, type: line.type?.value ?? ''});
	}

	return meta;
};

// Values of one property for a batch of nodes: item IRI → formatted values (deduplicated, in
// result order, deprecated statements skipped).
const loadPropertyValues = async (property: string, nodes: NodeObject[], language: string, signal: AbortSignal) => {
	const values = new Map<string, string[]>();
	for (const batch of chunk(nodes, itemsPerQuery)) {
		const query = `SELECT ?item ?value ?valueLabel ?prec WHERE {
  VALUES ?item { ${batch.map(node => `<${node.id}>`).join(' ')} }
  ?item p:${property} ?statement .
  ?statement ps:${property} ?value ; wikibase:rank ?rank .
  FILTER(?rank != wikibase:DeprecatedRank)
  OPTIONAL { ?statement psv:${property}/wikibase:timePrecision ?prec }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${languageList(language)}". }
}`;
		// eslint-disable-next-line no-await-in-loop
		const lines = await QueryService.getInstance().get(query, {signal});
		for (const line of lines) {
			const itemId = line.item.value!;
			const formatted = formatValue(line);
			if (formatted === undefined) {
				continue;
			}

			const list = values.get(itemId) ?? [];
			if (!list.includes(formatted)) {
				list.push(formatted);
			}

			values.set(itemId, list);
		}
	}

	return values;
};

// Commons file name → URL of a small thumbnail on upload/thumb.wikimedia.org (which, unlike
// Special:FilePath's redirect, sends CORS headers — needed to draw it on the canvas and embed it
// in exports).
const resolveCommonsThumbnails = async (fileNames: string[], signal: AbortSignal) => {
	const thumbs = new Map<string, string>();
	for (const batch of chunk(fileNames, commonsTitlesPerRequest)) {
		const parameters = new URLSearchParams({
			action: 'query',
			titles: batch.map(name => `File:${name}`).join('|'),
			prop: 'imageinfo',
			iiprop: 'url',
			iiurlwidth: String(thumbnailWidth),
			format: 'json',
			formatversion: '2',
			origin: '*',
		});
		// eslint-disable-next-line no-await-in-loop
		const response = await fetch(`https://commons.wikimedia.org/w/api.php?${parameters.toString()}`, {signal});
		if (!response.ok) {
			continue;
		}

		// eslint-disable-next-line no-await-in-loop
		const data = await response.json() as {
			query?: {
				normalized?: Array<{from: string; to: string}>;
				pages?: Array<{title: string; imageinfo?: Array<{thumburl?: string; url?: string}>}>;
			};
		};
		const byTitle = new Map<string, string>();
		for (const page of data.query?.pages ?? []) {
			const url = page.imageinfo?.[0]?.thumburl ?? page.imageinfo?.[0]?.url;
			if (url) {
				byTitle.set(page.title, url);
			}
		}

		const normalized = new Map((data.query?.normalized ?? []).map(({from, to}) => [from, to]));
		for (const name of batch) {
			const title = `File:${name}`;
			const url = byTitle.get(normalized.get(title) ?? title);
			if (url) {
				thumbs.set(name, url);
			}
		}
	}

	return thumbs;
};

const buildTooltip = (node: NodeObject, sizeLine: string | undefined) => {
	let tooltip = escape(node.label);
	if (sizeLine) {
		tooltip += `<br>${sizeLine}`;
	}

	for (const line of node.details ?? []) {
		tooltip += `<br><span style="opacity:.8">${escape(line)}</span>`;
	}

	if (node.imageUrl) {
		tooltip = `<img src="${escape(node.imageUrl)}" alt="" style="max-width:120px;max-height:150px;margin:2px auto 4px;display:block;border-radius:2px">${tooltip}`;
	}

	return tooltip;
};

/**
 * Fetches the configured detail properties (and image references) for all nodes and stores them
 * on the nodes: `details` lines, their measured widths, `imageUrl` and an updated tooltip. Must
 * finish before layout, since the lines and the image slot change the block size. The images
 * themselves are loaded separately by {@link loadNodeImages}, after the graph is already shown.
 */
export const loadNodeDetails = async (nodes: NodeObject[], config: NodeDetailsConfig, measure: Measure, signal: AbortSignal) => {
	const properties = config.properties.slice(0, maxDetailProperties);
	const all = [...properties, ...(config.imageProperty ? [config.imageProperty] : [])];
	if (all.length === 0 || nodes.length === 0) {
		return;
	}

	const meta = await loadPropertyMeta(all, config.language, signal);

	const valuesPerProperty = await Promise.all(properties.map(async property => loadPropertyValues(property, nodes, config.language, signal)));

	for (const node of nodes) {
		const details: string[] = [];
		for (const [index, property] of properties.entries()) {
			const values = valuesPerProperty[index].get(node.id);
			if (values && values.length > 0) {
				const shown = values.slice(0, maxValuesPerProperty).join(', ') + (values.length > maxValuesPerProperty ? ', …' : '');
				details.push(truncate(`${meta.get(property)?.label ?? property}: ${shown}`));
			}
		}

		node.details = details.length > 0 ? details : undefined;
		node.detailWidths = node.details?.map(line => measure(line, detailFont));
	}

	if (config.imageProperty) {
		const imageValues = await loadPropertyValues(config.imageProperty, nodes, config.language, signal);
		const fileOf = new Map<NodeObject, string>();
		for (const node of nodes) {
			const first = imageValues.get(node.id)?.[0];
			if (first) {
				fileOf.set(node, first);
			}
		}

		const thumbs = await resolveCommonsThumbnails([...new Set(fileOf.values())], signal);
		for (const [node, file] of fileOf) {
			node.imageUrl = thumbs.get(file);
		}
	}

	for (const node of nodes) {
		if (node.details || node.imageUrl) {
			node.tooltip = buildTooltip(node, node.size === undefined ? undefined : `(${node.size})`);
		}
	}
};

const blobToDataUrl = async (blob: Blob) => {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let binary = '';
	const step = 0x80_00;
	for (let i = 0; i < bytes.length; i += step) {
		binary += String.fromCharCode(...bytes.subarray(i, i + step));
	}

	return `data:${blob.type};base64,${btoa(binary)}`;
};

// Crops the thumbnail once to the slot's 4:5 aspect ratio ("cover", anchored at the upper third),
// so the canvas and every export format draw the exact same picture without per-frame cropping.
// PNG keeps transparency (coats of arms, logos); everything else becomes JPEG, which svg2pdf.js
// embeds reliably. Without OffscreenCanvas the original is kept and cropped at draw time instead.
const cropImage = async (blob: Blob, source: ImageBitmap): Promise<NonNullable<NodeObject['image']>> => {
	if (typeof OffscreenCanvas === 'undefined') {
		const dataUrl = blob.type === 'image/jpeg' || blob.type === 'image/png' ? await blobToDataUrl(blob) : undefined;
		return {bitmap: source, width: source.width, height: source.height, dataUrl, cropped: false};
	}

	const {sx, sy, sw, sh} = coverCrop(source.width, source.height);
	const canvas = new OffscreenCanvas(imageCropWidth, imageCropHeight);
	const ctx = canvas.getContext('2d')!;
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(source, sx, sy, sw, sh, 0, 0, imageCropWidth, imageCropHeight);
	const type = blob.type === 'image/png' ? 'image/png' : 'image/jpeg';
	const cropped = await canvas.convertToBlob({type, quality: 0.9});
	const bitmap = await createImageBitmap(cropped);
	source.close();
	return {bitmap, width: bitmap.width, height: bitmap.height, dataUrl: await blobToDataUrl(cropped), cropped: true};
};

/**
 * Downloads the thumbnails referenced by `imageUrl`, a few at a time, calling `onImageLoaded`
 * after each so the canvas can redraw. Failures are skipped silently — the slot just stays empty.
 */
export const loadNodeImages = async (nodes: NodeObject[], onImageLoaded: () => void, signal: AbortSignal) => {
	const queue = nodes.filter(node => node.imageUrl && !node.image);
	const cache = new Map<string, Promise<NodeObject['image']>>();

	const load = async (url: string): Promise<NodeObject['image']> => {
		const response = await fetch(url, {signal});
		if (!response.ok) {
			return undefined;
		}

		const blob = await response.blob();
		return cropImage(blob, await createImageBitmap(blob));
	};

	const worker = async () => {
		while (queue.length > 0 && !signal.aborted) {
			const node = queue.shift()!;
			const url = node.imageUrl!;
			if (!cache.has(url)) {
				cache.set(url, load(url).catch(() => undefined));
			}

			// eslint-disable-next-line no-await-in-loop
			const image = await cache.get(url);
			if (signal.aborted) {
				return;
			}

			if (image) {
				node.image = image;
				onImageLoaded();
			}
		}
	};

	await Promise.all(Array.from({length: imageFetchConcurrency}, async () => worker()));
};
