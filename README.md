# @nexus-cortex/ontology

Ask a database a question in plain language and get a **structured, explainable answer** through a **semantic layer** — not "an LLM writes SQL against the raw schema".
A human-readable `ontology.json` defines the business words (entities, dimensions with units/synonyms/value spellings, metrics, time rules, governance). Everything between the
question and the number is deterministic code; a model is optional and only ever sees the resolved definitions, never rows.

```
question -> resolve -> plan -> compile + validate -> execute -> answer
            (code)     (rules | optional model)   (code)         (code)
```

```
nexus-ontology describe                       # entities, dimensions, metrics (and which are answerable on THIS source)
nexus-ontology ask "what was the total cost of 4130 waste over 2\" diameter and below 4\" diameter tubes processed in the last quarter?"
nexus-ontology ask "how much 4130 waste last quarter" --choose "waste=waste_qty"   # answer a clarification
nexus-ontology query semantic.json            # run a SemanticQuery directly (what the data_sql tool does)
nexus-ontology eval examples/golden.json      # execution accuracy on golden cases
nexus-ontology live-smoke --db <database> --tables a,b   # read-only COUNT(*) / SELECT .. LIMIT 5 against a SpacetimeDB source
nexus-ontology certify <source> metric.order_count        # 0.2.0: a person vouches for one definition (also: uncertify)
nexus-ontology proposals <source>                         # 0.2.0: changes the agent or usage proposed, waiting for review
nexus-ontology review <source> <id> --accept | --reject   # 0.2.0: a person applies (or refuses) one proposal
nexus-ontology learn <source>                             # 0.2.0: turn the questions that went wrong into proposals (never edits)
nexus-ontology replay <source> last                       # 0.2.0: run a logged question again: did the definitions or the result change?
claude mcp add nexus-ontology -- nexus-ontology-mcp     # tools: data_describe, data_query {question, source?, choices?}, data_sql {semantic_query, source?}, data_propose, data_proposals, data_detect, data_connect, data_approve, data_remove
```
With no config the built-in **synthetic** tube / CNC job-shop plant is used (4130, 304/316, 6061, mild steel; laser tube cutting, CNC bending). All fixtures are generated; there is no real customer data in this package.

## What comes back
`{status: 'ok'|'ambiguous'|'unanswerable'|'refused', columns, rows, units, explain, definitionsUsed, interpretedTime:{from,to,kind}, interpretation, summary, warnings, ...}` — and, since 0.2.0, `trust` (the lowest trust level among the definitions used; status ok), `draftDefinitions` and `sources` (the citation: tables, columns, joins, definitions with their level, ontology revision and hash). See "Trust levels" and "Lineage and replay".

- **ok** — EVERY content word of the question was used, every named value exists, every negation was honoured and every operator word (below) was carried out; the thing counted is the thing the question asks about. `ok` is a statement about how the question was read, not about the data. `explain` is the "SQL": the pushed-down `SELECT`s plus the in-code join/aggregate steps; `definitionsUsed` lists the metric/dimension/value/join definitions relied on; `interpretation` records every rule applied (e.g. `part.od_in > 2 in (strict: "over" excludes the boundary value)`, `"4130" -> part.material = 4130 (also stored as: AISI 4130, 4130 CrMo, ...)`, `50.8 mm = 2 in`).
- **ambiguous** — a mention that fits 2+ definitions ("waste" = scrapped pieces vs scrapped remnant length) returns `clarifications` with each interpretation's definition. Never a guess. Re-ask with `choices`.
- **unanswerable** — `missing: ['eb_material_costs', 'eb_material_costs.cost_per_ft']`: names exactly the table/column the source lacks (checked against the live schema), or that no metric / no time dimension matches. Also (0.2.1) a question the definitions do not cover in full, with NO figure: see below.
- **refused** — write/DDL phrasing, governance-excluded terms, row cap, timeout, invalid semantic queries.

## Answered in full or not at all (0.2.1)
A figure that answers a different question than the one asked is worse than none. So when a word was not used, a named value does not exist or a negation cannot be honoured, the status is `unanswerable`, `droppedWords` names the words, `rows` is empty, and the message says what is closest:
```
{ "status": "unanswerable", "reason": "unknown_value", "droppedWords": ["approved", "vera", "nobody"],
  "missing": ["no such approver: \"Vera Nobody\" (no definition or value for it); known approver values: Mara Quill, Tom Reed"],
  "partial": true, "ignored": ["approved", "vera", "nobody"], "rows": [], "columns": [] }
```
`reason` is `dropped_words`, `unknown_value`, `negation_not_supported`, `operator_not_supported`, `subject_not_supported`, `ambiguous_value` or `outside_definition` (and, as before, `no_metric` when no metric matched at all, with `unmatchedWords`). **If you want the figure anyway**, ask with `allowPartial` (`engine.ask(q, { allowPartial: true })`, `nexus-ontology ask "…" --allow-partial`, `data_query {allowPartial: true}`; off by default): the answer is then `ok` with `partial: true`, `ignored` and a `PARTIAL` warning, as in 0.2.0. It answers past a word that was not used, never past an operator, a negation or a subject it cannot carry out. Plain grammar and politeness ("are there", "please", "number of", "across all departments") are not content words. Every refusal also carries its cause as fields: see "When the engine refuses (0.2.8)" below.

- **No word is skipped on sight (0.2.5).** A small word ("done", "there", "now", "it", "in") is grammar only where the question shows it is: a participle or auxiliary at the end after "was / were / have been / did" ("how many bends were done"), politeness, a pronoun, the words that build the sentence. It is a value wherever a column holds it (department "IT", state "IN"), except where it can only be structure ("in Sales", "do we have", "show me", "are there"). Before the counted noun, after a dimension's name, after "that are" or a negation, a word that is no value is `unknown_value`. A column without `values` is asked for the word before it is skipped. Where a word was read as grammar although it could have been meant as a condition, `interpretation` says so.
- **One reading, or a question back (0.2.6).** A small word that is a value, a column's name or both gives a figure only when the question can be read one way. "how many orders have we made" (with a status "made"), "not done now" (with a priority "now") or "done tasks" (with a status "done" and a yes/no column `done`) come back `ambiguous`: each reading is listed with the question that gets it, and `choices` answers it. A value of several words ("to do", "on hold") is read as one, before the noun too.
- **Dates that cannot be read (0.2.5).** A date is `YYYY-MM-DD` or an ISO 8601 date-time (in an `epoch_ms` column: a number). A row with anything else is in no period and on no day, and an answer that uses the column for time carries an `UNREADABLE DATES` warning with the count.

