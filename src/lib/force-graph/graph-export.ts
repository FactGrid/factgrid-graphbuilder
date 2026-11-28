import {jsPDF} from 'jspdf';
import {svg2pdf} from 'svg2pdf.js';
import {lightPalette} from './palette';
import {arrowSizeBase, blockCornerRadius, exportFontFamily, imageCornerRadius} from './node-shape';
import type {GraphExportBounds, GraphExportLink, GraphExportNode, GraphExportPayload, Point} from './types';

const svgNs = 'http://www.w3.org/2000/svg';

const el = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}) => {
	const element = document.createElementNS(svgNs, tag) as SVGElementTagNameMap[K];
	for (const [key, value] of Object.entries(attributes)) {
		element.setAttribute(key, String(value));
	}

	return element;
};

const linkPoints = (link: GraphExportLink) => {
	if (link.sections) {
		return link.sections.map(([x, y]) => `${x},${y}`).join(' ');
	}

	return `${link.source.x},${link.source.y} ${link.target.x},${link.target.y}`;
};

const arrowWhRatio = 1.6;
const arrowVlenRatio = 0.2;

const getArrowPolygonPoints = (link: GraphExportLink, arrowLength: number) => {
	let start: Point;
	let end: Point;
	let endR: number;

	if (link.sections) {
		const [x1, y1] = link.sections[link.sections.length - 2];
		const [x2, y2] = link.sections[link.sections.length - 1];
		start = {x: x1, y: y1};
		end = {x: x2, y: y2};
		endR = 0;
	} else {
		start = {x: link.source.x, y: link.source.y};
		end = {x: link.target.x, y: link.target.y};
		endR = link.target.radius;
	}

	const arrowHalfWidth = arrowLength / arrowWhRatio / 2;

	const getCoordsAlongLine = (t: number) => ({
		x: (start.x * (1 - t)) + (end.x * t),
		y: (start.y * (1 - t)) + (end.y * t),
	});

	const lineLength = Math.sqrt(((end.x - start.x) ** 2) + ((end.y - start.y) ** 2));
	if (lineLength === 0) {
		return undefined;
	}

	const posAlongLine = lineLength - endR;
	const arrowHead = getCoordsAlongLine(posAlongLine / lineLength);
	const arrowTail = getCoordsAlongLine((posAlongLine - arrowLength) / lineLength);
	const arrowTailVertex = getCoordsAlongLine((posAlongLine - (arrowLength * (1 - arrowVlenRatio))) / lineLength);
	const cos = (arrowHead.y - arrowTail.y) / arrowLength;
	const sin = -(arrowHead.x - arrowTail.x) / arrowLength;

	const p1 = arrowHead;
	const p2 = {x: arrowTail.x + (arrowHalfWidth * cos), y: arrowTail.y + (arrowHalfWidth * sin)};
	const p3 = arrowTailVertex;
	const p4 = {x: arrowTail.x - (arrowHalfWidth * cos), y: arrowTail.y - (arrowHalfWidth * sin)};

	return [p1, p2, p3, p4].map(p => `${p.x},${p.y}`).join(' ');
};

const addLinksAndArrows = (
	svg: SVGSVGElement,
	links: GraphExportLink[],
	color: string,
	width: number,
	arrowLength: number,
) => {
	if (width === 0 || links.length === 0) {
		return;
	}

	const linksGroup = el('g', {fill: 'none', stroke: color, 'stroke-width': width});
	for (const link of links) {
		linksGroup.append(el('polyline', {points: linkPoints(link)}));
	}

	svg.append(linksGroup);

	const arrowsGroup = el('g', {fill: color, stroke: 'none'});
	for (const link of links) {
		const points = getArrowPolygonPoints(link, arrowLength);
		if (points) {
			arrowsGroup.append(el('polygon', {points}));
		}
	}

	svg.append(arrowsGroup);
};

// The highlight palette colors are #rrggbbaa. 8-digit hex isn't reliably understood by svg2pdf.js,
// so split it into a plain color plus an explicit opacity attribute.
const splitHexAlpha = (color: string) => {
	if (/^#[\da-fA-F]{8}$/.test(color)) {
		return {color: color.slice(0, 7), opacity: Number.parseInt(color.slice(7, 9), 16) / 255};
	}

	return {color, opacity: 1};
};

