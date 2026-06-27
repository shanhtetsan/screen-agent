export interface IndexedElement {
  index: number;
  tag: string;
  text: string;
  role: string | null;
  type: string | null;
  ref: Element;
}

export interface Heading {
  level: number;
  text: string;
  xpath: string;
  elementId?: string;
}

export interface Segment {
  tag: string;
  text: string;
  xpath: string;
  parentHeading: { text: string; level: number; xpath: string } | null;
}

export interface PageData {
  url: string;
  title: string;
  elements: IndexedElement[];
  headings: Heading[];
  segments: Segment[];
}

export interface AgentStep {
  tool: string;
  params: Record<string, unknown>;
  result: { success: boolean; message: string };
}

export type ToolResult = { success: boolean; message: string };