- **A value is looked for where the words before it point.** "approved by X", "owned by X", "of type X", "in the X department", "department X": the cue is the dimension's own synonym or column name, so a file needs no new key; give the dimension the phrase people use (`"synonyms": ["approver", "approved by"]`). With a cue, only that dimension (and the same column of another table, which then matches no row) is searched; a value it does not hold is `unknown_value`. Without a cue the value is looked for in every value-linked dimension, as before. A plural finds the singular value ("manuals" → manual); "exactly X" takes whole values only.
- **A code is one token.** Letters and digits joined by `-`, `_` or `/` with at least one digit (`LIB-GD-001`, `SOP-12`, `A-1042/3`) match a stored value WHOLE (any case) or not at all, never by their pieces. The column must be value-linked (`"values": { "sample": true }`) to confirm a code.
- **Negation is honoured or refused.** "not", "no", "without", "never", "except", "excluding", "other than", "n't" before a VALUE → `value != x` (rows with no value are counted, and rows with no link when the column is in a linked table that the question brings in; the answer says so). The rows of a count are fixed by the count itself: where its own definition goes through a join (its `joins` or its `where`), a row with no link over that join is never added, so excluding something cannot give more than the count. Before the name of a DIMENSION itself, what the column is decides (below). Anything else (a negated period, number or verb) is `negation_not_supported`. A metric of your own for the negative phrase ("documents not numbered") wins.
- **"no X" / "with X" are read from the column (0.2.2).** A column is **yes/no**, whatever it is called, when both members of one pair are stored (0/1, true/false, yes/no, y/n, t/f; any case), or its single stored value is a whole word (yes, no, true, false) or a 0 / 1 in a boolean or integer column; a lone Y, N, T, F, or a lone 0 / 1 in a text column, needs the file's declared values or the name (`is_…`, `… flag`) to say so, else it is unanswerable. For a yes/no column "no X" / "without X" / "not X" = false, "with X" = true. Where the column holds only "yes" and empty, empty counts as no. Any **other** column: "no X", "without X", "missing X", "X not set" = it is empty (of the thing counted only, not of a joined table); "with X" = it has a value. A text or date column can be asked this; a number column only if it is empty somewhere and never 0. The source is asked once per column per engine. If it does not answer, or the file's values / the boolean type / the name (`is_…`, `… flag`) promise yes/no and the column holds something else or nothing, the question is unanswerable and says what it would take.
- **One column name on two tables (0.2.4).** Where the counted table and a linked one both have a column of the same meaning (the same column name or a shared synonym, say `status`), a value only the linked one holds is not taken from it unless the question names the linked thing: "active documents" is `unanswerable` (`ambiguous_value`, with both readings), "documents in active departments" is answered through the link. A linked thing's own name ("documents in Sales") needs no more.
- **Operator words (0.2.3)** change what a question asks for, so none is ignored: it is carried out where it stands, or the answer is `operator_not_supported`. An operator that is part of a definition's own phrase or of a stored value belongs to that phrase.

| Words | What happens |
|---|---|
| `and`, `both` | every condition holds. Two values of one column after two separate cues ("handled by A and handled by B") are refused |
| `or`, `either` | at least one holds: values, yes/no, "no X" / "with X", a definition's own condition. Several values of ONE column ("shipped or cancelled and north") are one condition and may stand beside others. Between different conditions, "or" is refused beside a further condition, mixed with "and", or with a period |
| `neither`, `nor`, `except`, `excluding`, `other than` | none of the values |
| `over`, `under`, `above`, `below`, `between`, `at least`, `at most`, `more than`, `less than`, `fewer than` | a comparison with a named measurement or a unit. A condition on a count ("more than 3 documents") is refused |
| `today`, `yesterday`, `this` / `last` week, month, quarter, year, `since`, `between` two dates, `during`, `within`, `over` | a period, in the time zone below. "last / past N days" = the N calendar days that end today; "last day" without a number is refused; "last N weeks / months" and "previous N days" are whole periods before the current one |
| a month | "in / during / for / of" + the month's name, its three-letter abbreviation or "sept", with or without a dot, and perhaps a year. A word that only starts like one ("Marx", "Mars", "Junk", "Decor") is an unknown word (0.2.10); "may be / have / need" is the verb. Day names are not read |
| `by`, `per`, `for each`, `for every` | a grouping |
| `total`, `sum`, `average`, `mean` | only with a definition that is a sum (or, for "total", a count) or an average |
| `only`, `just` | accepted before a condition |
| `top`, `bottom`, `first`, `latest`, `newest`, `oldest`, `median`, `percent`, `share`, `ratio`, `versus`, `compared`, `before`, `after`, `until`, `as of`, `tomorrow`, `next` | refused: not built |

- **Time zone (0.2.3).** "today", "this week" and "last month" are days of one zone: `"timezone": "Europe/Paris"` on a source or at the top of `ontology.json`, `--timezone`, the engine option `timezone`; without any, the `TZ` variable, else the system zone. A plain date (`2026-03-01`) is that day everywhere; a date-time is converted (one with no zone is read as UTC; an offset may be written `+05:30`, `+0530` or `+05`). A condition on a date column in a structured query takes a day (`YYYY-MM-DD`) and means that whole day in the zone. Structured queries are strict: an unknown or unused key is refused (`invalid_query`), never ignored; an empty `in` list matches nothing. The MCP server refuses an argument a tool does not take, on every tool, and names it (0.2.5). A server usually runs in UTC: set the zone of the people who ask.
- **What is counted.** The thing the question asks about: "how many departments with documents ..." counts departments that have at least one such document, or is refused (`subject_not_supported`); it is never a number of documents.
- **Grouping.** "X per Y" where there is a count of X and a count of Y groups X by Y; "by which X" keeps its grouping; "by A and B" groups by both. Groups of a linked table are keyed by its primary key and labelled with the name.

## When the engine refuses (0.2.8)

No figure is ever given for a question the engine did not fully understand. An answer that is not `ok` says why in fields a page can act on:

| field | what it holds |
|---|---|
| `status`, `reason` | `unanswerable`, `ambiguous` or `refused`, and one reason from the list below |
| `words` | the question's own words that caused it, lower-cased, in order: `unknown` (nothing has the word), `unsupported` (the engine knows it but cannot honour it here), `ambiguous` (several readings) |
| `summary` | one short sentence or two, without the lists of what can be asked |
| `known` | on `unanswerable`: `definitions` (the columns of the counted table) and `metrics` (the counts); the same lists stay in `interpretation` |
| `try` | at most three OTHER questions, each one this engine would answer: `{ question, leftOut, differentQuestion: true }`. They are never the question that was asked: show them as different questions and run one only when the person picks it |
| `clarifications` | on `ambiguous`: the readings to choose from (`choices` / `--choose`) |

The reasons, one line each:

- `not_a_count`: the question asks what something says ("how do I …", "show me the … recipe"), not for a figure. Send it to a text search.
- `no_metric`: nothing says what to count.
- `dropped_words`: a word was not used.
- `unknown_value`: a named value does not exist.
- `operator_not_supported`: a word such as "average", "since" or "newest" cannot be honoured here.
- `symbol_not_read` (0.2.10): a symbol of the question is not read; it is in `words.unsupported` (see "Symbols" below). `allowPartial` does not answer past it, and no `try` is offered.
- `invalid_choice` (0.2.10, `refused`): `choices` is not an object of strings; the key is named.
- `negation_not_supported`, `subject_not_supported`: the negation, or the thing to be counted, cannot be honoured.
- `ambiguous_value`, `ambiguous_time`, `ambiguous_metric`, `ambiguous_dimension`, `ambiguous_how_much`, `ambiguous_where`: several readings (`ambiguous`: choose one; `unanswerable`: none of them can be counted).
- `no_time_dimension`, `dimension_not_reachable`, `dimension_unknown`, `no_sum_metric`, `no_value_to_order`, `outside_definition`: the data or the definitions cannot answer it.
- `excluded_term`, `write_or_ddl`, `source_error`, `internal_mismatch` and the other `refused` reasons: governance, a write, or the source.
- `internal_error` (0.2.9): the engine itself failed. `ask` and `run` do not throw at the caller for an unexpected exception: the answer is `refused` with the sentence "the engine failed on this question; no figure is given" and the error's message in `warnings`. Please report such a question.

**What `try` costs.** At most three candidates are checked. A check reads no row: the question is read and planned, and each table of its plan is counted (`SELECT COUNT(*)`; a source of your own without `count(table)` has one column read, up to the row cap). All checks of one refusal share a time budget, `tryBudgetMs` (default 250, on `ask` or on the engine): once it is spent no further statement is made, and what was not checked is not offered, so a refusal returns within the budget plus the one statement in flight (a source that asks its database for the schema may also finish the schema reads of the plan being checked). `try: false` (on `ask` or on the engine) makes no check of a rewording: a refusal has no `try`, and the readings of an ambiguous date are offered without their reworded question (`ask`). The reads that decide which readings can be counted remain. A rewording that only running could prove is not offered either: an ordering, a record code against a count with conditions, a table above the row cap. The fetch log marks these statements `check`; they are in no answer's `sources` and no audit line.

