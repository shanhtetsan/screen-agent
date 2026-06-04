//#region src/background/background.js
chrome.action.onClicked.addListener((tab) => {
	chrome.sidePanel.open({ windowId: tab.windowId });
});
var extractionCache = /* @__PURE__ */ new Map();
var analyzeDebounce = /* @__PURE__ */ new Map();
var TIER2_REANALYZE_MIN_MS = 2e4;
var lastTier2ContentAnalyzeOkAt = /* @__PURE__ */ new Map();
var tier2AnalyzeInFlight = /* @__PURE__ */ new Set();
function isExtractableUrl(url) {
	return url && !url.startsWith("chrome://") && !url.startsWith("chrome-extension://") && !url.startsWith("about:") && !url.startsWith("edge://") && !url.startsWith("file://");
}
/**
* Unified analysis trigger.
* Injects content script if needed, extracts with retry, broadcasts PAGE_UPDATED.
* Replaces the old triggerExtraction so every code path is consistent.
*/
async function analyzeTab(tabId, reason, { forceFresh = false } = {}) {
	try {
		const tab = await chrome.tabs.get(tabId);
		if (!isExtractableUrl(tab.url)) return {
			pageData: null,
			fromCache: false,
			wasAnalyzedBefore: false
		};
		const cached = extractionCache.get(tabId);
		const wasAnalyzedBefore = !!(cached?.url === tab.url);
		if (reason === "tab_activated" && cached?.url === tab.url) {
			chrome.runtime.sendMessage({
				type: "PAGE_UPDATED",
				tabId,
				pageData: cached.pageData,
				fromCache: true,
				wasAnalyzedBefore: true
			}).catch(() => {});
			return {
				pageData: cached.pageData,
				fromCache: true,
				wasAnalyzedBefore: true
			};
		}
		if (!forceFresh && cached?.url === tab.url && Date.now() - cached.timestamp < 3e3) {
			chrome.runtime.sendMessage({
				type: "PAGE_UPDATED",
				tabId,
				pageData: cached.pageData,
				fromCache: true
			}).catch(() => {});
			if (reason === "content_updated") lastTier2ContentAnalyzeOkAt.set(tabId, Date.now());
			return {
				pageData: cached.pageData,
				fromCache: true,
				wasAnalyzedBefore
			};
		}
		try {
			await chrome.scripting.executeScript({
				target: { tabId },
				files: ["content.js"]
			});
		} catch (e) {}
		await new Promise((r) => setTimeout(r, 300));
		let pageData = null;
		for (let attempt = 0; attempt < 3; attempt++) try {
			const response = await new Promise((resolve, reject) => {
				chrome.tabs.sendMessage(tabId, { type: "EXTRACT_PAGE" }, (resp) => {
					if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
					else resolve(resp);
				});
			});
			if (response?.data) {
				pageData = response.data;
				break;
			}
		} catch (e) {
			await new Promise((r) => setTimeout(r, 400));
		}
		if (!pageData) {
			chrome.runtime.sendMessage({
				type: "ANALYSIS_FAILED",
				tabId,
				reason: "extraction_failed"
			}).catch(() => {});
			console.warn("[ScreenAgent] extraction failed after 3 attempts", {
				tabId,
				reason
			});
			return {
				pageData: null,
				fromCache: false,
				wasAnalyzedBefore
			};
		}
		const analyzedAt = Date.now();
		extractionCache.set(tabId, {
			url: tab.url,
			pageData,
			timestamp: analyzedAt
		});
		if (reason === "content_updated") lastTier2ContentAnalyzeOkAt.set(tabId, analyzedAt);
		else lastTier2ContentAnalyzeOkAt.delete(tabId);
		chrome.runtime.sendMessage({
			type: "PAGE_UPDATED",
			tabId,
			pageData,
			url: tab.url,
			reason
		}).catch(() => {});
		return {
			pageData,
			fromCache: false,
			wasAnalyzedBefore
		};
	} catch (e) {}
	return {
		pageData: null,
		fromCache: false,
		wasAnalyzedBefore: false
	};
}
var pageLoadSettle = /* @__PURE__ */ new Map();
function scheduleBrightspaceSettlePasses(tabId, url) {
	if (!/brightspace|\/d2l\//i.test(url || "")) return;
	const token = Date.now();
	pageLoadSettle.set(tabId, token);
	for (const delayMs of [2e3, 5e3]) setTimeout(() => {
		if (pageLoadSettle.get(tabId) !== token) return;
		extractionCache.delete(tabId);
		analyzeTab(tabId, "page_settled");
	}, delayMs);
}
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
	if (changeInfo.status !== "complete") return;
	analyzeTab(tabId, "page_loaded");
	scheduleBrightspaceSettlePasses(tabId, tab?.url);
});
var spaNavigating = /* @__PURE__ */ new Map();
chrome.webNavigation.onHistoryStateUpdated.addListener(({ tabId, frameId, url }) => {
	if (frameId !== 0) return;
	chrome.tabs.query({
		active: true,
		currentWindow: true
	}, (tabs) => {
		if (tabs[0]?.id !== tabId) return;
		const navTimestamp = Date.now();
		spaNavigating.set(tabId, navTimestamp);
		extractionCache.delete(tabId);
		analyzeTab(tabId, "spa_navigation");
		if (/brightspace|\/d2l\//i.test(url || "")) setTimeout(() => {
			if (spaNavigating.get(tabId) !== navTimestamp) return;
			extractionCache.delete(tabId);
			analyzeTab(tabId, "spa_settled");
		}, 2e3);
	});
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
	chrome.tabs.get(tabId, (tab) => {
		if (chrome.runtime.lastError || !isExtractableUrl(tab?.url)) return;
		chrome.runtime.sendMessage({
			type: "TAB_SWITCHED",
			tabId
		}).catch(() => {});
		analyzeTab(tabId, "tab_activated");
	});
});
chrome.tabs.onRemoved.addListener((tabId) => {
	extractionCache.delete(tabId);
	analyzeDebounce.delete(tabId);
	spaNavigating.delete(tabId);
	pageLoadSettle.delete(tabId);
	lastTier2ContentAnalyzeOkAt.delete(tabId);
	tier2AnalyzeInFlight.delete(tabId);
});
chrome.runtime.onInstalled.addListener(async (details) => {
	if (details.reason === "install" || details.reason === "update") {
		const tabs = await chrome.tabs.query({});
		for (const tab of tabs) {
			if (!isExtractableUrl(tab.url)) continue;
			chrome.scripting.executeScript({
				target: { tabId: tab.id },
				func: () => {
					window.__screenAgentInjected = false;
				}
			}).then(() => chrome.scripting.executeScript({
				target: { tabId: tab.id },
				files: ["content.js"]
			})).catch(() => {});
		}
	}
	if (details.reason !== "install") return;
	const [tab] = await chrome.tabs.query({
		active: true,
		currentWindow: true
	});
	if (tab?.windowId) chrome.sidePanel.open({ windowId: tab.windowId });
});
chrome.commands.onCommand.addListener((command) => {
	if (command === "open-side-panel") chrome.tabs.query({
		active: true,
		currentWindow: true
	}, (tabs) => {
		if (tabs[0]?.windowId) chrome.sidePanel.open({ windowId: tabs[0].windowId });
	});
	if (command === "open-qna") chrome.tabs.query({
		active: true,
		currentWindow: true
	}, (tabs) => {
		if (!tabs[0]?.windowId) return;
		chrome.sidePanel.open({ windowId: tabs[0].windowId });
		setTimeout(() => {
			chrome.runtime.sendMessage({ type: "open-qna" }).catch(() => {});
		}, 300);
	});
	if (command === "activate-voice") chrome.tabs.query({
		active: true,
		currentWindow: true
	}, (tabs) => {
		if (!tabs[0]?.id) return;
		chrome.tabs.sendMessage(tabs[0].id, { type: "ACTIVATE_VOICE" }).catch(() => {});
	});
	if (command === "toggle-sr-mode") chrome.runtime.sendMessage({ type: "toggle-sr-mode" }).catch(() => {});
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
	if (msg.type === "REQUEST_CURRENT_PAGE") {
		chrome.tabs.query({
			active: true,
			currentWindow: true
		}, async (tabs) => {
			if (!tabs[0]?.id) {
				sendResponse({
					ok: false,
					pageData: null,
					error: "No active tab"
				});
				return;
			}
			const analysis = await analyzeTab(tabs[0].id, "panel_opened");
			sendResponse({
				ok: !!analysis.pageData,
				pending: false,
				tabId: tabs[0].id,
				pageData: analysis.pageData ?? null,
				fromCache: !!analysis.fromCache,
				wasAnalyzedBefore: !!analysis.wasAnalyzedBefore,
				shouldAnnounce: true
			});
		});
		return true;
	}
	if (msg.type === "CONTENT_MUTATED" && sender.tab) {
		const tabId = sender.tab.id;
		const lastSpa = spaNavigating.get(tabId);
		if (lastSpa && Date.now() - lastSpa < 5e3) {
			console.log("[Background-Debug] Content change received", {
				tabId,
				sinceLastExtract: ((c) => c ? Date.now() - c.timestamp : null)(extractionCache.get(tabId)),
				willTriggerStale: false,
				willTriggerSilentReextract: false,
				tierChosen: "tier0-spa-suppressed"
			});
			return;
		}
		const cached = extractionCache.get(tabId);
		const age = cached ? Date.now() - cached.timestamp : Infinity;
		if (age < 2e3) {
			console.log("[Background-Debug] Content change received", {
				tabId,
				sinceLastExtract: age,
				willTriggerStale: false,
				willTriggerSilentReextract: false,
				tierChosen: "tier1-settling-suppressed"
			});
			return;
		}
		if (age < 3e4) {
			const nowMs = Date.now();
			const lastOk = lastTier2ContentAnalyzeOkAt.get(tabId);
			if (tier2AnalyzeInFlight.has(tabId) || lastOk !== void 0 && nowMs - lastOk < TIER2_REANALYZE_MIN_MS) {
				console.log("[Background-Debug] Content change received", {
					tabId,
					sinceLastExtract: age,
					willTriggerStale: false,
					willTriggerSilentReextract: false,
					tierChosen: "tier2-rate-limited-suppressed"
				});
				return;
			}
			console.log("[Background-Debug] Content change received", {
				tabId,
				sinceLastExtract: age,
				willTriggerStale: false,
				willTriggerSilentReextract: true,
				tierChosen: "tier2-silent-reextract"
			});
			tier2AnalyzeInFlight.add(tabId);
			analyzeTab(tabId, "content_updated").finally(() => {
				tier2AnalyzeInFlight.delete(tabId);
			});
			return;
		}
		console.log("[Background-Debug] Content change received", {
			tabId,
			sinceLastExtract: age,
			willTriggerStale: true,
			willTriggerSilentReextract: false,
			tierChosen: "tier3-stale-banner"
		});
		chrome.runtime.sendMessage({
			type: "PAGE_STALE",
			tabId,
			url: msg.url
		}).catch(() => {});
		return;
	}
	if (msg.target === "content") {
		chrome.tabs.query({
			active: true,
			currentWindow: true
		}, (tabs) => {
			if (!tabs[0]?.id) {
				sendResponse({
					ok: false,
					error: "No active tab"
				});
				return;
			}
			chrome.tabs.sendMessage(tabs[0].id, msg, (resp) => {
				if (chrome.runtime.lastError) sendResponse({
					ok: false,
					error: chrome.runtime.lastError.message
				});
				else sendResponse(resp);
			});
		});
		return true;
	}
	if (msg.type === "ACTIVATE_VOICE") {
		chrome.runtime.sendMessage({ type: "ACTIVATE_VOICE" }).catch(() => {});
		return;
	}
	if (msg.type === "FETCH_PREVIEW") {
		fetchPagePreview(msg.url).then((data) => sendResponse({
			ok: !!data,
			data
		}));
		return true;
	}
	if (msg.type === "OPEN_MIC_PERMISSION") {
		chrome.tabs.create({ url: chrome.runtime.getURL("mic-permission.html") });
		return;
	}
});
async function fetchPagePreview(url) {
	return new Promise(async (resolve) => {
		let tabId = null;
		let resolved = false;
		function finish(data) {
			if (resolved) return;
			resolved = true;
			if (tabId !== null) chrome.tabs.remove(tabId).catch(() => {});
			resolve(data);
		}
		const timeout = setTimeout(() => finish(null), 15e3);
		try {
			tabId = (await chrome.tabs.create({
				url,
				active: false
			})).id;
			chrome.tabs.onUpdated.addListener(function listener(id, info) {
				if (id !== tabId || info.status !== "complete") return;
				chrome.tabs.onUpdated.removeListener(listener);
				chrome.scripting.executeScript({
					target: { tabId },
					files: ["content.js"]
				}, () => {
					if (chrome.runtime.lastError) {
						clearTimeout(timeout);
						finish(null);
						return;
					}
					setTimeout(() => {
						chrome.tabs.sendMessage(tabId, { type: "EXTRACT_PAGE" }, (resp) => {
							clearTimeout(timeout);
							finish(chrome.runtime.lastError || !resp?.ok ? null : resp.data);
						});
					}, 500);
				});
			});
		} catch (e) {
			clearTimeout(timeout);
			finish(null);
		}
	});
}
//#endregion