const addHighlightLinks = (svg: SVGSVGElement, links: GraphExportLink[], highlightColor: string) => {
	if (links.length === 0) {
		return;
	}

	const {color, opacity} = splitHexAlpha(highlightColor);
	const group = el('g', {fill: 'none', stroke: color, 'stroke-opacity': opacity, 'stroke-width': 5});
	for (const link of links) {
		group.append(el('polyline', {points: linkPoints(link)}));
	}

	svg.append(group);
};

const addHighlightNodes = (svg: SVGSVGElement, nodes: GraphExportNode[], highlightColor: string, isPointShape: boolean, radius: number) => {
	if (nodes.length === 0) {
		return;
	}

	const {color, opacity} = splitHexAlpha(highlightColor);
	const group = el('g', {
		fill: color, 'fill-opacity': opacity, stroke: color, 'stroke-opacity': opacity, 'stroke-width': 5,
	});
	for (const node of nodes) {
		addNode(group, node, isPointShape, radius);
	}

	svg.append(group);
};

const addNode = (group: SVGGElement, node: GraphExportNode, isPointShape: boolean, radius = 0) => {
	if (isPointShape) {
		group.append(el('circle', {cx: node.x, cy: node.y, r: node.radius}));
	} else {
		group.append(el('rect', {
			x: node.x, y: node.y, width: node.textWidth + 10, height: node.textHeight + 10, ...(radius > 0 && {rx: radius, ry: radius}),
		}));
	}
};

const addNodesGroup = (svg: SVGSVGElement, nodes: GraphExportNode[], attributes: Record<string, string | number>, isPointShape: boolean, radius: number) => {
	if (nodes.length === 0) {
		return;
	}

	const group = el('g', attributes);
	for (const node of nodes) {
		addNode(group, node, isPointShape, radius);
	}

	svg.append(group);
};

// Image slots of block nodes: the (pre-cropped) image clipped to a rounded rectangle, a light
// placeholder where no image could be loaded, and a faint hairline border around each.
const addImages = (svg: SVGSVGElement, nodes: GraphExportNode[], radius: number) => {
	const slotted = nodes.filter(node => node.imageSlot);
	if (slotted.length === 0) {
		return;
	}

	const defs = el('defs');
	const group = el('g');
	const border = splitHexAlpha(lightPalette.imageBorderColor);
	for (const [index, node] of slotted.entries()) {
		const slot = node.imageSlot!;
		const corner: Record<string, number> = radius > 0 ? {rx: radius, ry: radius} : {};
		if (node.image) {
			const clipId = `image-clip-${index}`;
			const clipPath = el('clipPath', {id: clipId});
			clipPath.append(el('rect', {x: slot.x, y: slot.y, width: slot.width, height: slot.height, ...corner}));
			defs.append(clipPath);

			const image = el('image', {
				x: slot.x,
				y: slot.y,
				width: slot.width,
				height: slot.height,
				preserveAspectRatio: node.image.cropped ? 'none' : 'xMidYMid slice',
				'clip-path': `url(#${clipId})`,
			});
			image.setAttribute('href', node.image.dataUrl);
			// Older SVG consumers only understand the xlink variant.
			image.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', node.image.dataUrl);
			group.append(image);
		} else {
			group.append(el('rect', {
				x: slot.x, y: slot.y, width: slot.width, height: slot.height, fill: lightPalette.imagePlaceholderColor, ...corner,
			}));
		}

		group.append(el('rect', {
			x: slot.x + 0.5,
			y: slot.y + 0.5,
			width: slot.width - 1,
			height: slot.height - 1,
			fill: 'none',
			stroke: border.color,
			'stroke-opacity': border.opacity,
			'stroke-width': 1,
			...corner,
		}));
	}

	svg.append(defs);
	svg.append(group);
};

/**
 * Builds a standalone SVG element mirroring GraphEngine's canvas rendering
 * (src/lib/force-graph/graph-engine.ts paintCanvas), always in the light palette
 * regardless of the app's current theme, for use in file exports.
 */