**`not_a_count`** is decided by the form of the question, not by a list of topics: no word that asks for a figure, a ranking or a list; no period and no record code; at least one word no definition or stored value holds; and either nothing of the definitions is named (no whole phrase, no value, no word of a count's own phrase), or only a noun is and the question asks what a thing says ("show me the *unknown* recipe", "which recipes *unknown* *unknown*"). Since 0.2.9 one opening is enough by itself: a question that starts with "how do I", "how to", "how can I", "how should", "what is the procedure", "where do I" or "who do I" and holds no counting word ("how many", "number of", "count", "total", "average" …), no period and no record code is `not_a_count`, also when a noun or a stored value of the definitions follows ("how do I open a job" where "open" is a status).

**Lead-ins (0.2.10).** The same openings, and "how i …", "what the procedure is", "where i can / should / need to / have to …", "who i can / should / need to / have to …", are read after one of these polite lead-ins (each may follow "please", "so", "ok", "hi", "hello", "hey", and may be followed by "please"): "can / could / would / will you (please) tell / show me / us", "tell / show me / us", "do you know", "i need / want to know", "let me know". ("i would like to know …" and "can you explain …" are not in the list: a counting question after them is refused, as before.) "can you tell me how to open a job" is `not_a_count`; "can you tell me how many jobs are open" is a count.

**Symbols (0.2.10).** Every character that is not a letter, a digit or a space is read with its meaning, is punctuation that says nothing, or the question is refused and names it: *the symbol "%" is not read: say it in words, for example "not open"*. In this order:

- A stored value, a phrase of the definitions or a record code that holds a symbol ("R&D", "N/A", "50% cotton", "scrap/waste", "AB-12/3") is matched first.
- Says nothing: `?` `.` `!` `…` at the end (also before a closing "thanks", "thank you" or "please"); quotes around a phrase (`" ' \``, `“ ”`, `‘ ’`, `« »`, `„ “`); a comma after a word; an apostrophe, a hyphen or an underscore inside a word (also a name such as `__proto__`); the dot of a decimal, of an initial or of "jan. … dec.", "vs.", "no.", "st.", "mr.", "mrs.", "dr.", "inc.", "co.", "ltd.", "corp.", "approx.", "dept.", "etc.", "excl.", "incl.", "in." / "mm." / "ft." after a number; the punctuation of a greeting that opens the question; the inch mark after a number; round brackets `( )` in pairs around words, in a question with no connective and no negation (see the next line).
- Round brackets: a question that holds a pair AND, anywhere in it, a connective ("and", "or", "nor", "but", `&`, `+`, a comma between conditions) or a negation (a word or a symbol) is refused, naming the brackets ("brackets that group conditions are not read: ask it as separate questions, or say it without brackets"); a comma of a greeting, inside a number or before a closing "please" / "thanks" does not count, so "how many (open) jobs", "how many orders (last month)" and "can you tell me (how to) open a job" are read without the brackets.
- Read as words: `!=` `!==` `=/=` `<>` `≠` `not=`, and `!` `-` `~` written directly before a word, are "not" ("!= open" is exactly "not open"); `>` `<` `>=` `<=` `≥` `≤` before a number (not a date) are the worded comparisons; `=` `==` `:` after a column's name are "is"; `&` between two words is "and", and `+` too in a list after a negation.
- Everything else (`|`, `/` between two words, `*`, `%`, `#`, `@`, `^`, `$` and other currency signs, square and curly brackets, an unpaired or empty round bracket, `;`, a spaced dash, a minus before a number, arrows, emoji, invisible characters such as U+200B) is refused.

**A date word with several readings.** Where a table has two or more date columns and nobody chose one (`timeCandidates`), a period is asked back: one choice per column, named by its first synonym, with the reworded question in `ask` when that wording makes the same query. "changed", "updated" and "modified" name no column: they are used only once a date is chosen.

**Newest, oldest, top N.** "what is the newest recipe", "oldest recipe", "3 latest recipes", "top 5 recipes by servings". Everything but these words is read as any question; then:

- newest / oldest order by a date column of the counted table: the one your definitions call `date` (a dimension over that column with the synonym "date" or "<noun> date"), else the only date column; with several, the person chooses (`ambiguous`, `--choose newest=recipe.tested_on`).
- top / bottom N order by a date or number column (never a key or a yes/no column): one column is used, several are offered.
- The number may also follow the word, or be written as one to twelve: "latest 3 recipes", "three latest recipes" and "top three recipes by servings" are the same questions as "3 latest recipes" and "top 3 recipes by servings". Not where the number and the word after it are a stored value or a phrase of the definitions ("one piece"), and not before a unit or a span ("latest 2 in …").
- A period or a condition may follow the column: "top 3 recipes by servings this month", "oldest recipe by tested date without nuts". It is read when the question without the ordering words and the column ("recipes this month") is a count with every word used, and when what follows the column opens a period or a condition ("this", "last", "in", "with", "without", "since" …). Where that count needs a choice (a period with two date columns) the question is refused unless the choice is given (`--choose time=…`).
- A column the question names itself is used as named, also a number column after newest / oldest: "oldest recipe by servings" lists the smallest value first, "newest job by hours" the largest; the answer says what it ordered by. Without a named column newest / oldest never use a number column.
- Where a column is asked back, each choice's `ask` is the question with that column ("3 latest recipes by tested date") and is answered as worded.
- The rows name the thing and the column ordered by. The count column of the underlying query is left out when it would be 1 in every row (0.2.10); it stays when any row counts more (two records with one name and one value). `columns` and `rows` always agree; `semanticQuery` is unchanged, so `run` of it returns the count column.
- The answer carries `ordering: { by, rowsWithoutValue, rowsTotal }`: the column ordered by, how many of the counted rows hold no value in it (so are not ordered), and how many were counted. Show it with the rows.
- The column used is said in `interpretation`; rows with no value in it are left out and counted in `warnings`; rows that share the last place are listed up to 25 rows, or N when N is larger, with a warning (which says when a tie is cut there).
- Without such a column, without a number where the noun is plural ("newest recipes"), or with any other word not understood, the question is refused. A definition whose own phrase holds the word ("latest batch") is read as that definition.

## Negations, further questions and one countable reading (0.2.7)

- **A value that two columns spell differently** ("Procedure" in the type, "procedures" in the category) and a negation before it ("not procedures", "excluding forms", "that weren't …", "not a procedure") is asked back, one choice per column, and each choice is answered.
- **"<noun> that are not <definition>"** (also "not <definition>", "excluding", "without") means the rows of the count the question's noun names ("how many documents": that count, with its own conditions and joins), but those that meet the definition. It is answered when the definition has exactly ONE condition that the noun's count does not have (an "is" or "is one of", not a date): that condition is excluded, and rows with no value are counted. The definition need not repeat the count's own conditions. With no noun, the table's own noun is counted; two counts for the noun are asked back first. With two or more extra conditions, or a join the noun's count lacks, the question is refused; a definition that is the count itself or wider leaves nothing, and the answer says so. A sum or an average has no "not".
- **A choice that can only be refused is not offered.** A choice may lead to one more question (a second two-way word); pass both answers in `choices`.
- **One countable reading.** Where a question has two readings and only one can be counted ("orders not done or held", with a status "done" and a yes/no column `done`), it still comes back `ambiguous`, with that one choice and the reading said in words ("Counted as: …"). No figure is given until you choose it. Where every choice gives the same figure, it is answered directly.
- **A definition the data cannot answer** (no date column for a period, a column it does not reach) is still named among the choices, as before.
- A suggested question, where there is one, is also in the field `ask` of the reading.
- A last "only" or "just" ("orders for the west region only") says nothing more than the conditions before it, unless the question holds a negation.

Still refused: "not A or B" where A and B are of different columns (say "not A and not B"); "not <definition>" joined to another word by "and" / "or".

## Why an answer is asked back (0.2.6)
Before a figure is given, a second and deliberately simple reading of the question is held against the query. It lists every **claim** a reader could see in the words (a stored value, a column's name, a definition's label, a negation, a period, an operator; one phrase may carry several) and everything the query **uses**, and it can only refuse:

- a claim the query does not use is `unknown_value` (nothing is dropped in silence);
- a phrase with two or more readings is `ambiguous`, unless the question names the column ("with status done", "country AT") or `choices` picks a reading;
- a `choices` answer must be exactly what the query does with those words, and the query may hold nothing no word asks for; else the status is `refused` with reason `internal_mismatch` (please report it).
- "not north and web" is asked back (neither of them, or only north excluded); "excluding north and web", "without north, web" and "not north and not web" have one reading: none of them.
- a limiting word ("only", "just", "other", "each" …) that a column holds as a value is asked back: the word, or that value.
- words that are exactly a definition's label or synonym are read as that definition, even where a column holds one of them as a value (a column's name beside the word, "with status sealed", still means the value).

After an excluding word ("excluding", "except", "without", "other than" …) everything is left out, so say what should be counted **before** it: "orders last month excluding web", not "orders excluding web last month" (which is refused).

To get a figure: name the column beside the value, join two values with "or" / "and", or pass `choices` (`--choose 'done=task.status=done'`; the CLI prints the whole command).

## Trust levels (0.2.0)
Every definition (a metric, a dimension, a join, an entity) has a **trust level**: `certified` (a person vouched for it by name) > `reviewed` (a person looked at it) > `draft` (nobody has). Mark it with `trust` (and `certifiedBy` / `certifiedAt`) in the ontology file, or let the CLI do it. A file written by 0.1.x has none of these fields and keeps working: levels are derived from the flags that already existed.

| a definition ... | its level |
|---|---|
| has an explicit `trust` | that level |
| is a join with `"unreviewed": true` (the draft proposed it from a shared column) | `draft`, whatever else the join says |
| has no `trust`, in a source marked `reviewed: true` or a hand-written source (no review state) | `reviewed` |
| has no `trust`, in a source marked `reviewed: false` (an unapproved auto-draft) | `draft` |

