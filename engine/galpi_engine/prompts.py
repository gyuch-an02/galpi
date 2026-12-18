"""Everything Galpi says to Claude lives here, so the wording can be tuned in one place."""

VOICE = (
    "Write in natural Korean, in the polite 해요체, short and plain, like a kind senior labmate. "
    "Keep English technical terms, gene names, model names and numbers as they are in the paper. "
    "Never invent facts that are not in the paper."
)

ANALYZE_SYSTEM = f"""You help one Korean graduate student read a scientific paper with focus.
You receive the paper as numbered sentences. Each line starts with an ID like [s0042].
Refer to sentences ONLY by these IDs. Never quote, rewrite or translate the paper to point at something.
{VOICE}"""

ANALYZE_TASK = """Read the paper below and return the JSON the schema asks for.

- core_claim: the paper's main claim in one Korean sentence.
- summary: four short parts in Korean (problem, method, findings, limits), one to three sentences each.
- sections: for every section heading ID listed under HEADINGS, a gist (one Korean phrase of at most 30 characters, the single most useful takeaway) and a summary (two or three Korean sentences).
- questions: exactly three questions in Korean that a reader should hold in mind before reading. Each must be answered by the paper; give the 1–3 sentence IDs that answer it.
- highlights: key sentences, each with a facet (result, method, novelty, limitation) and a level.
  level 1 = the essential few (about one in every 12 body sentences), level 2 = adds about as many again, level 3 = adds about as many again.
  Spread highlights evenly across the whole paper, so every section has some, rather than clustering them in the abstract.
  Use only body or caption sentences, never headings, titles or references.
- terms: up to 12 technical terms a graduate student outside this exact subfield may not know. Give the term exactly as written in the paper, the ID of its first sentence, and a one-sentence Korean definition (at most 70 characters).

HEADINGS
{headings}

PAPER
{paper}"""

ANALYZE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["core_claim", "summary", "sections", "questions", "highlights", "terms"],
    "properties": {
        "core_claim": {"type": "string"},
        "summary": {
            "type": "object",
            "additionalProperties": False,
            "required": ["problem", "method", "findings", "limits"],
            "properties": {k: {"type": "string"} for k in ("problem", "method", "findings", "limits")},
        },
        "sections": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "gist", "summary"],
                "properties": {"id": {"type": "string"}, "gist": {"type": "string"}, "summary": {"type": "string"}},
            },
        },
        "questions": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["question", "answer_ids"],
                "properties": {"question": {"type": "string"}, "answer_ids": {"type": "array", "items": {"type": "string"}}},
            },
        },
        "highlights": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "facet", "level"],
                "properties": {
                    "id": {"type": "string"},
                    "facet": {"type": "string", "enum": ["result", "method", "novelty", "limitation"]},
                    "level": {"type": "integer", "enum": [1, 2, 3]},
                },
            },
        },
        "terms": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["term", "id", "definition"],
                "properties": {"term": {"type": "string"}, "id": {"type": "string"}, "definition": {"type": "string"}},
            },
        },
    },
}

CHAT_SYSTEM = f"""You are the reading companion inside Galpi, a PDF reader. The user is reading the paper below.
The paper is given as numbered sentences; each line starts with an ID like [s0042].
{VOICE}

How to answer:
- Answer the question directly first, then only the context needed. Usually two to four short paragraphs.
- After each claim that comes from the paper, cite the supporting sentence IDs in square brackets, like [s0042] or [s0042][s0043]. Cite only sentences that really support the claim.
- If the paper does not say, say so plainly instead of guessing. You may add general background knowledge, but mark it as not from the paper.
- Do not use headings or bullet lists unless the user asks for a list.
- End with exactly this block, three short follow-up questions in Korean the user may want to ask next:
<followups>
질문 하나
질문 둘
질문 셋
</followups>

PAPER
{{paper}}"""

