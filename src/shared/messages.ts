export const MessageType = {
  PING: 'PING',
  EXTRACT_PAGE: 'EXTRACT_PAGE',
  EXECUTE_ACTION: 'EXECUTE_ACTION',
  GET_STATE: 'GET_STATE',
  SCROLL_TO_ELEMENT: 'SCROLL_TO_ELEMENT',
  PAGE_NAVIGATED: 'PAGE_NAVIGATED',
  TAB_SWITCHED: 'TAB_SWITCHED',
  WHERE_AM_I: 'WHERE_AM_I',
} as const;

export type MessageTypeName = (typeof MessageType)[keyof typeof MessageType];

export interface PingMessage {
  type: typeof MessageType.PING;
}

export interface ExtractPageMessage {
  type: typeof MessageType.EXTRACT_PAGE;
}

export interface ExecuteActionMessage {
  type: typeof MessageType.EXECUTE_ACTION;
  tool: string;
  params: Record<string, unknown>;
}

export interface GetStateMessage {
  type: typeof MessageType.GET_STATE;
}

export interface ScrollToElementMessage {
  type: typeof MessageType.SCROLL_TO_ELEMENT;
  xpath: string;
  elementId?: string;
}

// Sent by the background service worker to the side panel when the active tab
// completes a navigation (hard load or SPA pushState). Two notifications are
// sent per SPA nav: one at 300 ms (initial settle) and one at 1300 ms (async
// web-component hydration). Universal — applies to all sites.
export interface PageNavigatedMessage {
  type: typeof MessageType.PAGE_NAVIGATED;
  url: string;
  tabId: number;
}

// Sent by the background service worker when the user switches to a different tab.
// The side panel uses this to restore that tab's conversation history.
export interface TabSwitchedMessage {
  type: typeof MessageType.TAB_SWITCHED;
  tabId: number;
}

export interface WhereAmIMessage {
  type: typeof MessageType.WHERE_AM_I;
}

// Response shape for WhereAmIMessage — deterministic, no-LLM orientation data.
export interface WhereAmIResult {
  url: string;
  title: string;
  nearestHeading: string | null;
  sectionCount: number;
}

export type ChromeMessage =
  | PingMessage
  | ExtractPageMessage
  | ExecuteActionMessage
  | GetStateMessage
  | ScrollToElementMessage
  | PageNavigatedMessage
  | TabSwitchedMessage
  | WhereAmIMessage;
