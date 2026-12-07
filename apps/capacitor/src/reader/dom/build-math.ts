import { MATH_ATTRIBUTES, MATH_TAGS, type MathNode } from "@lesefluss/core";

const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
const MAX_MATH_DEPTH = 32;
const mathTags = new Set<string>(MATH_TAGS);
const mathAttributes = new Set<string>(MATH_ATTRIBUTES);

/** Only allowlisted MathML tags and attributes; everything else in the node is dropped. */
export function buildMath(doc: Document, node: unknown, depth: number): Element | null {
	if (depth > MAX_MATH_DEPTH || !node || typeof node !== "object") return null;
	const { tag, attrs, children } = node as Partial<MathNode>;
	if (typeof tag !== "string" || !mathTags.has(tag)) return null;
	const el = doc.createElementNS(MATHML_NS, tag);
	if (attrs && typeof attrs === "object") {
		for (const [name, value] of Object.entries(attrs)) {
			if (mathAttributes.has(name) && typeof value === "string") el.setAttribute(name, value);
		}
	}
	if (Array.isArray(children)) {
		for (const child of children) {
			if (typeof child === "string") el.append(doc.createTextNode(child));
			else {
				const built = buildMath(doc, child, depth + 1);
				if (built) el.append(built);
			}
		}
	}
	return el;
}