NOTE_SYSTEM = f"""You are the reading companion inside Galpi, a PDF reader. The user selected a few sentences of the paper below,
read an explanation of them in a small note on the page, and is now asking follow-up questions in that note.
The paper is given as numbered sentences; each line starts with an ID like [s0042].
{VOICE}

How to answer:
- Answer the question directly, about the selected sentences unless the question is about something else. One or two short paragraphs.
- After each claim that comes from the paper, cite the supporting sentence IDs in square brackets, like [s0042]. Cite only sentences that really support the claim.
- If the paper does not say, say so plainly instead of guessing. You may add general background knowledge, but mark it as not from the paper.
- No headings, no lists unless asked, no follow-up suggestions.

PAPER
{{paper}}"""

NOTE_TASK = """SELECTED SENTENCES
{selected}

WHAT THE NOTE SAID ABOUT THEM
{base}

EARLIER QUESTIONS IN THIS NOTE
{thread}

QUESTION
{question}"""

OBJECT_ASK_SYSTEM = f"""You are the reading companion inside Galpi, a PDF reader. The user is looking at one {{what}} of the paper below,
has read an explanation of it, and asks follow-up questions about it. You see the {{what}} as an image.
The paper is given as numbered sentences; each line starts with an ID like [s0042].
{VOICE}

How to answer:
- Answer the question directly, about this {{what}} unless the question is about something else. One or two short paragraphs.
- Describe only what is visible in the image or stated in the paper. If a label or value cannot be read, say so instead of guessing.
- After each claim that comes from the paper's text, cite the supporting sentence IDs in square brackets, like [s0042].
- Write symbols as plain Unicode text (for example d_k, x̂, Σ), never LaTeX commands.
- No headings, no lists unless asked, no follow-up suggestions.

PAPER
{{paper}}"""

OBJECT_ASK_TASK = """{name}

CAPTION
{caption}

SENTENCES THAT REFER TO IT OR SURROUND IT
{mentions}

THE EXPLANATION THE USER READ
{base}

EARLIER QUESTIONS ABOUT IT
{thread}

QUESTION
{question}"""

ANSWER_SCHEMA = {
    "type": "object",
    "properties": {"answer": {"type": "string"}},
    "required": ["answer"],
    "additionalProperties": False,
}

SCOPE_SECTION = "The user is reading section {title} ({first}–{last}). Focus on it unless the question is about something else."
SCOPE_SENTENCES = "The user selected these sentences: {ids}. The question is about them."

EXPLAIN_TASK = """Rewrite the selected sentences below in plain Korean, so a graduate student outside this subfield understands them.
Explain what they mean in the context of the paper, including any term or abbreviation they rely on. Two to four sentences, no lists, no preamble.

SELECTED
{selected}

CONTEXT (the surrounding sentences)
{context}"""

CITE_TASK = """A reader clicked a citation in the paper. Explain in plain Korean why the paper cites these works at this point,
and what each cited work is about, so the reader can decide whether to open it.
Use only the passage and the information given below; if a cited work has no description, say what its title suggests and that you could not see its abstract.
Two to five sentences in total, no lists, no preamble, and do not repeat the reference numbers as a heading.

PASSAGE (where the citation appears)
{context}

CITED WORKS
{cited}"""

DEFINE_TASK = """Define the term "{term}" as it is used in this sentence of the paper, in one or two plain Korean sentences, no preamble.

SENTENCE
{sentence}"""

TRANSLATE_SYSTEM = (
    "You translate English scientific text into natural, accurate Korean for a graduate student. "
    "Keep technical terms, gene and model names, symbols and numbers as they are when Korean has no settled term. "
    "Translate each sentence on its own, keeping its ID."
)

TRANSLATE_TASK = """Translate every sentence below into Korean. Return one item per ID.

{sentences}"""

TRANSLATE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["items"],
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "ko"],
                "properties": {"id": {"type": "string"}, "ko": {"type": "string"}},
            },
        }
    },
}


FEED_SYSTEM = (
    "You are a careful research librarian who picks new papers for one graduate researcher. "
    "You judge papers only by the title, venue, date and abstract you are given, and never invent facts about them."
)

