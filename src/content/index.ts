import { buildElementMap, mapToIndexedElements } from './extraction/elements';
import { getContentRoot } from './extraction/domTree';
import { extractHeadings, findNearestHeadingText } from './extraction/headings';
import { extractSegments } from './extraction/segments';
import { clickElement } from './actions/click';
import { fillElement } from './actions/fill';
import { scrollPage } from './actions/scroll';
import { searchAndSubmit } from './actions/search';
import { getElementByIndex } from './resolver';
import { MessageType } from '../shared/messages';

// Set to true to log extraction results in the page console for debugging.
const DEBUG_EXTRACTION = true;
// Temporary diagnostic flag for action-dispatch logging — flip to false once resolved.
const DEBUG_ACTIONS = true;

// Prevent double-registration when executeScript injects this file into a tab
// that already has it running (e.g. after a failed PING from a crashed instance).
type GuardedWindow = Window & { _screenAgentLoaded?: boolean };
if ((window as GuardedWindow)._screenAgentLoaded) {
  // Already running — bail before registering a second listener.
  throw new Error('Screen Agent content script already loaded');
}
(window as GuardedWindow)._screenAgentLoaded = true;

// Module-level map — rebuilt on every EXTRACT_PAGE, reused by EXECUTE_ACTION.
// Holds DOM refs and must never be serialized over Chrome messages.
let activeElementMap: Map<number, Element> = new Map();

chrome.runtime.onMessage.addListener((_message, _sender, sendResponse) => {
  handleMessage(_message)
    .then(sendResponse)
    .catch(err => sendResponse({ success: false, message: String(err) }));
  return true; // keep channel open for async response
});

async function handleMessage(message: unknown): Promise<unknown> {
  if (!isPlainObject(message)) {
    return { success: false, message: 'Invalid message format' };
  }

  const msg = message as { type: unknown; tool?: string; params?: unknown };

  switch (msg.type) {
    case MessageType.PING:
      return { ok: true };

    case MessageType.EXTRACT_PAGE: {
      console.log('[ScreenAgent] EXTRACT_PAGE on URL:', location.href, 'contentRoot:', getContentRoot().className || getContentRoot().tagName);
      activeElementMap = buildElementMap();
      const indexed = mapToIndexedElements(activeElementMap);
      const headings = extractHeadings();
      const segments = extractSegments(headings);
      if (DEBUG_EXTRACTION) {
        console.log('[ScreenAgent] headings:', headings);
        console.log('[ScreenAgent] first 10 segments:', segments.slice(0, 10));
      }
      return {
        url: location.href,
        title: document.title,
        // Omit ref — Element is not serializable over Chrome messages
        elements: indexed.map(({ index, tag, text, role, type }) => ({
          index, tag, text, role, type,
        })),
        headings,
        segments,
      };
    }

    case MessageType.EXECUTE_ACTION: {
      if (activeElementMap.size === 0) {
        return { success: false, message: 'Page not extracted yet — send EXTRACT_PAGE first' };
      }
      if (!isPlainObject(msg.params) || typeof msg.tool !== 'string') {
        return { success: false, message: 'Malformed EXECUTE_ACTION message' };
      }
      if (DEBUG_ACTIONS) {
        const params = msg.params as Record<string, unknown>;
        const idx = params.index as number | undefined;
        if (idx !== undefined) {
          const resolvedEl = activeElementMap.get(idx);
          console.log(
            '[ScreenAgent:content] EXECUTE_ACTION',
            '\n  tool:', msg.tool,
            '\n  index:', idx,
            '\n  → resolved:', resolvedEl
              ? `<${resolvedEl.tagName.toLowerCase()}>`
                + ` type="${(resolvedEl as HTMLInputElement).type ?? ''}"`
                + ` role="${resolvedEl.getAttribute('role') ?? ''}"`
                + ` text="${resolvedEl.textContent?.trim().slice(0, 40) ?? ''}"`
              : 'NOT FOUND in activeElementMap',
            '\n  activeElementMap size:', activeElementMap.size,
          );
        } else {
          console.log('[ScreenAgent:content] EXECUTE_ACTION tool:', msg.tool, 'params:', msg.params);
        }
      }
      return await dispatchAction(msg.tool, msg.params as Record<string, unknown>);
    }

    case MessageType.GET_STATE: {
      return { url: location.href, title: document.title };
    }

    case MessageType.WHERE_AM_I: {
      const headings = extractHeadings();
      return {
        url: location.href,
        title: document.title,
        nearestHeading: findNearestHeadingText(),
        sectionCount: headings.length,
      };
    }

    case MessageType.SCROLL_TO_ELEMENT: {
      const m = message as Record<string, unknown>;
      const elementId = m.elementId as string | undefined;
      const xpath = m.xpath as string | undefined;

      let target: HTMLElement | null = null;

      // getElementById is most reliable; Wikipedia headings always have meaningful ids.
      if (elementId) {
        target = document.getElementById(elementId);
      }

      // Fall back to body-relative xpath. getXPath() produces a path from body's
      // children downward — evaluate from document.body, NOT document.
      if (!target && xpath) {
        try {
          target = document.evaluate(
            xpath, document.body, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null,
          ).singleNodeValue as HTMLElement | null;
        } catch {
          // Malformed xpath — treat as not found
        }
      }

      if (!target) return { success: false, message: 'Section not found on this page' };
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return { success: true, message: 'Scrolled to section' };
    }

    default:
      return { success: false, message: `Unknown message type: ${String(msg.type)}` };
  }
}