// eslint-disable-next-line complexity
export const buildGraphSvg = (payload: GraphExportPayload, {transparent = false}: {transparent?: boolean} = {}): SVGSVGElement => {
	const {bounds, isPointShape, nodes, links, shortcutsColor, shortcutsWidth, refined} = payload;
	const labeledNodes = nodes.filter(node => node.showLabel);
	const radius = refined ? blockCornerRadius : 0;
	const p = lightPalette;

	const svg = el('svg', {
		xmlns: svgNs,
		viewBox: `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`,
		width: bounds.width,
		height: bounds.height,
	});

	if (!transparent) {
		svg.append(el('rect', {
			x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, fill: p.backgroundColor,
		}));
	}

	const arrowSize = arrowSizeBase(isPointShape, refined);
	const nonShortcutLinks = links.filter(link => !link.isShortcut);
	const shortcutLinks = links.filter(link => link.isShortcut);

	addLinksAndArrows(svg, nonShortcutLinks, refined ? p.refinedLinksColor : p.linksColor, 1, arrowSize);
	addLinksAndArrows(svg, shortcutLinks, shortcutsColor, shortcutsWidth, arrowSize * Math.sqrt(shortcutsWidth));

	// Highlight fields are only present when the export was requested with highlights.
	addHighlightLinks(svg, links.filter(link => link.highlightForward), p.forwardHighlightColor);
	addHighlightLinks(svg, links.filter(link => link.highlightReverse), p.reverseHighlightColor);

	const otherNodes = nodes.filter(node => !node.isRoot);
	const rootNodes = nodes.filter(node => node.isRoot);
	if (refined) {
		// Fill, then a thin outline — SVG's default paint order, matching the canvas.
		addNodesGroup(svg, otherNodes, {
			fill: isPointShape ? p.refinedPointFill : p.refinedBlockFill,
			stroke: isPointShape ? p.backgroundColor : p.refinedBlockStroke,
			'stroke-width': isPointShape ? 1.5 : 1,
		}, isPointShape, radius);
		addNodesGroup(svg, rootNodes, {
			fill: isPointShape ? p.rootNodePointFill : p.refinedRootBlockFill,
			stroke: isPointShape ? p.backgroundColor : p.rootStrokeColor,
			'stroke-width': 1.5,
		}, isPointShape, radius);
	} else {
		addNodesGroup(svg, otherNodes, {
			fill: isPointShape ? p.pointFill : p.blockFill, stroke: p.nodeStrokeColor, 'stroke-width': 2,
		}, isPointShape, 0);
		addNodesGroup(svg, rootNodes, {
			fill: isPointShape ? p.rootNodePointFill : p.rootNodeBlockFill, stroke: p.nodeStrokeColor, 'stroke-width': 2,
		}, isPointShape, 0);
	}

	addHighlightNodes(svg, nodes.filter(node => node.highlightForward), p.forwardHighlightColor, isPointShape, radius);
	addHighlightNodes(svg, nodes.filter(node => node.highlightReverse), p.reverseHighlightColor, isPointShape, radius);
	addNodesGroup(svg, nodes.filter(node => node.isHighlightSource), {
		fill: 'none', stroke: p.highlightSourceColor, 'stroke-width': refined ? 2 : 3,
	}, isPointShape, radius);

	if (!isPointShape) {
		addImages(svg, nodes, refined ? imageCornerRadius : 0);
	}

	if (labeledNodes.length > 0) {
		// `dominant-baseline` (hanging/middle) isn't reliably honored by svg2pdf.js, which falls
		// back to the default alphabetic baseline — so the label y-coordinates below are computed
		// as an alphabetic-baseline equivalent directly, instead of relying on dominant-baseline,
		// to render identically in both the browser (SVG) and svg2pdf.js (PDF).
		const fontSize = refined ? 11 : 10;
		const pointBaselineOffset = fontSize * 0.35;
		const blockBaselineOffset = fontSize * 0.8;
		const labelsGroup = el('g', {
			'font-family': exportFontFamily,
			'font-size': fontSize,
			...(refined && {'font-weight': 500}),
			fill: p.textFillColor,
		});

		for (const node of labeledNodes) {
			const x = isPointShape ? node.x + node.radius + 1 + (refined ? 2 : 0) : node.textX!;
			const y = isPointShape ? node.y + pointBaselineOffset : node.labelY! + blockBaselineOffset;

			// `paint-order: stroke` (draw the halo stroke behind the fill) isn't reliably honored by
			// svg2pdf.js either — it falls back to the default fill-then-stroke order, which paints the
			// white halo *over* the dark fill and makes the text look blank. Two separate elements (a
			// stroke-only halo appended first, the fill text appended after) rely on plain DOM paint
			// order instead, so it renders identically in the browser (SVG) and svg2pdf.js (PDF).
			if (isPointShape) {
				const halo = el('text', {x, y, 'text-anchor': 'start'});
				halo.setAttribute('fill', 'none');
				halo.setAttribute('stroke', p.textStrokeColor);
				halo.setAttribute('stroke-width', refined ? '2' : '3');
				halo.setAttribute('stroke-linejoin', 'round');
				halo.textContent = node.label;
				labelsGroup.append(halo);
			}

			const text = el('text', {x, y, 'text-anchor': 'start'});
			text.textContent = node.label;
			labelsGroup.append(text);
		}

		svg.append(labelsGroup);

		const detailNodes = isPointShape ? [] : labeledNodes.filter(node => node.details && node.details.length > 0);
		if (detailNodes.length > 0) {
			const detailBaselineOffset = 10 * 0.8;
			const detailsGroup = el('g', {
				'font-family': exportFontFamily,
				'font-size': 10,
				fill: p.detailTextColor,
			});
			for (const node of detailNodes) {
				for (const line of node.details!) {
					const text = el('text', {x: node.textX!, y: line.y + detailBaselineOffset, 'text-anchor': 'start'});
					text.textContent = line.text;
					detailsGroup.append(text);
				}
			}

			svg.append(detailsGroup);
		}
	}

	return svg;
};

