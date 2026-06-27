export const MessageType = {
  PING: 'PING',
  EXTRACT_PAGE: 'EXTRACT_PAGE',
  EXECUTE_ACTION: 'EXECUTE_ACTION',
  GET_STATE: 'GET_STATE',
  SCROLL_TO_ELEMENT: 'SCROLL_TO_ELEMENT',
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

export type ChromeMessage =
  | PingMessage
  | ExtractPageMessage
  | ExecuteActionMessage
  | GetStateMessage
  | ScrollToElementMessage;