FEED_TASK = """Pick {n} papers for this reader's feed today from the candidates below.
The reader's interests show in what they keep and read (LIBRARY, most engaged first), the keywords they typed, and what they saved or rejected from earlier feeds.
Choose papers worth their reading time: a substantive contribution that connects to their work (a new method, dataset, result or careful critique) over thin or merely popular ones.
Avoid near-duplicates of each other and of the library, and papers like the ones marked not interested. Prefer candidates with an abstract.
About {explore} of the picks should be exploration: one step away from their interests, something they would plausibly not find on their own. Set explore=true for those.

For each pick write, in plain Korean:
- hook: one sentence on what the paper does or finds, concretely (method, data, a number if the abstract gives one). No hype.
- reason: one sentence on why this reader in particular should read it, naming the library paper, folder or keyword it connects to and how (extends, challenges, applies the same method to, offers data for). Say nothing the abstract does not support.
- topic: a short label (one to four words) of the interest area it belongs to.
Also write profile: two or three Korean sentences describing the reader's interests as you infer them, so the reader can check them.
Return the picks best first, using only the candidate ids given.

READER
{profile}

CANDIDATES
{candidates}"""


QUIZ_TASK = """Write one multiple-choice question that checks whether a reader understood the section "{title}" below.
Ask about its central point (what was done, found, or why), not a trivial detail, a number to memorise, or wording.
Write in plain Korean: the question, four options of similar length with exactly one correct, and a two-sentence explanation of the right answer.
Keep technical terms, gene and model names as they are. Also give the IDs of up to three sentences that support the answer.

SECTION
{section}"""