A person's mark wins over the source default (a certified metric in an unapproved draft is certified; the answer still carries `unreviewed: true` for the source). **Ties.** When two metrics (or two dimensions, or two values) fit the same words, the resolver prefers the more trusted one and says so in `interpretation` (`"waste" fits metric waste_qty (certified) and metric remnant_waste_ft (reviewed): the more trusted definition was used`); definitions of equal trust stay `ambiguous` exactly as before, and a person's explicit `--choose` always wins. **Answers.** An `ok` answer reports `trust` = the LOWEST level among the definitions it used (its entities, metric, filter / grouping / time dimensions and joins) and names the draft ones in `draftDefinitions` (`["join:scrap_part"]`); a `DRAFT:` warning says so unless the whole source is already marked unreviewed (the old `unreviewed`, `unreviewedJoins` and warnings keep working). Each line of `definitionsUsed` carries its own `trust`.

Worked example on the example database (`node examples/make-shop-db.mjs ./shop.db`, then `nexus-ontology connect --sqlite ./shop.db --name shop`):
```
$ nexus-ontology ask "how many orders for the west region"
[ok] number of orders where order.region = "west" = 3 (from 3 row(s)).
trust: draft (draft: entity:order, metric:order_count, dimension:order.region)
!! UNREVIEWED: These definitions were drafted automatically and have not been reviewed; ...
$ nexus-ontology approve shop                              # the whole draft is reviewed: draft -> reviewed (revision 0 -> 1)
$ nexus-ontology certify shop metric.order_count --by Sam  # one definition certified (revision 2); certify entity.order and dimension.order.region the same way
$ nexus-ontology ask "how many orders for the west region"
trust: certified
from: tables orders; columns orders.id, orders.region; definitions entity order (certified), metric order_count (certified), dimension order.region (certified); revision 4 (hash 77b5937c7b2f)
$ nexus-ontology uncertify shop metric.order_count         # takes the mark away again (back to the source default)
```
`certify <source> <kind>.<id>` (kinds `metric`, `dimension`, `join`, `entity`; for a dimension the id has a dot: `dimension.part.material`) records who (`--by`, default the account name) and when; certifying a join removes its `unreviewed` flag. `nexus-ontology describe` lists the level of every entity, dimension, metric and join. **Certifying is a person's act, so it is not an MCP tool: an agent cannot do it** (the `cortex ontology certify` passthrough and the CLI are the only ways, and both refuse under `ONTOLOGY_READONLY=1`).

## Proposals and review (0.2.0)
An agent, or `learn` (below), can only **draft** a change. A proposal is one line in `<ontology>.proposals.jsonl` (beside the ontology file; append-only): `id`, `when`, `by` (`agent`, `usage` or a name), `kind`, `target`, `change`, `reason`, `evidence`, `status`. **Nothing in the ontology changes** until a person accepts it.

| kind | target | `change` |
|---|---|---|
| `add_synonym` | `metric:<id>`, `dimension:<id>` or `entity:<id>` | `{ "synonym": "pieces ordered" }` |
| `add_value_alias` | `dimension:<id>` (a text dimension) | `{ "value": "4130", "alias": "chromoly steel" }` |
| `add_metric` | `metric:<new id>` | `{ "metric": { base, agg, expr?, synonyms[], unit?, joins?, where?, time? } }` |
| `add_dimension` | `dimension:<new id>` | `{ "dimension": { entity, column, type, unit?, synonyms? } }` |
| `add_join` | `join:<new id>` | `{ "join": { from, to, on: [{ left, right }], cardinality? } }` |
| `edit_description` | any definition, or `ontology` | `{ "description": "..." }` |

