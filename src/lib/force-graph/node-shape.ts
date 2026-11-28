import type {NodeObject, NodeShape} from './types';

// Geometry and typography of nodes, shared by the canvas renderer, the layout engines (which size
// block nodes as textWidth + 10 by textHeight + 10) and the SVG/PDF/PNG export.
//
// Two styles: "refined" for regular graphs (rounded boxes, more padding, medium-weight labels,
// detail lines, image slot), and "compact" for large graphs — the original,
// cheaper-to-draw style, where tens of thousands of nodes make draw cost matter most.
//
//   ╭─────────────────────────────╮
//   │ ┌─────┐ Label               │   padX / padY around the content
//   │ │ img │ Detail line 1       │
//   │ │     │ Detail line 2       │
//   │ └─────┘                     │
//   ╰─────────────────────────────╯

const fontStack = 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif';

export const compactLabelFont = `10px ${fontStack}`;
export const refinedLabelFont = `500 11px ${fontStack}`;
export const detailFont = `10px ${fontStack}`;
export const exportFontFamily = 'ui-sans-serif, system-ui, -apple-system, Arial, sans-serif';

export const blockCornerRadius = 3;
export const imageCornerRadius = 2;

export const detailLineHeight = 12;
export const imageSlotWidth = 40;
export const imageSlotHeight = 50;
export const imageGap = 7;

// The layouts already add 5px on each side (the "+ 10") — anything beyond that is folded into
// textWidth/textHeight, so none of the layout code needs to know about styles.
const layoutPadding = 5;

type BoxGeometry = {padX: number; padY: number; labelHeight: number; separatorGap: number; refined: boolean};

const compactBox: BoxGeometry = {padX: 5, padY: 5, labelHeight: 10, separatorGap: 2, refined: false};
const refinedBox: BoxGeometry = {padX: 8, padY: 6, labelHeight: 12, separatorGap: 3, refined: true};

const boxOf = (node: NodeObject) => node.box ?? compactBox;

export const hasImageSlot = (node: NodeObject) => node.imageUrl !== undefined;

// Offsets from the node's top-left corner (block shape).
export const textOffsetX = (node: NodeObject) => boxOf(node).padX + (hasImageSlot(node) ? imageSlotWidth + imageGap : 0);
export const labelOffsetY = (node: NodeObject) => boxOf(node).padY;
export const detailOffsetY = (node: NodeObject, index: number) => {
	const box = boxOf(node);
	return box.padY + box.labelHeight + box.separatorGap + (index * detailLineHeight);
};

export const imageSlotOffset = (node: NodeObject) => ({dx: boxOf(node).padX, dy: boxOf(node).padY});

export const isRefined = (node: NodeObject) => boxOf(node).refined;

// Sets a node's shape along with the box size the layout engines work with. Detail lines and the
// image slot only apply to blocks — points keep just the label (details go to the tooltip there).
export const setNodeShape = (node: NodeObject, shape: NodeShape, refined: boolean) => {
	node.shape = shape;
	const box = refined ? refinedBox : compactBox;
	node.box = box;

	if (shape === 'point') {
		node.textWidth = node.labelWidth;
		node.textHeight = 10;
		return;
	}

	const details = node.details ?? [];
	let contentWidth = node.labelWidth;
	for (const width of node.detailWidths ?? []) {
		contentWidth = Math.max(contentWidth, width);
	}

	let contentHeight = box.labelHeight + (details.length > 0 ? box.separatorGap + (details.length * detailLineHeight) : 0);

	if (hasImageSlot(node)) {
		contentWidth += imageSlotWidth + imageGap;
		contentHeight = Math.max(contentHeight, imageSlotHeight);
	}

	node.textWidth = contentWidth + (2 * (box.padX - layoutPadding));
	node.textHeight = contentHeight + (2 * (box.padY - layoutPadding));
};

// Output size of the cropped image (4:5, like the slot) — 3x the slot for sharp zoom and print.
export const imageCropWidth = imageSlotWidth * 3;
export const imageCropHeight = imageSlotHeight * 3;

// Source rectangle for a "cover" crop to the slot's aspect ratio. Horizontally centered;
// vertically anchored at the upper third, so faces in portraits stay in the frame.
export const coverCrop = (imageWidth: number, imageHeight: number) => {
	const scale = Math.max(imageSlotWidth / imageWidth, imageSlotHeight / imageHeight);
	const sw = imageSlotWidth / scale;
	const sh = imageSlotHeight / scale;
	return {sx: (imageWidth - sw) / 2, sy: (imageHeight - sh) / 3, sw, sh};
};

// Arrowhead length per style: the refined style uses smaller heads to match its finer lines.
export const arrowSizeBase = (isPoint: boolean, refined: boolean) => {
	if (refined) {
		return isPoint ? 9 : 7;
	}

	return isPoint ? 13 : 8;
};