const triggerDownload = (blob: Blob, filename: string) => {
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
};

export const downloadGraphSvg = (svg: SVGSVGElement, filename: string) => {
	const source = new XMLSerializer().serializeToString(svg);
	const blob = new Blob([source], {type: 'image/svg+xml;charset=utf-8'});
	triggerDownload(blob, filename);
};

// jsPDF caps every page side at 14400 user units and silently crops anything larger, which for a
// big graph left only its top-left corner in the file. Scale the drawing down to fit instead.
const maxPdfPageSide = 14_400;

export const downloadGraphPdf = async (svg: SVGSVGElement, bounds: GraphExportBounds, filename: string) => {
	const scale = Math.min(1, maxPdfPageSide / bounds.width, maxPdfPageSide / bounds.height);
	const width = bounds.width * scale;
	const height = bounds.height * scale;

	const pdf = new jsPDF({
		orientation: width >= height ? 'landscape' : 'portrait',
		unit: 'pt',
		format: [width, height],
		compress: true,
	});

	await svg2pdf(svg, pdf, {x: 0, y: 0, width, height});
	pdf.save(filename);
};

// Browsers refuse (or silently blank) canvases beyond roughly 16k px per side / ~268M px total;
// stay well inside that. The 2× default keeps text crisp for normal-sized graphs.
const maxPngSide = 16_000;
const maxPngPixels = 100_000_000;

export const downloadGraphPng = async (svg: SVGSVGElement, bounds: GraphExportBounds, filename: string) => {
	let scale = Math.min(2, maxPngSide / bounds.width, maxPngSide / bounds.height);
	scale = Math.min(scale, Math.sqrt(maxPngPixels / (bounds.width * bounds.height)));
	const width = Math.max(1, Math.round(bounds.width * scale));
	const height = Math.max(1, Math.round(bounds.height * scale));

	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	const source = new XMLSerializer().serializeToString(svg);
	const svgUrl = URL.createObjectURL(new Blob([source], {type: 'image/svg+xml;charset=utf-8'}));

	try {
		const image = new Image();
		image.decoding = 'async';
		await new Promise<void>((resolve, reject) => {
			image.addEventListener('load', () => {
				resolve();
			});
			image.addEventListener('error', () => {
				reject(new Error('Could not render the graph to an image'));
			});
			image.src = svgUrl;
		});

		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d');
		if (!ctx) {
			throw new Error('Canvas 2D context unavailable');
		}

		ctx.drawImage(image, 0, 0, width, height);
		const blob = await new Promise<Blob | null>(resolve => {
			canvas.toBlob(resolve, 'image/png');
		});
		if (!blob) {
			throw new Error('Could not encode the PNG (the graph may be too large)');
		}

		triggerDownload(blob, filename);
	} finally {
		URL.revokeObjectURL(svgUrl);
	}
};