async function dispatchAction(
  tool: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  try {
    switch (tool) {
      case 'click_element': {
        const el = getElementByIndex(activeElementMap, params.index as number);
        return await clickElement(el);
      }
      case 'input_text': {
        const el = getElementByIndex(activeElementMap, params.index as number);
        return await fillElement(el, params.text as string);
      }
      case 'search': {
        const el = getElementByIndex(activeElementMap, params.index as number);
        return await searchAndSubmit(el, params.query as string);
      }
      case 'scroll': {
        return await scrollPage(params.down as boolean, params.pixels as number);
      }
      default:
        return { success: false, message: `"${tool}" is not a DOM action tool` };
    }
  } catch (err) {
    return { success: false, message: String(err) };
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

// ── Live extraction debugger ───────────────────────────────────────────────────
// HOW TO INVOKE (two ways, because content scripts run in an isolated JS world):
//
// Option A — DevTools context switcher (no page cooperation needed):
//   Open DevTools → Console → click the "top" dropdown → choose the Screen Agent
//   content script context → then call: window.__debugExtraction()
//
// Option B — postMessage bridge (call directly from the page console):
//   window.postMessage({ type: 'ScreenAgent:debugExtraction' }, '*')
//   The content script receives this across the isolation boundary, runs the
//   extraction, and logs the result to the shared DevTools console.
//
// Output shows:
//   • total elements found in the interactive element map
//   • how many caught by each path: cursor:pointer, tag, aria-role, etc.
//   • index, tag, type, label, and detection reason for each element
//
// The cursor:pointer count is the one jsdom tests CANNOT verify. Check it on live
// pages — if it's 0 on a React/Vue-heavy site (Gmail, YouTube, Google Docs) when
// buttons and controls are present, isInteractiveElement's cursor path is broken.
if (DEBUG_EXTRACTION) {
  // Mirrors INTERACTIVE_TAGS and INTERACTIVE_ROLES from domTree.ts for reason lookup.
  // Duplicated here (not re-exported) so this entire block tree-shakes away cleanly
  // when DEBUG_EXTRACTION is false.
  const _DBG_TAGS = new Set([
    'a', 'button', 'input', 'select', 'textarea', 'details', 'summary', 'label',
  ]);
  const _DBG_ROLES = new Set([
    'button', 'link', 'menuitem', 'menuitemradio', 'menuitemcheckbox',
    'radio', 'checkbox', 'tab', 'switch', 'combobox', 'searchbox',
    'textbox', 'listbox', 'option',
  ]);

  // Mirrors the priority order of isInteractiveElement() to identify WHICH path
  // detected each element. Forensic reporting only — not re-filtering.
  const _whyInteractive = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const style = getComputedStyle(el);
    if (tag !== 'html' && tag !== 'body' && style.cursor === 'pointer') return 'cursor:pointer';
    if (_DBG_TAGS.has(tag)) return 'tag';
    const role = el.getAttribute('role');
    if (role && _DBG_ROLES.has(role)) return 'aria-role';
    const htmlEl = el as HTMLElement;
    if (el.getAttribute('contenteditable') === 'true' || htmlEl.isContentEditable) return 'contenteditable';
    if (el.hasAttribute('onclick') || typeof (htmlEl as HTMLElement & { onclick?: unknown }).onclick === 'function') return 'onclick';
    return 'unknown';
  };

  const _runDebugExtraction = (): object => {
    const map = buildElementMap();
    const indexed = mapToIndexedElements(map);
    const counts: Record<string, number> = {
      'cursor:pointer': 0, tag: 0, 'aria-role': 0, contenteditable: 0, onclick: 0, unknown: 0,
    };
    const rows = indexed.map(({ index, tag, text, type }) => {
      const el = map.get(index)!; // guaranteed: index came from this same map
      const why = _whyInteractive(el);
      counts[why] = (counts[why] ?? 0) + 1;
      return { index, tag, type: type ?? '-', label: text.slice(0, 50), why };
    });
    console.group('[ScreenAgent] __debugExtraction()');
    console.log('Total elements found:', indexed.length);
    console.log('Detection breakdown:', { ...counts });
    console.table(rows);
    console.groupEnd();
    return { total: indexed.length, counts, elements: rows };
  };

  // Option A: assign to the content script's window (use DevTools context switcher)
  (window as Window & { __debugExtraction?: () => object }).__debugExtraction =
    _runDebugExtraction;

  // Option B: postMessage bridge — crosses the isolated-world boundary.
  // The page console and the content script share window.postMessage/addEventListener
  // even though they have separate window objects. Calling
  //   window.postMessage({ type: 'ScreenAgent:debugExtraction' }, '*')
  // from the page console triggers _runDebugExtraction() in the content script,
  // whose console.log output appears in the same DevTools console panel.
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return; // ignore cross-frame messages
    if ((event.data as { type?: string })?.type === 'ScreenAgent:debugExtraction') {
      _runDebugExtraction();
    }
  });
}
