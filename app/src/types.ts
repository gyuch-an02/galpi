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
  /** the companion's cards, if they were made before */
  guide?: GuideData | null;
  /** when the paper was last being read (seconds since 1970) */
  lastRead?: number | null;
}

/** What a spot is in the paper's story; it only colours the story map. */
export type GuidePart = "question" | "method" | "result" | "other";

export interface Predict {
  before: string;
  question: string;
  options: string[];
  answer: number;
  result: string;
  reveal: string;
}

export interface GuideData {
  cards: { id: string; part: GuidePart; text: string }[];
  predict: Predict | null;
}

export interface AuthStatus {
  cli: string | null;
  loggedIn: boolean;
  authMethod?: string;
  reason: string | null;
  models?: Record<string, string>;
  /** what Claude Code tells about the signed-in account, when it says anything */
  account?: Partial<Record<"email" | "emailAddress" | "accountEmail" | "orgName" | "organizationName" | "subscriptionType", string>>;
  /** a sign-in started from Galpi: waiting (in the browser, or in Claude Code's own window), finished, or failed */
  signin?: { state: "idle" | "waiting" | "done" | "failed"; console?: boolean; error?: string };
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
  level: number;
  skimDone: boolean;
}

/** One of Galpi's own folders in the library. Folders never move the PDF files on disk. */
export interface Folder {
  id: number;
  name: string;
  parent: number | null;
  created: number;
}

/** An entry of the paper's reference list. */
export interface RefEntry {
  n: number;
  label: string | null;
  text: string;
  ids: { doi?: string; arxiv?: string };
  page: number;
  rects: number[][];
}

/** A place in the text that cites one or more entries ([3, 5–7] is one marker). */
export interface CitationMarker {
  page: number;
  rects: number[][];
  refs: number[];
  sid: string | null;
  /** where it stands in the sentence's text (engines from 0.1.33 on) */
  span?: [number, number] | null;
}

/** A cited paper as Semantic Scholar knows it. */
export interface ScholarPaper {
  paperId: string;
  title: string;
  year: number | null;
  venue: string;
  authors: string[];
  moreAuthors: number;
  abstract: string;
  tldr: string;
  citations: number;
  influential: number;
  pdf: string | null;
  pdfs?: string[];
  web: string | null;
  s2: string | null;
  doi: string | null;
  arxiv: string | null;
}

export interface ResolvedRef {
  n: number;
  label: string | null;
  text: string;
  paper: ScholarPaper | null;
  inLibrary?: string | null;
  error?: string;
  errorKind?: string;
}

export interface FeedSource {
  kind: "similar" | "keyword" | "cites";
  folder?: number | null;
  folderName?: string | null;
  keyword?: string;
  of?: string;
  ofSha?: string;
  influential?: boolean;
}

/** A paper in the daily feed. */
export interface FeedItem extends ScholarPaper {
  date: string | null;
  hook: string;
  reason: string;
  topic: string;
  explore: boolean;
  sources: FeedSource[];
  day: string;
  rank: number;
  state: "new" | "later" | "dismissed" | "added" | "expired";
  librarySha?: string;
  figures?: FigureInfo[];
  /** the paper told in a few cards; null when its abstract gives no story */
  story?: FeedStory | null;
}

export interface FeedStory {
  cover: string;
  cards: { kind: "problem" | "approach" | "finding"; head: string; text: string; figure?: number }[];
}

/** A figure saved for a feed paper. */
export interface FigureInfo {
  file: string;
  caption: string;
  w: number;
  h: number;
  part: number | null;
}

export interface FeedView {
  today: string;
  items: FeedItem[];
  later: FeedItem[];
  keywords: string[];
  profile: string;
  status: { state: "idle" | "building" | "error"; step: string; progress: number; error: string | null; added?: number };
  builtToday: boolean;
  canBuild: boolean;
  /** story cards are being written */
  telling?: boolean;
}

export interface ReadEvents {
  completed: string[];
  goalJustMet: boolean;
}

export interface Goal {
  kind: "section" | "minutes" | "skim";
  amount: number;
  weekends: boolean;
}

export interface TodayPick {
  sha: string;
  path: string;
  paperTitle: string;
  sec: string;
  secTitle: string;
  first: string;
  minutes: number;
  question: string | null;
  done: boolean;
  read: number;
}

export interface WeekStats {
  from: string;
  to: string;
  sections: number;
  minutes: number;
  papers: number;
  questions: number;
  quizzes: number;
  correct: number;
  reviews: number;
  daysMet: number;
}