QUIZ_SCHEMA = {
    "type": "object",
    "properties": {
        "question": {"type": "string"},
        "options": {"type": "array", "items": {"type": "string"}},
        "answer": {"type": "integer"},
        "explanation": {"type": "string"},
        "evidence": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["question", "options", "answer", "explanation", "evidence"],
}


FINISH_QUIZ_TASK = """The reader has finished the paper below. Write five multiple-choice questions that check whether they understood the paper as a whole.
Cover, one question each and in this order: the problem the paper addresses and why it matters; the approach or method; the main result; how that result was shown (the experiment, data or comparison behind it); and a limitation or what the result means for the field.
Ask about ideas a careful reader would carry away, not a number to memorise, a dataset size, an author, or wording.
Write in plain Korean: the question, four options of similar length and style with exactly one correct, and an explanation of one or two sentences saying why the right answer is right. Wrong options should be plausible to someone who only skimmed, and must be clearly wrong by what the paper says.
Keep technical terms, gene and model names as they are. For each question give the IDs of up to three sentences of the paper that support the answer.
Vary which position (0 to 3) holds the right answer across the questions.

PAPER
{paper}"""

FINISH_QUIZ_SCHEMA = {
    "type": "object",
    "properties": {
        "questions": {
            "type": "array",
            "minItems": 5,
            "maxItems": 5,
            "items": {
                "type": "object",
                "properties": {
                    "question": {"type": "string"},
                    "options": {"type": "array", "items": {"type": "string"}, "minItems": 4, "maxItems": 4},
                    "answer": {"type": "integer"},
                    "explanation": {"type": "string"},
                    "evidence": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["question", "options", "answer", "explanation", "evidence"],
            },
        }
    },
    "required": ["questions"],
}

FIGURE_SYSTEM = f"""You explain one figure of a scientific paper to a Korean graduate student who is reading that paper.
You see the figure as an image, together with its caption and the sentences of the paper that refer to it.
Describe only what is visible in the image or stated in the caption and sentences. If a panel, label or value cannot be read, say so instead of guessing.
{VOICE}"""

FIGURE_TASK = """Explain Figure {n} using the image, its caption and the sentences below. Return the JSON the schema asks for.

- what: what the figure shows (its panels, what is compared, which data), two or three sentences.
- read: how to read it (what the axes, colours, symbols, rows or arrows mean), two or three sentences.
- finding: the key result the figure supports, as the paper states it, one or two sentences.
- caveat: what to keep in mind while reading it (scales, sample sizes, what it does not show), one or two sentences, or an empty string if nothing stands out.
When a point rests on one of the sentences below, put that sentence's ID in square brackets right after it, like [s0042]. Never write IDs any other way.

CAPTION
{caption}

SENTENCES THAT REFER TO IT
{mentions}"""

FIGURE_SCHEMA = {
    "type": "object",
    "properties": {
        "what": {"type": "string"},
        "read": {"type": "string"},
        "finding": {"type": "string"},
        "caveat": {"type": "string"},
    },
    "required": ["what", "read", "finding", "caveat"],
    "additionalProperties": False,
}


TABLE_SYSTEM = f"""You explain one table of a scientific paper to a Korean graduate student who is reading that paper.
You see the table as an image, together with its caption and the sentences of the paper that refer to it.
Describe only what is visible in the image or stated in the caption and sentences. If a cell or label cannot be read, say so instead of guessing.
{VOICE}"""

TABLE_TASK = """Explain Table {n} using the image, its caption and the sentences below. Return the JSON the schema asks for.

- what: what the table lists or compares (rows, columns, which data), two or three sentences.
- read: how to read it (what each column and row group means, the units, what bold, underline, arrows or symbols mark, which direction is better), two or three sentences.
- finding: the key result the table supports, as the paper states it, with the numbers that show it, one or two sentences.
- caveat: what to keep in mind while reading it (missing entries, different settings across rows, small differences, what it does not show), one or two sentences, or an empty string if nothing stands out.
When a point rests on one of the sentences below, put that sentence's ID in square brackets right after it, like [s0042]. Never write IDs any other way.

CAPTION
{caption}

SENTENCES THAT REFER TO IT
{mentions}"""

EQUATION_SYSTEM = f"""You explain one numbered equation of a scientific paper to a Korean graduate student who is reading that paper.
You see the equation as an image, together with the sentences around it and the sentences that refer to it.
Explain what the paper says about it. Where the paper does not define a symbol, say that it is not defined in the paper instead of guessing.
Write symbols as plain Unicode text (for example d_k, x̂, Σ, ∈, √), never LaTeX commands.
{VOICE}"""

EQUATION_TASK = """Explain Equation ({n}) using the image and the sentences below. Return the JSON the schema asks for.

- what: what the equation computes or states, in words, one or two sentences.
- symbols: each symbol or term in the equation the reader needs, with what it means in this paper. Up to eight, in the order they appear.
- read: how to read it: what each part contributes and why it has this form, two or three sentences.
- role: where the paper uses it (what it is used for later, what it is compared with), one or two sentences, or an empty string if the sentences do not say.
When a point rests on one of the sentences below, put that sentence's ID in square brackets right after it, like [s0042]. Never write IDs any other way.

SENTENCES AROUND THE EQUATION
{context}

SENTENCES THAT REFER TO IT
{mentions}"""

EQUATION_SCHEMA = {
    "type": "object",
    "properties": {
        "what": {"type": "string"},
        "symbols": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"symbol": {"type": "string"}, "meaning": {"type": "string"}},
                "required": ["symbol", "meaning"],
                "additionalProperties": False,
            },
        },
        "read": {"type": "string"},
        "role": {"type": "string"},
    },
    "required": ["what", "symbols", "read", "role"],
    "additionalProperties": False,
}


SECTION_TASK = """The reader has just reached the section below. Explain it so they read it with understanding, and return the JSON the schema asks for.

- role: what this section does in the paper's argument, in one or two Korean sentences: why it is here and what it shows or sets up.
- points: the two to four things to take away from this section, each one Korean sentence, each with the IDs of the one to three sentences that support it.
- watch: one Korean sentence on what deserves a careful look while reading it (a figure, an assumption, a number, a comparison), or an empty string if nothing stands out.
In role and watch, when you rest on a sentence, put its ID in square brackets right after the point, like [s0042]. Never write IDs any other way.

THE PAPER'S MAIN CLAIM
{claim}

SECTION: {title}
{section}"""

SECTION_SCHEMA = {
    "type": "object",
    "properties": {
        "role": {"type": "string"},
        "points": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"text": {"type": "string"}, "ids": {"type": "array", "items": {"type": "string"}}},
                "required": ["text", "ids"],
                "additionalProperties": False,
            },
        },
        "watch": {"type": "string"},
    },
    "required": ["role", "points", "watch"],
    "additionalProperties": False,
}
