(function() {
	//#region src/content/extraction/domTree.ts
	var CHROME_SELECTOR = [
		"nav",
		"[role=\"navigation\"]",
		"aside",
		"[role=\"complementary\"]",
		"footer",
		"[role=\"contentinfo\"]",
		"#toc",
		".vector-toc",
		".mw-portlet",
		".navbox",
		".navtable",
		".sidebar",
		".catlinks",
		".printfooter",
		".mw-indicators",
		".mw-editsection",
		".mw-jump-link",
		".mw-cite-backlink",
		"#p-lang-btn"
	].join(", ");
	function isInsideChrome(el) {
		return el.closest(CHROME_SELECTOR) !== null;
	}
	function isElementVisible(el) {
		const htmlEl = el;
		if (htmlEl.offsetWidth === 0 || htmlEl.offsetHeight === 0) return false;
		const style = getComputedStyle(el);
		if (style.visibility === "hidden") return false;
		if (style.display === "none") return false;
		return true;
	}
	function isTopElement(el) {
		if (el.getRootNode() !== document) return true;
		const rect = el.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) return false;
		const cx = rect.left + rect.width / 2;
		const cy = rect.top + rect.height / 2;
		const checkPoint = (x, y) => {
			if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
			const top = document.elementFromPoint(x, y);
			return top !== null && el.contains(top);
		};
		return checkPoint(cx, cy) || checkPoint(rect.left + 1, rect.top + 1) || checkPoint(rect.right - 1, rect.bottom - 1);
	}
	var INTERACTIVE_TAGS = new Set([
		"a",
		"button",
		"input",
		"select",
		"textarea",
		"details",
		"summary",
		"label"
	]);
	var INTERACTIVE_ROLES = new Set([
		"button",
		"link",
		"menuitem",
		"menuitemradio",
		"menuitemcheckbox",
		"radio",
		"checkbox",
		"tab",
		"switch",
		"combobox",
		"searchbox",
		"textbox",
		"listbox",
		"option"
	]);
	function isInteractiveElement(el) {
		if (el.getAttribute("aria-hidden") === "true") return false;
		const tag = el.tagName.toLowerCase();
		const style = getComputedStyle(el);
		if (tag !== "html" && tag !== "body" && style.cursor === "pointer") return true;
		if (INTERACTIVE_TAGS.has(tag)) {
			const inp = el;
			if (inp.disabled) return false;
			if (inp.readOnly && tag === "input") return false;
			if (el.inert) return false;
			if (style.cursor === "not-allowed") return false;
			return true;
		}
		const role = el.getAttribute("role");
		if (role && INTERACTIVE_ROLES.has(role)) return true;
		if (el.getAttribute("contenteditable") === "true" || el.isContentEditable) return true;
		if (el.hasAttribute("onclick")) return true;
		if (typeof el.onclick === "function") return true;
		return false;
	}
	function* walkAll(root) {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
		let node = walker.nextNode();
		while (node) {
			yield node;
			if (node.shadowRoot) yield* walkAll(node.shadowRoot);
			node = walker.nextNode();
		}
	}
	function getContentRoot() {
		for (const sel of [
			"div.mw-parser-output",
			"main",
			"[role=\"main\"]",
			"#mw-content-text",
			"#bodyContent",
			"article",
			".content"
		]) {
			const el = document.querySelector(sel);
			if (el) return el;
		}
		return document.body;
	}
	//#endregion
	//#region src/content/extraction/elements.ts
	var SELF_LABELING_TAGS = new Set([
		"a",
		"button",
		"input",
		"select",
		"textarea",
		"label",
		"summary"
	]);
	var FORM_OR_LINK_TAGS = new Set([
		"a",
		"button",
		"input",
		"select",
		"textarea"
	]);
	function getExplicitLabel(el) {
		return el.getAttribute("aria-label")?.trim() || el.getAttribute("aria-labelledby")?.trim() || el.getAttribute("placeholder")?.trim() || el.getAttribute("title")?.trim() || "";
	}
	function getDirectText(el) {
		let text = "";
		for (const child of Array.from(el.childNodes)) if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? "";
		return text.trim();
	}
	function isSelfLabeled(el) {
		if (getExplicitLabel(el)) return true;
		const tag = el.tagName.toLowerCase();
		if (SELF_LABELING_TAGS.has(tag)) return getDirectText(el).length > 0;
		if (el.getAttribute("role")) return getDirectText(el).length > 0;
		return false;
	}
	function isFormOrLink(el) {
		return FORM_OR_LINK_TAGS.has(el.tagName.toLowerCase());
	}
	function getElementPriority(el) {
		if (isSelfLabeled(el)) return 0;
		if (isFormOrLink(el)) return 1;
		if (el.getAttribute("role")) return 2;
		return 3;
	}
	function deduplicateElements(elements) {
		const elSet = new Set(elements);
		return elements.filter((el) => {
			if (isFormOrLink(el)) return true;
			if (isSelfLabeled(el)) return true;
			for (let anc = el.parentElement; anc; anc = anc.parentElement) if (elSet.has(anc) && isSelfLabeled(anc)) return false;
			for (const other of elSet) if (other !== el && el.contains(other) && isSelfLabeled(other)) return false;
			return true;
		});
	}
	function filterNoise(elements) {
		const elSet = new Set(elements);
		return elements.filter((el) => {
			if (isFormOrLink(el)) return true;
			if (isSelfLabeled(el)) return true;
			if (el.getAttribute("role")) return true;
			for (const other of elSet) if (other !== el && el.contains(other)) return false;
			return true;
		});
	}
	function rankAndCap(elements, cap) {
		if (elements.length <= cap) return elements;
		const withMeta = elements.map((el, docIdx) => ({
			el,
			docIdx,
			priority: getElementPriority(el)
		}));
		withMeta.sort((a, b) => a.priority - b.priority || a.docIdx - b.docIdx);
		const kept = withMeta.slice(0, cap);
		kept.sort((a, b) => a.docIdx - b.docIdx);
		return kept.map(({ el }) => el);
	}
	function collectInteractive(root, out) {
		for (const node of walkAll(root)) if (isElementVisible(node) && isInteractiveElement(node) && isTopElement(node)) out.push(node);
	}
	function buildElementMap() {
		const raw = [];
		collectInteractive(document.body, raw);
		const final = rankAndCap(filterNoise(deduplicateElements(raw)), 40);
		const map = /* @__PURE__ */ new Map();
		final.forEach((el, i) => map.set(i, el));
		return map;
	}
	function resolveAriaLabelledBy(el) {
		const raw = el.getAttribute("aria-labelledby");
		if (!raw) return "";
		return raw.trim().split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").filter(Boolean).join(" ");
	}
	function getElementText(el) {
		return el.getAttribute("aria-label") || resolveAriaLabelledBy(el) || el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent?.trim().slice(0, 80) || el.getAttribute("name") || el.getAttribute("type") || "";
	}
	function mapToIndexedElements(map) {
		const result = [];
		for (const [index, el] of map) result.push({
			index,
			tag: el.tagName.toLowerCase(),
			text: getElementText(el),
			role: el.getAttribute("role"),
			type: el.getAttribute("type"),
			ref: el
		});
		return result;
	}
	//#endregion
	//#region src/content/extraction/headings.ts
	function getXPath(el) {
		const parts = [];
		let current = el;
		while (current && current.tagName.toLowerCase() !== "body") {
			parts.unshift(current.tagName.toLowerCase());
			current = current.parentElement;
		}
		return parts.join("/");
	}
	function normalizeText(text) {
		return text.trim().replace(/\s+/g, " ").slice(0, 200);
	}
	function getCleanText(el) {
		const clone = el.cloneNode(true);
		clone.querySelectorAll(".mw-editsection").forEach((n) => n.remove());
		return normalizeText(clone.innerText || clone.textContent || "");
	}
	function isHeadingVisible(el) {
		if (el.closest("[aria-hidden=\"true\"]") !== null) return false;
		if (el.closest(".sr-only, .visually-hidden, .screen-reader-only, .screen-reader-text, .a11y-hidden, .offscreen, .wp-reader-text") !== null) return false;
		const style = getComputedStyle(el);
		if (style.display === "none" || style.visibility === "hidden") return false;
		const rawText = (el.textContent ?? "").trim();
		if (/^\[[^\]]{1,40}\]$/.test(rawText)) return false;
		return true;
	}
	var headingCacheRoot = null;
	var headingCacheUrl = "";
	var headingCacheValue = [];
	function extractHeadings() {
		const root = getContentRoot();
		const url = location.href;
		if (root === headingCacheRoot && url === headingCacheUrl) return headingCacheValue;
		const headings = [];
		const seen = /* @__PURE__ */ new Set();
		const candidates = [];
		for (const el of Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6"))) if (!seen.has(el)) {
			seen.add(el);
			candidates.push(el);
		}
		for (const el of Array.from(document.querySelectorAll(".mw-heading h1,.mw-heading h2,.mw-heading h3,.mw-heading h4,.mw-heading h5,.mw-heading h6"))) if (!seen.has(el)) {
			seen.add(el);
			candidates.push(el);
		}
		const HEADING_TAG_RE = /^h[1-6]$/i;
		for (const el of walkAll(document.body)) if (HEADING_TAG_RE.test(el.tagName) && !seen.has(el)) {
			seen.add(el);
			candidates.push(el);
		}
		for (const el of candidates) {
			if (isInsideChrome(el)) continue;
			if (!isHeadingVisible(el)) continue;
			const text = getCleanText(el);
			if (!text) continue;
			headings.push({
				level: parseInt(el.tagName[1], 10),
				text,
				xpath: getXPath(el),
				...el.id ? { elementId: el.id } : {}
			});
		}
		headingCacheRoot = root;
		headingCacheUrl = url;
		headingCacheValue = headings;
		return headings;
	}
	//#endregion
	//#region src/content/extraction/segments.ts
	var SEGMENT_TAGS = new Set([
		"p",
		"li",
		"td",
		"blockquote",
		"dd",
		"dt",
		"figcaption"
	]);
	var HEADING_RE = /^h[1-6]$/;
	var MAX_SEGMENTS = 200;
	var segmentCacheRoot = null;
	var segmentCacheUrl = "";
	var segmentCacheValue = [];
	function getSegmentRoot() {
		const contentRoot = getContentRoot();
		if (contentRoot.querySelectorAll("p").length > 0) return contentRoot;
		const main = document.querySelector("main") || document.querySelector("[role=\"main\"]");
		if (main && main.querySelectorAll("p").length > 0) return main;
		return contentRoot;
	}
	function extractSegments(headings) {
		const root = getSegmentRoot();
		const url = location.href;
		if (root === segmentCacheRoot && url === segmentCacheUrl) return segmentCacheValue;
		const raw = [];
		let currentHeading = null;
		let order = 0;
		for (const node of walkAll(root)) {
			const tag = node.tagName.toLowerCase();
			if (HEADING_RE.test(tag) && !isInsideChrome(node)) currentHeading = {
				text: getCleanText(node),
				level: parseInt(tag[1], 10),
				xpath: getXPath(node)
			};
			else if (SEGMENT_TAGS.has(tag) && !isInsideChrome(node)) {
				const text = normalizeText(node.innerText || node.textContent || "");
				if (text) raw.push({
					seg: {
						tag,
						text,
						xpath: getXPath(node),
						parentHeading: currentHeading ? { ...currentHeading } : null
					},
					isProse: tag === "p" || tag === "blockquote",
					order: order++
				});
			}
		}
		const prose = raw.filter((r) => r.isProse).sort((a, b) => a.order - b.order);
		const rest = raw.filter((r) => !r.isProse).sort((a, b) => a.order - b.order);
		const segments = [...prose, ...rest].slice(0, MAX_SEGMENTS).sort((a, b) => a.order - b.order).map((r) => r.seg);
		console.log("[ScreenAgent:diag] segments — prose:", prose.length, "| other:", rest.length, "| kept:", segments.length);
		segmentCacheRoot = root;
		segmentCacheUrl = url;
		segmentCacheValue = segments;
		return segments;
	}
	//#endregion
	//#region src/content/actions/click.ts
	function waitMs(ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
	function getElementLabel(el) {
		const ariaLabel = el.getAttribute("aria-label");
		if (ariaLabel) return ariaLabel;
		const labelledBy = el.getAttribute("aria-labelledby");
		if (labelledBy) {
			const text = labelledBy.trim().split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").filter(Boolean).join(" ");
			if (text) return text;
		}
		return el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent?.trim().slice(0, 80) || el.getAttribute("name") || el.getAttribute("type") || el.tagName.toLowerCase();
	}
	async function clickElement(el) {
		if (el.hasAttribute("disabled") || el.disabled === true) return {
			success: false,
			message: `"${getElementLabel(el)}" is currently disabled`
		};
		el.scrollIntoView({
			behavior: "auto",
			block: "center"
		});
		await waitMs(100);
		el.dispatchEvent(new MouseEvent("mouseenter", {
			bubbles: true,
			cancelable: true
		}));
		el.dispatchEvent(new MouseEvent("mouseover", {
			bubbles: true,
			cancelable: true
		}));
		el.dispatchEvent(new MouseEvent("mousedown", {
			bubbles: true,
			cancelable: true,
			button: 0
		}));
		el.focus();
		el.dispatchEvent(new MouseEvent("mouseup", {
			bubbles: true,
			cancelable: true,
			button: 0
		}));
		el.dispatchEvent(new MouseEvent("click", {
			bubbles: true,
			cancelable: true,
			button: 0
		}));
		await waitMs(200);
		return {
			success: true,
			message: `Clicked "${getElementLabel(el)}"`
		};
	}
	//#endregion
	//#region src/content/actions/fill.ts
	var TEXT_TYPES = new Set([
		"text",
		"email",
		"number",
		"tel",
		"password",
		"search",
		"url",
		"date",
		"month",
		"week",
		"time"
	]);
	async function fillElement(el, value) {
		const isTextInput = el instanceof HTMLInputElement && TEXT_TYPES.has(el.type || "text");
		const isTextArea = el instanceof HTMLTextAreaElement;
		const isContentEditable = el.isContentEditable;
		if (!isTextInput && !isTextArea && !isContentEditable) {
			console.log("[ScreenAgent:fill] REJECT — not a fillable field", "\n  tagName:", el.tagName, "\n  type:", el.type, "\n  role:", el.getAttribute("role"), "\n  contenteditable attr:", el.getAttribute("contenteditable"), "\n  isContentEditable:", el.isContentEditable, "\n  instanceof HTMLInputElement:", el instanceof HTMLInputElement, "\n  instanceof HTMLTextAreaElement:", el instanceof HTMLTextAreaElement, "\n  label:", getElementLabel(el));
			return {
				success: false,
				message: "Element is not a fillable text field"
			};
		}
		await clickElement(el);
		if (isContentEditable) {
			el.innerText = value;
			el.dispatchEvent(new InputEvent("input", {
				bubbles: true,
				inputType: "insertText",
				data: value
			}));
			el.dispatchEvent(new Event("change", { bubbles: true }));
		} else {
			const proto = isTextArea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
			Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
			el.dispatchEvent(new Event("input", { bubbles: true }));
			el.dispatchEvent(new Event("change", { bubbles: true }));
		}
		const finalValue = isContentEditable ? el.innerText.trim() : el.value;
		if (!isContentEditable && finalValue !== value) return {
			success: false,
			message: `Field accepted "${finalValue}" instead of "${value}" (may have validation)`
		};
		return {
			success: true,
			message: `Filled "${getElementLabel(el)}" with "${value}"`
		};
	}
	//#endregion
	//#region src/content/actions/scroll.ts
	async function scrollPage(down, pixels) {
		const amount = !pixels || pixels <= 0 ? Math.round(window.innerHeight * .8) : pixels;
		const before = window.scrollY;
		window.scrollBy({
			top: down ? amount : -amount,
			behavior: "smooth"
		});
		await waitMs(300);
		const after = window.scrollY;
		if (Math.abs(after - before) < 2) return {
			success: false,
			message: down ? "Already at the bottom of the page" : "Already at the top of the page"
		};
		return {
			success: true,
			message: `Scrolled ${down ? "down" : "up"}`
		};
	}
	//#endregion
	//#region src/content/actions/search.ts
	async function searchAndSubmit(el, query) {
		const fillResult = await fillElement(el, query);
		if (!fillResult.success) return fillResult;
		const form = el.closest("form");
		if (form) if (typeof form.requestSubmit === "function") form.requestSubmit();
		else form.submit();
		else {
			el.dispatchEvent(new KeyboardEvent("keydown", {
				key: "Enter",
				code: "Enter",
				keyCode: 13,
				bubbles: true,
				cancelable: true
			}));
			el.dispatchEvent(new KeyboardEvent("keyup", {
				key: "Enter",
				code: "Enter",
				keyCode: 13,
				bubbles: true,
				cancelable: true
			}));
		}
		await waitMs(300);
		return {
			success: true,
			message: `Searching for "${query}"`
		};
	}
	//#endregion
	//#region src/content/resolver.ts
	function getElementByIndex(map, index) {
		const el = map.get(index);
		if (el === void 0) throw new Error(`No element at index ${index}`);
		if (!(el instanceof HTMLElement)) throw new Error(`Element at index ${index} is not an HTMLElement`);
		return el;
	}
	//#endregion
	//#region src/shared/messages.ts
	var MessageType = {
		PING: "PING",
		EXTRACT_PAGE: "EXTRACT_PAGE",
		EXECUTE_ACTION: "EXECUTE_ACTION",
		GET_STATE: "GET_STATE",
		SCROLL_TO_ELEMENT: "SCROLL_TO_ELEMENT",
		PAGE_NAVIGATED: "PAGE_NAVIGATED"
	};
	//#endregion
	//#region src/content/index.ts
	if (window._screenAgentLoaded) throw new Error("Screen Agent content script already loaded");
	window._screenAgentLoaded = true;
	var activeElementMap = /* @__PURE__ */ new Map();
	chrome.runtime.onMessage.addListener((_message, _sender, sendResponse) => {
		handleMessage(_message).then(sendResponse).catch((err) => sendResponse({
			success: false,
			message: String(err)
		}));
		return true;
	});
	async function handleMessage(message) {
		if (!isPlainObject(message)) return {
			success: false,
			message: "Invalid message format"
		};
		const msg = message;
		switch (msg.type) {
			case MessageType.PING: return { ok: true };
			case MessageType.EXTRACT_PAGE: {
				console.log("[ScreenAgent] EXTRACT_PAGE on URL:", location.href, "contentRoot:", getContentRoot().className || getContentRoot().tagName);
				activeElementMap = buildElementMap();
				const indexed = mapToIndexedElements(activeElementMap);
				const headings = extractHeadings();
				const segments = extractSegments(headings);
				console.log("[ScreenAgent] headings:", headings);
				console.log("[ScreenAgent] first 10 segments:", segments.slice(0, 10));
				return {
					url: location.href,
					title: document.title,
					elements: indexed.map(({ index, tag, text, role, type }) => ({
						index,
						tag,
						text,
						role,
						type
					})),
					headings,
					segments
				};
			}
			case MessageType.EXECUTE_ACTION:
				if (activeElementMap.size === 0) return {
					success: false,
					message: "Page not extracted yet — send EXTRACT_PAGE first"
				};
				if (!isPlainObject(msg.params) || typeof msg.tool !== "string") return {
					success: false,
					message: "Malformed EXECUTE_ACTION message"
				};
				{
					const idx = msg.params.index;
					if (idx !== void 0) {
						const resolvedEl = activeElementMap.get(idx);
						console.log("[ScreenAgent:content] EXECUTE_ACTION", "\n  tool:", msg.tool, "\n  index:", idx, "\n  → resolved:", resolvedEl ? `<${resolvedEl.tagName.toLowerCase()}> type="${resolvedEl.type ?? ""}" role="${resolvedEl.getAttribute("role") ?? ""}" text="${resolvedEl.textContent?.trim().slice(0, 40) ?? ""}"` : "NOT FOUND in activeElementMap", "\n  activeElementMap size:", activeElementMap.size);
					} else console.log("[ScreenAgent:content] EXECUTE_ACTION tool:", msg.tool, "params:", msg.params);
				}
				return await dispatchAction(msg.tool, msg.params);
			case MessageType.GET_STATE: return {
				url: location.href,
				title: document.title
			};
			case MessageType.SCROLL_TO_ELEMENT: {
				const m = message;
				const elementId = m.elementId;
				const xpath = m.xpath;
				let target = null;
				if (elementId) target = document.getElementById(elementId);
				if (!target && xpath) try {
					target = document.evaluate(xpath, document.body, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
				} catch {}
				if (!target) return {
					success: false,
					message: "Section not found on this page"
				};
				target.scrollIntoView({
					behavior: "smooth",
					block: "start"
				});
				return {
					success: true,
					message: "Scrolled to section"
				};
			}
			default: return {
				success: false,
				message: `Unknown message type: ${String(msg.type)}`
			};
		}
	}
	async function dispatchAction(tool, params) {
		try {
			switch (tool) {
				case "click_element": return await clickElement(getElementByIndex(activeElementMap, params.index));
				case "input_text": return await fillElement(getElementByIndex(activeElementMap, params.index), params.text);
				case "search": return await searchAndSubmit(getElementByIndex(activeElementMap, params.index), params.query);
				case "scroll": return await scrollPage(params.down, params.pixels);
				default: return {
					success: false,
					message: `"${tool}" is not a DOM action tool`
				};
			}
		} catch (err) {
			return {
				success: false,
				message: String(err)
			};
		}
	}
	function isPlainObject(val) {
		return typeof val === "object" && val !== null && !Array.isArray(val);
	}
	{
		const _DBG_TAGS = new Set([
			"a",
			"button",
			"input",
			"select",
			"textarea",
			"details",
			"summary",
			"label"
		]);
		const _DBG_ROLES = new Set([
			"button",
			"link",
			"menuitem",
			"menuitemradio",
			"menuitemcheckbox",
			"radio",
			"checkbox",
			"tab",
			"switch",
			"combobox",
			"searchbox",
			"textbox",
			"listbox",
			"option"
		]);
		const _whyInteractive = (el) => {
			const tag = el.tagName.toLowerCase();
			const style = getComputedStyle(el);
			if (tag !== "html" && tag !== "body" && style.cursor === "pointer") return "cursor:pointer";
			if (_DBG_TAGS.has(tag)) return "tag";
			const role = el.getAttribute("role");
			if (role && _DBG_ROLES.has(role)) return "aria-role";
			const htmlEl = el;
			if (el.getAttribute("contenteditable") === "true" || htmlEl.isContentEditable) return "contenteditable";
			if (el.hasAttribute("onclick") || typeof htmlEl.onclick === "function") return "onclick";
			return "unknown";
		};
		const _runDebugExtraction = () => {
			const map = buildElementMap();
			const indexed = mapToIndexedElements(map);
			const counts = {
				"cursor:pointer": 0,
				tag: 0,
				"aria-role": 0,
				contenteditable: 0,
				onclick: 0,
				unknown: 0
			};
			const rows = indexed.map(({ index, tag, text, type }) => {
				const why = _whyInteractive(map.get(index));
				counts[why] = (counts[why] ?? 0) + 1;
				return {
					index,
					tag,
					type: type ?? "-",
					label: text.slice(0, 50),
					why
				};
			});
			console.group("[ScreenAgent] __debugExtraction()");
			console.log("Total elements found:", indexed.length);
			console.log("Detection breakdown:", { ...counts });
			console.table(rows);
			console.groupEnd();
			return {
				total: indexed.length,
				counts,
				elements: rows
			};
		};
		window.__debugExtraction = _runDebugExtraction;
		window.addEventListener("message", (event) => {
			if (event.source !== window) return;
			if (event.data?.type === "ScreenAgent:debugExtraction") _runDebugExtraction();
		});
	}
	//#endregion
})();
