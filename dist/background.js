//#region src/background/index.ts
chrome.action.onClicked.addListener((tab) => {
	if (tab.windowId !== void 0) chrome.sidePanel.open({ windowId: tab.windowId });
});
chrome.commands.onCommand.addListener((command) => {
	if (command === "open-side-panel") {
		chrome.tabs.query({
			active: true,
			currentWindow: true
		}, (tabs) => {
			const windowId = tabs[0]?.windowId;
			if (windowId !== void 0) chrome.sidePanel.open({ windowId });
		});
		return;
	}
	const type = {
		"open-mic": "OPEN_MIC",
		"open-qna": "OPEN_QNA",
		"toggle-sr-mode": "TOGGLE_SR_MODE"
	}[command];
	if (type) chrome.tabs.query({
		active: true,
		currentWindow: true
	}, (tabs) => {
		const windowId = tabs[0]?.windowId;
		if (windowId !== void 0) chrome.sidePanel.open({ windowId }).then(() => {
			setTimeout(() => {
				chrome.runtime.sendMessage({ type }).catch(() => {});
			}, 150);
		}).catch(() => {
			chrome.runtime.sendMessage({ type }).catch(() => {});
		});
	});
});
function broadcastPageNavigated(tabId, url) {
	const msg = {
		type: "PAGE_NAVIGATED",
		url,
		tabId
	};
	chrome.runtime.sendMessage(msg).catch(() => {});
}
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
	if (details.frameId !== 0) return;
	const { tabId, url } = details;
	setTimeout(() => broadcastPageNavigated(tabId, url), 300);
	setTimeout(() => broadcastPageNavigated(tabId, url), 1300);
});
chrome.webNavigation.onCompleted.addListener((details) => {
	if (details.frameId !== 0) return;
	const { tabId, url } = details;
	setTimeout(() => broadcastPageNavigated(tabId, url), 300);
});
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	chrome.tabs.query({
		active: true,
		lastFocusedWindow: true
	}, (tabs) => {
		const tabId = tabs[0]?.id;
		if (tabId === void 0) {
			sendResponse({
				success: false,
				message: "No active tab found"
			});
			return;
		}
		chrome.tabs.sendMessage(tabId, message, sendResponse);
	});
	return true;
});
//#endregion
