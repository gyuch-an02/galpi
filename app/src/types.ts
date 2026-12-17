export type Rect = [page: number, x0: number, y0: number, x1: number, y1: number];

export type SentenceKind = "title" | "front" | "heading" | "body" | "caption" | "reference";

export interface Sentence {
  id: string;
  page: number;
  text: string;
  kind: SentenceKind;
  section: string | null;
  rects: Rect[];
}

export interface Section {
  id: string;
  title: string;
  level: number;
  page: number;
  number: string | null;
}

export interface PaperMap {
  sha256: string;
  title: string;
  pages: [number, number][];
  sentences: Sentence[];
  sections: Section[];
}

export type Facet = "result" | "method" | "novelty" | "limitation";

export interface Analysis {
  core_claim: string;
  summary: { problem: string; method: string; findings: string; limits: string };
  sections: { id: string; gist: string; summary: string }[];
  questions: { question: string; answer_ids: string[] }[];
  highlights: { id: string; facet: Facet; level: 1 | 2 | 3 }[];
  terms: { term: string; id: string; definition: string; rects?: Rect[] }[];
}

export interface Message {
  id: number;
  role: "user" | "assistant";
  content: string;
  meta: { cites?: string[]; followups?: string[]; scope?: Scope; model?: string };
  pending?: boolean;
  error?: string;
}

export interface Scope {
  section?: string;
  sentences?: string[];
}

export interface OpenedPaper {
  sha: string;
  path: string;
  map: PaperMap;
  analysis: Analysis | null;
  reading: string | null;
  messages: Message[];
}

export interface AuthStatus {
  cli: string | null;
  loggedIn: boolean;
  authMethod?: string;
  reason: string | null;
  models?: Record<string, string>;
}

export interface RecentPaper {
  sha: string;
  path: string;
  title: string;
  opened: number;
  analyzed: boolean;
}

export interface LibraryPaper {
  sha: string;
  path: string;
  title: string;
  added: number;
  opened: number;
  analyzed: boolean;
  core_claim: string;
  progress: number;
  pages: number | null;
  exists: boolean;
  folder: number | null;
}

/** One of Galpi's own folders in the library. Folders never move the PDF files on disk. */
export interface Folder {
  id: number;
  name: string;
  parent: number | null;
  created: number;
}