export interface TodaySummary {
  goal: Goal;
  value: number;
  streak: { count: number; best: number; freezes: number; todayMet: boolean };
  calendar: { day: string; state: "met" | "freeze" | "rest" | "miss" | "today" }[];
  pick: TodayPick | null;
  reviewsDue: number;
  week: WeekStats;
  lastWeek: WeekStats;
  showRecap: boolean;
}

export interface ReviewItem {
  sha: string;
  qi: number;
  step: number;
  paperTitle: string;
  question: string;
  answer: string[];
  answerIds: string[];
}

export interface Quiz {
  sec: string;
  question: string;
  options: string[];
  answer: number;
  explanation: string;
  evidence: string[];
}

/** Reading today's section: which section, and what to think about first. */
export interface Session {
  sec: string;
  first: string;
  secTitle: string;
  question: string | null;
  minutes: number;
}

export type WholeTranslation = {
  state: "idle" | "running" | "done" | "error";
  done: number;
  total: number;
  error?: string | null;
  items: Record<string, string>;
};

/** a figure found in the open PDF: its number, page and box in PDF points */
export type FigureBox = { n: string; page: number; rect: [number, number, number, number]; caption: string };
export type EquationBox = { n: string; page: number; rect: [number, number, number, number] };
/** the figures, tables and numbered equations of the open paper, each with a G that explains it */
export type PaperObjects = { figures: FigureBox[]; tables: FigureBox[]; equations: EquationBox[]; /** sentences holding an equation, cut into words and equations */ math?: Record<string, ["text" | "eq", string][]> };
export type ObjectKind = "figure" | "table" | "equation";
export type EquationExplain = {
  n: string;
  what: string;
  symbols: { symbol: string; meaning: string }[];
  read: string;
  role: string;
  mentions: string[];
  around: string[];
};

/** a paper related to the open one, from Semantic Scholar */
export interface RelatedPaper extends ScholarPaper {
  /** the citation is one Semantic Scholar counts as influential: one paper builds on the other */
  strong: boolean;
  inLibrary: string | null;
}
export type RelatedKind = "similar" | "background" | "followup";
export type Related = {
  found: boolean;
  at: number;
  paper?: { paperId: string; title: string; year: number | null; citations: number };
  groups: { kind: RelatedKind; papers: RelatedPaper[] }[];
};
export type FigureExplain = { n: string; what: string; read: string; finding: string; caveat: string; mentions: string[] };

/** what one section does and what to take from it, made when the reader reaches it */
export type SectionExplain = { id: string; role: string; points: { text: string; ids: string[] }[]; watch: string; empty?: boolean };

/** phones that may use this PC's Galpi over Tailscale */
export type RemoteStatus = {
  enabled: boolean;
  listening: boolean;
  address: string | null;
  port: number;
  error: string | null;
  pc: string;
  devices: { id: string; name: string; created: number; lastSeen: number }[];
  code: { code: string; until: number } | null;
};

/** a note on the page: Claude's explanation or translation of a few sentences, and the questions asked in it */
export type Note = {
  id: string;
  /** explain and translate are on sentences; figure, table and equation hold the questions asked in that object's explanation */
  kind: "explain" | "translate" | "guide" | ObjectKind;
  /** the figure, table or equation number, for those kinds */
  n?: string;
  ids: string[];
  text?: string;
  items?: { id: string; ko: string }[] | null;
  /** questions asked in the note, each with its answer once it came */
  thread: { q: string; a?: string; error?: string }[];
  at: number;
  error?: string;
};

/** Finishing a paper: a bookmark's grade says how hard the paper was worked on. */
export type BookmarkGrade = "paper" | "ribbon" | "leather" | "gold";

export interface Bookmark {
  sha: string;
  title: string;
  memo: string;
  grade: BookmarkGrade;
  minutes: number;
  asked: number;
  /** how many times the questions were marked before all five were right */
  rounds: number;
  streak: number;
  at: number;
  inLibrary?: boolean;
}

export interface FinishQuestion {
  question: string;
  options: string[];
  solved: boolean;
  /** options picked wrongly so far */
  tried: number[];
  /** given once solved */
  answer?: number;
  explanation?: string;
  /** given once solved or tried: where the paper answers it */
  evidence?: string[];
}

export interface FinishQuiz {
  questions: FinishQuestion[];
  rounds: number;
  passed: boolean;
}

export interface Effort {
  minutes: number;
  estimate: number;
  asked: number;
  grade: BookmarkGrade;
  next?: { grade: BookmarkGrade; minutes: number; asked: number; either: boolean };
}

export interface FinishState {
  bookmark: Bookmark | null;
  quiz: FinishQuiz | null;
  effort: Effort;
}