The agent's tools are `data_propose {kind, target, change, reason, evidence?, source?}` and `data_proposals {status?, source?}` (list). A proposal is checked before it is recorded: the change is applied to a copy and validated by the package's own validator (an excluded column, an unknown entity or a duplicate is refused with the problems listed); the same proposal is never recorded twice; one that was rejected is not raised again; at most 100 wait at once. The person's side:
```
$ nexus-ontology proposals shop                      # --status accepted|rejected|all
  p-85cd442e  [pending]  add_synonym  metric:order_qty_total   (by agent, 2026-12-17T05:55:37Z)
      change: {"synonym":"pieces ordered"}
      why: the user asked for total pieces ordered; order_qty_total sums orders.qty
$ nexus-ontology review shop p-85cd442e --accept --by Sam --note "pieces are order quantity"
Accepted proposal p-85cd442e (add_synonym metric:order_qty_total) by Sam. Ontology revision 4 -> 5; logged in .../shop.draft.changelog.jsonl.
$ nexus-ontology review shop p-1a2b3c4d --reject --note "that is the invoice, not the order"   # recorded; never raised again
$ nexus-ontology review shop --accept-all --kind add_synonym                                    # scripts: every pending proposal of ONE kind (the kind is required)
```
**Accepting** applies the change to the ontology file atomically (lock, validate with the package's validator, write a temp file, rename), sets `trust: reviewed` on a new definition (a certification an agent smuggled into the proposed JSON is dropped), bumps `revision`, keeps the replaced revision under `<ontology>.revisions/`, and writes who and when to `<ontology>.changelog.jsonl` and the review to the proposals file. Editing a definition that was **certified** clears its certification (it drops to `reviewed`, and the output says so): the person vouched for what it was, not for what it became. Two people accepting the same proposal at once: exactly one wins. **Rejecting** records who and why; the proposal is not raised again. The next question (in the same MCP session too) uses the changed definitions.

## Learning from usage (0.2.0)
Every question is appended to `<ontology>.audit.jsonl` (one line: the question, the statements, the status, the ontology revision and hash, the engine clock, the `--choose` answers, a hash of the result, the words that were not used). Turn that off with `ONTOLOGY_NO_AUDIT=1`, or `"audit": false` on the source in `ontology.json`; a config `auditFile` still names one shared file; `ONTOLOGY_READONLY=1` (sub-agents) writes nothing. `nexus-ontology learn <source> [--min-count 2] [--dry-run]` reads that file and writes **proposals only** (`by: usage`, with the questions as evidence); `--dry-run` writes nothing. Deterministic rules, no model:

1. **Failures.** A line is a failure when it ended `unanswerable` with reason `no_metric` (its unmatched words are recorded) or because of unused words (`dropped_words`, `unknown_value`, `negation_not_supported`, `operator_not_supported`, `subject_not_supported`), or `ok` but `partial` (`allowPartial`, or logged by 0.2.0), or `ambiguous` (reported, never proposed on). Words: lower-case, 3+ letters, not a stop word, not filler, not a number, and not a word some definition already uses (understood on its own: only a combination was missing). A word counts once per failing question.
2. **Near-spelling.** A word seen at least `--min-count` times that is within edit distance (Damerau-Levenshtein, a swap of two letters counts 1; at most 1 up to 7 letters, at most 2 from 8) of the tokens of exactly ONE target, same first letter, and does not occur in any fully answered question, becomes `add_synonym` (a metric or dimension: the target's phrase with the misspelt token replaced, e.g. `yeild quantity`) or `add_value_alias` (a spelling of a value of a text dimension). Two or more different targets: no proposal; the word goes to the gaps with the candidates named.
3. **Rephrase-pair.** A failing question with exactly ONE unknown word, directly followed (next audit line, at most 10 minutes later) by a fully answered question that shares a word with it and brings a word of metric M's phrases the first did not, is one vote for (word, M). A word with at least `--min-count` votes, all for the same M, becomes `add_synonym` on metric M.
4. **Gaps.** Everything else seen at least `--min-count` times is listed, with example questions and no proposal: words nothing matched, and questions that are `unanswerable` for another reason (a table, a column or a time column the source lacks), grouped by what is missing. Ambiguous questions are summed per mention with the choices people made.

```
$ nexus-ontology ask "qty of order by regoin"           # twice, in two phrasings: [unanswerable - not used: regoin]
$ nexus-ontology learn shop
Proposals (1 new):
  p-e5e0e7a2  [raised]  add_synonym  dimension:order.region  {"synonym":"regoin"}   (near-spelling, 2x)
      "regoin" was not understood in 2 questions and is one edit from "region" in the dimension order.region ("region")
Nothing was changed in the ontology. Review: nexus-ontology proposals shop   then: nexus-ontology review shop <id> --accept | --reject
$ nexus-ontology review shop p-e5e0e7a2 --accept && nexus-ontology ask "qty of order by regoin"      # now grouped by region, no partial label
```
On the package's fixed made-up usage log of 40 questions (`tests/fixtures/usage-audit.jsonl`) it raises 3 proposals and reports 5 gaps; accepting them takes a list of 12 questions from 6 unanswerable (two of them for one unused word) to 3, with the six control questions answering exactly as before (`tests/lineageEval.test.ts`).

## Lineage and replay (0.2.0)
**Revision and hash.** The ontology file has an integer `revision` (absent = 0) that goes up by one on every accepted proposal, certification and approval; each of those writes a line to `<ontology>.changelog.jsonl` (`revision`, `when`, `who`, `what`, the change, `hashBefore`, `hashAfter`). The **content hash** is the sha-256 of the ontology as loaded, over canonical JSON (sorted keys), computed on load and never stored.

**Citation.** Every answer carries `sources`: `{ tables, columns (table.column), joins (ids), definitions: [{ kind, id, trust }], ontologyRevision, ontologyHash }`. Tables and columns come from the plan's own queries and equal exactly what the fetch guard saw for that answer (the golden eval checks this in every case; the one-time sampling of value spellings on an engine's first question is recorded in the audit statements but is not part of the answer's citation). Give it with the figure: *"3 orders in the west — from table orders, definition order_count (certified), revision 4"*. An answer that read nothing (ambiguous, refused, unanswerable) has empty lists and still carries the revision and hash.

**Replay.** `nexus-ontology replay <source> <line|id|last> [--logged]` re-runs a logged question (with its `--choose` answers and its clock, so "last quarter" is the same quarter) and says whether the definitions differ and whether the result is the same; the replay is not written to the audit file.
```
$ nexus-ontology replay shop 3
Replay of audit line 3 (0403acf25444) of "shop", logged 2026-12-17T05:55:35.731Z at revision 2:
  question: how many orders for the west region   logged status: ok
  definitions: logged a230164ebf74  current 51e6c504a8be (revision 6)
The definitions changed (revision 2 -> 6) but the result is the same.
$ nexus-ontology replay shop 3 --logged      # run it against the snapshot of the logged revision: only the data can differ
Reproduced: against the logged definitions (revision 2) the result is the same. Today's definitions differ (revision 2 -> 6).
```
The four verdicts: *reproduced* (same definitions, same result), *the data changed* (same definitions, different result), *the definitions changed but the result is the same*, *the definitions changed and the result differs*. A line logged by 0.1.x records no revision or result hash; it is replayed against today's definitions and the output says what it cannot tell. Snapshots exist for every revision replaced by 0.2.0 or later.

## The source can only do very little (by design)
The target is SpacetimeDB, whose SQL is `SELECT cols FROM t [JOIN] [WHERE pred] [LIMIT n]` plus `COUNT(*)` — no SUM/AVG/GROUP BY. So the engine pushes down only simple filters (equality, range, IN→OR-chain) and does joins-by-key (inner, optionally **as-of**, e.g. "price effective on the scrap date"), grouping and SUM/AVG/MIN/MAX/COUNT **in code**. Every adapter re-applies the full filter itself.

`DataSource` = `{tables(), columns(t), fetch(t, {columns, where, limit})}` with three adapters: `memory` (tests, fixtures), `sqlite` (built-in `node:sqlite`, opened read-only, no native dependency) and `stdb-http` (`POST https://maincloud.spacetimedb.com/v1/database/<db>/sql`; Option columns `[0,v]`/`[1,[]]` decoded; only a single `SELECT` is ever sent; the bearer token is read at runtime from `~/.config/spacetime/cli.toml` and never logged or placed in an error).

## ontology.json (see `examples/ontology.json`)
`entities` (table + primary key), `joins` (keys, cardinality, optional `asof`, `normalize` = compare keys after value-linking), `dimensions` (column, `type` string|number|date, `unit`, `synonyms`, `values.canonical` aliases + `sample` distinct values from the source), `metrics` (`agg` + a small expression over `entity.column`, required `joins`, fixed `where`, `unit`, `synonyms`, `time` dimension), `time` (`defaultQuarter` calendar|fiscal, `fiscalYearStartMonth`), `governance` (`excludeTables`, `excludeColumns`, `excludeTerms`, `maxRows`, `timeoutMs`). The loader reports every problem with its path; an ontology that uses an excluded column is rejected. 0.2.0 adds the optional `trust` / `certifiedBy` / `certifiedAt` on any entity, dimension, metric or join and the integer `revision` at the top level (see "Trust levels"); the loader checks them.

Resolution rules: the most specific metric phrase wins ("waste cost" beats "waste"); `over/under/below/above/more/less than` are strict, `at least/at most/up to/between` inclusive; units convert to the dimension's unit; "last quarter" resolves by code from an injected `now` (calendar or fiscal, per question or ontology default).
Governance: excluded columns are never selected (a guard wraps every fetch, refuses `SELECT *`, and logs each statement), the audit log records question -> statements -> rows.

## Multi source (several databases in one question)
A question can span databases: `{ "type": "multi", "parts": [ {stdb ...}, {stdb ...} ] }` unions the parts' tables (a table name provided by two parts is an error); each fetch goes to the part that owns the table and joins still happen in code. Timestamps stored as epoch milliseconds are declared `epoch_ms` on the dimension.
```
nexus-ontology eval my.golden.json --config my.config.json     # prints: question | engine result | independent result | match
```
A golden file can store no numbers at all: each `ok` case names an oracle, and an `.oracle.mjs` file next to it recomputes the expected value at eval time from RAW rows (plain SELECTs through the adapter, aggregated with plain loops, sharing no code with the engine) — so the eval stays valid while the data changes.

## Connect a database (detect, connect, approve) — by you or by the agent
You do not write the ontology or the config by hand. Point the package at a SQLite file or a SpacetimeDB database; it drafts the ontology from the live schema, registers the source, and says so in every answer until you approve the draft. The same functions serve the CLI, the MCP tools (`data_detect`, `data_connect`, `data_approve`, `data_remove`; the agent calls them when you ask it to set up a data connection) and the harness (`cortex ontology …`).
```
nexus-ontology detect [dir] [--json]                         # look for sources; connects to nothing, reads no secret value
nexus-ontology connect --sqlite <file>  [--name x] [--tables a,b] [--project] [--dry-run] [--json]
nexus-ontology connect --stdb <database> [--host https://…] [--tables a,b] [--name x] [--project] [--dry-run]
nexus-ontology approve <name>                                # after you looked at (and maybe edited) the draft
nexus-ontology remove <name> [--delete-draft]                # never touches the database
nexus-ontology sources [--json]                              # each source: default, reviewed or UNREVIEWED, read-only, in scope here, and the next step
```
`nexus-ontology --help` lists every command with an example (`--version` prints 0.2.3); an unknown command exits 2 with that help. Every output ends with what to do next (`connect` → look at the draft, approve, ask; `sources` → approve an unreviewed draft, or detect and connect when nothing is connected).
- **Detect** looks in a directory (3 levels deep; symlinks, `node_modules`, `.git` and other dot-directories are skipped; the filesystem root, your home directory, credential folders and system directories are refused). It reports SQLite files **by their header**, not their extension (a text file named `x.db` is not one), SpacetimeDB module markers (`spacetime.json`, a Cargo.toml that depends on `spacetimedb`) with the database name when a config file states it, and the **names** of connection variables in `.env`-style files (`DATABASE_URL`, `PG*`, `MYSQL_*`, `*_DSN`, …) — never their values. Only sqlite and stdb have adapters, so a `DATABASE_URL` is reported as "found, adapter not available".
- **Connect** validates first (a SQLite file must exist, be a regular file, carry the SQLite header and not sit in a refused place; a SpacetimeDB database needs a name and an http(s) host), opens the source **read-only**, introspects it, drafts an ontology and shows you what it found. `--dry-run` writes nothing at all. A real connect writes the draft to `~/.cortex/ontology/<name>.draft.json` (`<project>/.cortex/ontology/` with `--project`) and registers the source atomically in `~/.cortex/ontology.json` with `"reviewed": false`, `addedAt` and, for a file, `root` (its directory). Unknown keys and your other sources in the config are preserved; a config that is not valid JSON is refused and left untouched. The first source in a new config becomes the default (the built-in demo is never kept as the default). **No credential is accepted anywhere** — not as an argument, not in a URL, not in the config: the SpacetimeDB adapter reads the CLI login at run time (`spacetime login`).
- **Read-only, enforced.** Statements are only ever parameterised `SELECT`s built from validated identifiers (the stdb adapter additionally refuses anything but a single `SELECT` before sending it). A SQLite file is opened with `SQLITE_OPEN_READONLY` plus `PRAGMA query_only`. Opening a WAL-mode database read-only with the plain flag would create `-shm`/`-wal` files beside it, so the adapter opens a WAL database that is at rest through the immutable URI (nothing is created), a WAL database an application has open through the plain read-only open (the files already exist), and refuses one that was not closed cleanly. Connect compares the database file and the files beside it before and after reading and fails if anything differs. Secret-looking columns (`token`, `secret`, `password`, `api_key`, `salt`, `hash`, …) are excluded from the draft and their values are never selected.
- **What the draft decides, and what it leaves open (0.2.1).** A column's type is read from every non-empty value of up to 100,000 rows (a date column whose first rows are empty stays a text date). A table with two or more date columns gets `timeCandidates` on its metrics: a period uses the column the question's verb names ("returned this month" → `returned_on`), else the answer is `ambiguous` and asks (`--choose time=<dimension>`); set `time` and delete `timeCandidates` to settle it. A join whose key values never meet is marked `"unreviewed": true`. A yes/no column gets no total, average, minimum or maximum.
- **One source name per config folder.** A draft is written to `<config folder>/ontology/<name>.draft.json`: two configs kept in the same folder cannot both hold a source of that name.
- **Unreviewed.** A drafted source is usable at once, but every answer from it carries `unreviewed: true` and the warning *"These definitions were drafted automatically and have not been reviewed; treat the figures as provisional (approve with: nexus-ontology approve <name>)."* (the CLI prints it on its own line). A draft marks the columns with few distinct values for value linking; a word that names a value of any other column is not recognised and the question is `unanswerable` (0.2.1); add `"values": { "sample": true }` to that string dimension in the draft to make it filterable. Edit the draft file if you like, then `approve`: the file is validated again and an invalid one is refused with the problems listed. A source with no `reviewed` field (a hand-written config, the fixtures) behaves exactly as before.
- **Which source answers.** With no `--source`, a source whose `root` contains the current directory wins (the nearest root first), else the configured `default`, else the first source. A config without any `root` behaves as before. With `ONTOLOGY_CONFIG` set, that file and no other is read, and a file that does not exist or cannot be read is an error that names it (0.2.1; the same for `--config`): a server that keeps two data sets apart is never answered from the other one. Without it, the package reads the first of `<cwd>/.cortex/ontology.json` and `~/.cortex/ontology.json`, so a project config replaces the global one while you work in that directory.

**What a draft contains (0.1.1).** A count per entity; a sum for quantity-like numeric columns; an average, a minimum and a maximum for every other numeric column ("average springback", "maximum wall"); text columns with few distinct values (40 or fewer, including code-like ones such as `machine_id` = `M-TB1`) are value-linked, and a value word that is only part of a stored value ("304 tube" for `304 tube 2.0x0.083`) selects every value containing those words. `connect` labels the numbers next to table names as column counts, and when two tables share an `x_id` column that no entity is named after, a review note says why no join was drafted.

**Agent tool approval.** When the AGENT calls `data_connect`, `data_approve` or `data_remove` the harness asks you first (like a file write); commands you type yourself (`nexus-ontology connect …`, `cortex ontology connect …`) do not ask — you are the one acting. `data_propose` is not asked: it only appends a proposal that changes nothing until you run `review`; certifying and reviewing have no agent tool at all.

### Package-level switches (not harness levers)
- `ONTOLOGY_READONLY=1` (or `true`): the three write tools (`data_connect`, `data_approve`, `data_remove`) and `data_propose` are not registered (`data_proposals` stays: it only reads) and `nexus-ontology connect|approve|remove|certify|uncertify|review|learn` refuse (even a dry run of connect; `learn --dry-run` and `proposals` / `replay` read and keep working); no audit line is written. `detect`, `sources` and every question tool keep working. The harness sets it for sub-agents.
- `ONTOLOGY_NO_AUDIT=1` (or `true`): do not write the per-source audit file (`<ontology>.audit.jsonl`); `learn` and `replay` then have nothing to read. A source's `"audit": false` does the same for one source.
- `ONTOLOGY_NO_DEMO=1` (or `true`): with no config file there are **zero sources** instead of the built-in synthetic demo. Every question tool then answers `unanswerable` (`reason: no_data_source`) and tells the agent to offer `data_detect` / `data_connect`. The harness sets it for its in-process server, always. Run by hand without it, `nexus-ontology` keeps its demo.

## Planners
`RulePlanner` (deterministic) and `ModelPlanner` (any OpenAI-compatible `/chat/completions`; strict JSON validated against the ontology; must keep every resolved filter and the time range; falls back to the rules on any failure).

## Config (`~/.cortex/ontology.json` or `$ONTOLOGY_CONFIG`) — written for you by `connect`; hand-written files keep working
```
{ "sources": { "shop": { "ontology": "/srv/ontology/shop.json", "source": { "type": "stdb", "database": "my-shop-floor", "tables": ["sf_jobs", "sf_operations"] } } },
  "default": "shop", "planner": { "type": "model", "baseUrl": "http://localhost:11434/v1", "model": "llama3.1:8b" } }
```

**0.1.2 (field fixes).**
- **A draft remembers its version.** `draftedBy` in the draft file is the package version that wrote it. On the next question an UNREVIEWED draft written by an older drafting version (or a 0.1.0 / 0.1.1 draft, which recorded none) is re-drafted automatically from the live database (0.2.1: a file with no `draftedBy` that does not read like a generated draft is hand-written and is never drafted over); one line says so and the previous file is kept as `<draft>.<version|unversioned>.bak`. An APPROVED draft is never overwritten: every answer carries a warning, and `sources` / `cortex ontology status` print a note, saying how to pick up the new defaults (`remove <name> --delete-draft`, `connect` again, review, approve). The answer's status never changes.
- **"How much" and "where".** `how many <entity>` counts rows; `how much <entity> …` sums the one quantity-like numeric column (qty, quantity, on_hand, amount, stock, balance) and `… and where` groups by the one location-like column (location, bin, warehouse, site, rack, shelf, area). Zero or several candidates: status `ambiguous`, listing them (`--choose "how much=<metric id>"` / `"where=<dimension id>"`).
- **Proposed joins.** Two tables that share a column ending in `_id` and have no declared relationship get a join in each direction in the draft, marked `"unreviewed": true` with a review note. This package's approval model is per source (the whole draft is approved at once) and an unapproved draft is already usable with every answer labelled, so an answer that uses such a join is given, labelled with an `UNREVIEWED JOIN` warning and `unreviewedJoins` (status stays `ok`); `approve` lists the proposals that are still marked. Delete the `"unreviewed": true` line once the join is checked (a repeated key in the joined table can count rows more than once). Where a word fits both the metric's own table and a table reached only through such a join (a machine id present in both), the metric's own table is used.
- **Numbers.** Figures show two decimals with thousands separators (`1,234.5`, `7,199.56`); a small value keeps enough decimals for three significant digits (`0.097 in`, not `0.1 in`); whole numbers are shown whole.

## Status / known limits
Status: 0.2.10 (see CHANGELOG.md). Upgrading from 0.1.x / 0.2.0: ontology files and configs load unchanged, but answers that dropped a word are no longer `ok` (`allowPartial` restores them); the drafting code changed, so an unreviewed draft is re-drafted on the next question (the old file is kept as a `.bak`; a draft with `revision` above 0 is left alone) and an approved one gets a notice; every question now also appends one line to the source's audit file (switch off: `ONTOLOGY_NO_AUDIT=1`). `connect` needs Node 22.5+ for SQLite files (built-in `node:sqlite`). Only sqlite and stdb can be connected; Postgres / MySQL connection strings are reported by `detect` but not supported. Time columns: ISO strings and `format: "epoch_ms"` are supported; STDB `Timestamp` values decode to ISO strings. Fiscal years are labelled by the year they START. Value sampling reads a column once per engine (`refresh()` re-samples); spellings that appear only after sampling are not in the pushed-down IN list. One metric per question. Not yet: not-empty / not-equal / date-age filters written in the ontology file, a default filter a question can override, list results ("which … and since when"), grouping by month, "the last two years" as an age.

License: AGPL-3.0-only OR a Spitfire commercial licence (see LICENSE, LICENSE-COMMERCIAL.md) — the same terms as `@nexus-cortex/browser`, `@nexus-cortex/desktop` and `@nexus-cortex/librarian`.
