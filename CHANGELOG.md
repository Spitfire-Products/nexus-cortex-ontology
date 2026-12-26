# Changelog — @nexus-cortex/ontology

Releases before 0.2.0 were described in the git log of the monorepo and in the harness's changelogs; this file starts with 0.2.0.

## 0.2.12

Wrong figures that are on npm, and choices a page could not press. No new question form. Ontology files and configs load unchanged (one stricter check: an unknown operator in a definition's condition).

**Changed reading.** With a number, "in / within / during / over the last | past N weeks, months, quarters, years" (also without "in") is the period from the same calendar day N units ago up to and including today, as "last N days" already is; a day the earlier month does not have is its last day. Before, it was the N whole calendar periods before the current one, so on 2026-12-25 "revised in the last two years" counted 2024-01-01 to 2025-12-31 and nothing from this year. The negated form ("not revised in the last two years") now counts every other readable date (one written after today too, and says so), so the two forms are complements over the rows with a readable date. Unchanged: "last week / month / quarter / year" without a number, "previous N …" and "prior N …" (whole periods before the current one), "this …", "last N fiscal / calendar quarters or years". For the old reading write "previous two years". A source whose quarters default to fiscal reads a numbered "last N quarters / years" the new way too.

- Fixed (on npm): "no", "no.", "nr", "nr." or "#" meaning NUMBER was read as "not" ("how many forms no. AB-1" counted every other form). After an entity noun or a column word and directly before a token with a digit it is taken out (not before a code in brackets or quotes, after a comma, or written with a space: there it still reads as "not"). Where the column before it could be negated ("grade no 5"), or a column of the table holds the token, both readings are asked. A bare number straight after a noun ("jobs no 5") gives no figure.
- Fixed (on npm): "is document QA-3 current" counted ANOTHER record when QA-3 is no document and only stands in a `replaces`, title or parent column. Where the table has an identifier column, a code directly after its noun (or the only code of a question) must be that table's own identifier, or the column must be named in words; else the answer is refused and says where the code stands, with "which documents replace QA-3" in `try` when that is answered.
- Fixed (on npm): two stored values that differ only in punctuation ("A-5", "A5") were counted as one. A value written as stored is read alone; a spelling that only matches by folding is asked back when it matches more than one. Spellings the file declares in `values.canonical` stay one value.
- Fixed (on npm): "total offset of jobs …" answered with a number of rows. A sum of yours over that column (with the count's own conditions) is used and named ("sum of offset_mm"); with none, "total" is refused.
- Every choice carries a non-empty `ask`. Where no wording of its own exists it is the question followed by the reading (`…, reading "review" as next review date in …`), accepted only when that reading is offered for that question. A stored value with a space around it is offered without it.
- A summary names a definition by its label or name, not its id; a period's kind is said in words ("today included", "calendar quarter"); the question about empty dates no longer names a table and column. A choice under "not" is labelled by what it counts.
- A yes / no whose predicate is one word with its negation as a prefix (unapproved, unsigned, inactive, incomplete, invalid, disapproved, nonconforming …) is asked back as "not approved" is, in the short form without the entity noun ("is AB-1 unapproved"). A count ("how many unapproved documents") still reads the stored value.
- A given choice that was never offered and changes nothing is reported (`choicesNotApplied`; the command line prints it on stderr).
- "not revised in the last two years" also says how many rows hold a date that cannot be read, and that they are not counted. A linked table's column whose name holds a space no longer gives `source_error`. `validateOntology` refuses an unknown operator in a definition's `where`. `runEval` gives an error line for a case without `expect` instead of throwing.
- Known (found by the pre-publish pass, none new in this version): "no." before a code in brackets, in quotes, after a comma or written with a space still reads as "not"; a table with no identifier column (two rows share a code) still counts a code after its noun on a text column, and a code that does not stand directly after the noun is counted on any column that holds it; "is document AB-1 unapproved" (with the noun) tests the stored value; "how many jobs A-5" is refused when A-5 is only in a column that is not the identifier ("jobs with code A-5" answers); through a join "not <value>" drops rows with no linked record while saying empty ones are included; some offered `reading` questions with a period are refused when asked; an answer with choices takes about twice the time.

## 0.2.11

A source error on reserved words, readings that dropped rows or negated the wrong thing, and four forms of question that were refused. Ontology files and configs load unchanged.

**Behaviour changes.** A word that is only PART of a stored value is read without asking only when one value of the column holds it, at its head or with the rest in brackets, and the rest holds no word that changes the meaning (README lists them); the summary then says '"Quality" read as the stored value "Quality (QMS)"'. Otherwise ("approved" for "Not Approved"; "304 tube" held by two values) the values are asked back. SQL text (`explain`, the audit, the SpacetimeDB statements) quotes every table and column name. "with customer not Acme" and "with customer != Acme" count the rows with no customer, as "customer not Acme" always did (before: left out); "with a customer not Acme" still leaves them out. The summary of an "is not" condition ends "(rows with no value included)". A negation that opens a question before "how / what / show / count …" is refused (before: applied to a value further on). Zero-width characters are removed (before: refused, U+FEFF read as a space). Stored values that differ by `<`, `>`, `=` or `!` are no longer one value. Questions of the four forms below are answered or asked back where they were refused.

- Fixed (on npm): "how many approved documents" counted "Not Approved", "Pre-approved", "Approved (pending QA)" and other values that only hold the word.
- Fixed (on npm): a table or column named with an SQL reserved word ("then", "order", "group") gave `source_error`.
- Fixed (on npm): "with customer != Acme" / "with customer not Acme" dropped the rows that have no customer.
- Fixed (on npm): "not how many open jobs in the north" counted the jobs that are NOT open (and, on 0.2.10, "!= how many …" and "≠ how many …" too).
- Fixed: a stored value holding a symbol ("A<>B", "x>y", "u=v", "R&D", "<5") is matched as that value; before, most such questions were refused.
- Fixed: "June. 2026" (a full month name with a dot) is the month.
- A negative number can be asked after a comparison: "under -5", "between -5 and 5".
- New, read as a whole or not at all (README "Four forms"): the top place ("who published the most"), a negated period ("not revised in the last two years"), "need review this month" (asked back), one record's cell ("who wrote AB-12", "when is the next review of AB-12", "is AB-12 current").
- A top place asked with a verb counts your file's definition of the verb ("published") and names it; with none, "wrote / written / authored / created / made / owns / owned / holds" count per author, creator or owner ("documents per author"), and a status-like verb ("published", "approved", "signed off") is read only as a stored status of that word, else refused naming the verb. A period in it is read on a date the verb or its definition owns, else asked or refused.
- A yes / no about one record reads its predicate as the count does: a negated one ("is AB-12 not approved") is asked back, never a yes or a no; its two follow-up questions are read as written.
- A record is named by its own identifier in its own table and by nothing else; a noun before the code ("form AB-12") is the table read; the answer says what it read (`record`, "form AB-12: …"). One code in two tables is asked.
- "not published in the last two years", where "published" is also a stored value, is asked: the value, or the date.
- A negated period read on a date gives a figure without asking only when no row counted has an empty date. Where some have, it is asked back: count them as not revised, or leave them out, each with the question to ask next. A date the file calls "last revised" is read before the column.
- Known: a table whose identifier column is not read for values (`values.sample: false`) is not searched for a bare code and its records are not read by code: name the entity ("who wrote document AB-7" is refused, not answered from another table). A one-word stored value with its negation as a prefix (Unapproved, Unsigned, Inactive, Incomplete, Invalid) is a stored value like any other: "is AB-3 unapproved" tests exactly that value and says so; the words not / no / never / non are asked back. As under 0.2.10: Values that differ only by `+`, `#`, `%` or `&` ("C" and "C+") are still one value. "having customer not Acme" is refused (say "with customer not Acme"). "A-5" and "A5" are still one value in a filter. A total of a column with no definition can be read as a count ("total offset of jobs …"). Rows with an unreadable date are in neither choice of "not revised in …" (a warning says so). A linked table named with a space gives `source_error`. An unknown `where` op in a metric passes validation and gives `source_error`; a golden case without `expect` makes `runEval` throw. "May.2025" without a space is refused. "what is overdue" needs a definition in the ontology file with the synonym "overdue" (a fixed condition, or a yes/no column): a date compared with today cannot be written in the file. A record lookup reads a column of the record's own table only. "not revised in …" reads one date column: it does not fall back to another (an effective date) for rows with no revised date; make that date a column of its own in the data and call it "last revised".

## 0.2.10

Three wrong figures that are on npm, and two small points. Ontology files and configs load unchanged.

**Behaviour changes.** A symbol in a question is read with its meaning or the question is refused (`symbol_not_read`); before, it was dropped, also where some questions were then answered correctly by accident ("open | held", "$500" are refused now: say them in words). A word that only resembles a month is no longer a period. A polite lead-in before "how to" is `not_a_count`. An ordering answer has no count column when it would be 1 in every row (a golden case or a page that read it has to drop it).

- Fixed (on npm): a negation written as a symbol was dropped and the OPPOSITE was answered: "how many jobs != open" counted the open jobs (also `≠`, `!open`, `~open`, `-open`). It is now read as "not open". README "Symbols" says which characters are read, which say nothing and which are refused.
- Fixed (on npm): "in Marx", "in Mars", "in Marc" were March, "Junk" June, "Decor" December; an emoji or a sign ("how many jobs in 😀") counted everything.
- Fixed: "can you tell me how to open a job" and the other polite lead-ins (README) are `not_a_count`, not a count of the open jobs.
- Fixed (library): a `choices` value that is not a string is `refused`, reason `invalid_choice`, not `internal_error`.
- An ordering answer leaves out the count column when it is 1 in every row.
- A question with round brackets AND a connective ("and", "or", "nor", "but", `&`, `+`, a comma between conditions) or a negation anywhere in it is refused; brackets in any other question say nothing ("how many (open) jobs").
- Known: as under 0.2.9 ("approved" read as the column `approved_on`; "how can I get open jobs by customer" and "where do I have open jobs" are `not_a_count`). A dangling "in" at the end ("how many jobs in ?") still counts all jobs, as before. "/" between two values is refused ("north/web"): say "north and web". Two sentences in one question are refused.

## 0.2.9

A crash on an ordinary word, and the small points of the 0.2.8 validation pass. Ontology files and configs load unchanged.

**Behaviour changes.** `ask` and `run` no longer throw for an unexpected exception: they answer `refused`, reason `internal_error`. "how do I …", "how to …" and the openings like them are `not_a_count` also when a noun or a value of the definitions follows. Some "newest / oldest / top N" questions that were refused are now answered or asked back. With `try: false` the readings of an ambiguous date carry no reworded question. A definition, table or column called `__proto__` in an ontology file is refused when the file is loaded.

- Fixed (on npm since 0.2.7 or earlier): the word "constructor" in a question made the engine throw `TypeError` (the CLI printed `error:`). The cause was a lookup of a word in a plain object. Every lookup by a name that comes from outside (question words, `choices`, source and definition names, ids in files and queries, column names of rows) now sees only the object's own entries.
- Ordering: "latest 3 recipes", "three latest recipes" and "top three recipes by servings" are read as "3 latest recipes" / "top 3 recipes by servings"; a period or a condition may follow the column ("top 4 jobs by hours this month").
- `try: false` also leaves the reworded questions of a date choice unchecked (and not offered).
- README: tied last places are listed up to 25 rows, or N when N is larger, with a warning.
- Known: "approved" in "how many approved recipes last month" is read as the column `approved_on`, not as status = approved, where the definitions have both (`interpretation` says so, `summary` does not); it needs a preference between value and column, and its own measurement. "how do we …" is not one of the openings above. A period after the column that two date columns could take ("oldest recipe by tested date in 2025") is refused until the date is chosen.

## 0.2.8

A refusal a page can act on, and questions that are answered or asked back instead of refused. Ontology files and configs load unchanged. See README "When the engine refuses".

**Behaviour changes.** `summary` of a refusal no longer holds the list of definitions or metrics (it is in `interpretation` and in the new field `known`). Some questions that were `no_metric` or `dropped_words` are now `not_a_count`. Some "newest / oldest / top N" questions that were `operator_not_supported` are now answered or asked back. The readings of an ambiguous date are labelled with the column's name from the definitions (the ids are unchanged).

- New fields: `words` (`unknown` / `unsupported` / `ambiguous`) on every answer of `ask` that is not `ok`; `known` on `unanswerable`; `try` (at most three other questions, each run before it is offered; marked `differentQuestion`).
- New reason `not_a_count`: a question for content typed where a count is asked.
- A period with several possible date columns offers its readings with a reworded question each; "changed" / "updated" / "modified" are used once a date is chosen (before, every choice was refused and the question said "none of these readings can be counted").
- "newest", "latest", "oldest", "earliest", "top N", "bottom N" order the counted rows by a date or number column that the definitions single out or the person chooses (new reason `no_value_to_order`).
- The checks behind `try` are bounded: at most three, no row read (tables are counted), one time budget per refusal (`tryBudgetMs`, default 250), and `try: false` to switch them off. New optional `DataSource.count(table)` (built into the sqlite, memory, stdb and multi sources).
- An ordered answer carries `ordering: { by, rowsWithoutValue, rowsTotal }`.
- The fetch log has a third purpose, `check` (a rewording being checked); such statements are not part of any answer's `sources` and write no audit line.
- Fixed: on one engine, requests that overlap no longer see each other's statements (the audit line and a refusal's `sources` were taken from a shared log, as in 0.2.7). Statements are collected per call.
- `learn` counts `not_a_count` lines as it counts `no_metric` lines.
- Found by the pre-publish pass and fixed before release: the reworded question of an ordering choice keeps the number ("3 latest recipes" offered "latest recipes by tested date", which was then refused; it now offers "3 latest recipes by tested date"). Known, for 0.2.9: the word "constructor" in a question makes the engine throw (older than this release); "how do I open a job" gets a count where a noun of the definitions follows "open" (older); a condition after "by <column>" ("top 4 jobs by hours this month") is refused; `try: false` does not switch off the checks of a date choice's wordings.

## 0.2.7

Questions that 0.2.6 refused, or asked back with choices that could only be refused. Ontology files and configs load unchanged.

**Behaviour changes.** Some questions that were refused are now asked back or answered; `clarifications` can hold ONE choice; "not a procedure" (singular) beside another column that holds "procedures" is now asked back instead of answered from the exact spelling.

- A negated word that two columns spell differently ("Procedure" / "procedures") is asked back with one choice per column, and each choice is answered (0.2.6: `unknown_value`).
- "<noun> that are not <definition>" is answered (0.2.6: `negation_not_supported`): the rows of the count the question's NOUN names ("documents": its own conditions and joins), but those that meet the one condition the definition has beyond that count (rows with no value are counted). Two counts for the noun are asked back first, as for the noun alone. A definition with two or more such conditions, or with a join that count lacks, is refused; one that leaves nothing to count is said so.
- A count whose own definition goes through a join (its `joins` or a condition of its `where`) keeps its rows when the question excludes something ("not", "excluding", "without", "or"); before, rows with no partner over that join were added ("papers not north", a count through its departments: 296 -> 196 in the example shape; so "without a department" over such a count is now 0). A join only the question brings in keeps them, as before.
- "not A or in the B" keeps "not" on B, as "not A or B" does (before, B was read as a condition that holds).
- A second two-way word after a choice is asked, not refused.
- A choice that can only be refused is no longer offered. A definition whose data is missing (no date column, a column it does not reach) is still named, as before. Where one reading is left that can be counted it is asked for, said in words; where all choices give the same figure the question is answered; where none can be counted the question is refused with the readings named.
- "not done or held" with `done` chosen as a status excludes both, also when the later word is the chosen one ("not held or done").
- "how much": a sum offered where the table has no quantity column can be chosen (choosing it asked the same question again).
- A trailing "only" / "just" in a question with a condition and no negation is grammar.
- A suggested question has its own field, `ask`.
- The accounting check accepts these three shapes and requires the negation in them: a chosen word after "not a" / "not in the", a later word of an "or" list after a negation, and the complement of a definition (only for the noun's count and the one condition beyond it). It also claims the plural spelling in another column for a negated singular.
- The message for "not A or B" over two columns names the rewording ("not A and not B").

## 0.2.6

**Do not use 0.2.5.** Where a small word such as "done", "now", "made", "will" or "us" is also the NAME of a column, 0.2.5 dropped it and answered `ok` with the unfiltered total ("how many done events": 414 instead of 67; 0.2.4 was right). Upgrade to 0.2.6.

**Behaviour changes: some `ok` figures are different, and some questions that were `ok` are now asked back (`ambiguous`) or refused.** Ontology files and configs of 0.1.x / 0.2.x load unchanged.

A figure is given only for ONE reading. For a word of the grammar lists (or a value of several words that contains one) there are four outcomes:

1. **grammar**: it is no value and no column's name, and it stands in a grammatical position: skipped;
2. **a condition with one reading**, where only a condition can stand ("with status done", "done parcels", "to do orders", "are now"): applied, and `interpretation` says so;
3. **two or more readings**: `ambiguous`, no figure, also with `allowPartial`. Each reading is listed, and `choices: { "<word>": "<reading id>" }` answers it. That is: the value or plain grammar ("how many orders have we made", "not done now", "all in all"); a value of one column and the name of another, or of a yes/no column ("done" as a status and as a column `done`; "to do" as a status and as a column `to_do`); a value that starts with a negation ("not done") and the negation of the shorter value;
4. **no reading**: `unknown_value`, as before.

**An accounting check before every figure.** A second, deliberately simple reading of the question (`accounting`) compares what the question says with what the query does, and can only refuse: a value, a negation, a period, an operator or a definition's words that the query does not use; a word with two readings that nothing pins (a column's name beside it does); a `choices` answer the query does not do exactly; a condition, grouping or period that no word of the question asks for (`refused`, `internal_mismatch`). See README "Why an answer is asked back".

**Suggestions are checked.** A question offered for a reading is asked of the engine first; one that does not get that reading is not offered, and the reading says "answer with choices".

**`choices` / `--choose`.** The CLI splits `--choose` at the FIRST `=` (0.2.5 and earlier split at the last, so no reading id holding `=` could be chosen), and an ambiguous answer prints one ready-to-paste command per reading. A choice takes its word: nothing else reads it again, and a negation before it belongs to the chosen reading.

- **A reviewed definition is the reading of the exact phrase it names**: where a label or synonym equals the question's words (case and plural aside, "a" / "an" / "the" free), those words are no value, column name or small word of their own, unless two definitions match them, a column's name, a list, a negation or a grouping word beside the phrase says otherwise, or a longer stored value reaches beyond it.
- **A column named by a small word is a column like any other.** A yes/no column `done`: "done tasks", "tasks are done", "tasks were done" are its yes rows (0.2.4 and 0.2.5 answered all tasks). "<column> yes" / "<column> no" asks for them by name, a name of several words too.
- **A value of several words is read as one, before the noun too**: "to do orders" is the status "to do" (0.2.4 and 0.2.5 answered all orders).
- **A short code written in capitals is never a small word**: "how many open AT orders" filters country "AT" (0.2.5 and earlier dropped it after another condition and answered every open order). Written small ("at") it stays a small word. Where a place can follow it ("orders AT the north depot") it may be the preposition, and the question is refused.
- "with shape crate" where the column "shape" holds "crates" is refused (it was read as "has a shape").
- **After a column's name the word is that column's value**: "jobs with status made" is not taken by a definition labelled "made jobs". "without status not done" is the negation of the value, not "has no status".
- **A list after "excluding", "except", "except for", "without" or "other than" is excluded as a whole**, also across columns and yes/no columns: "excluding high and web" leaves out every high order and every web order (0.2.5 and earlier excluded "high" and REQUIRED "web"). Also joined by ",", "or", "nor" or "&". Where a later value could be either, the question is refused.
- **After "not" or "no", "A and B" is asked back**: neither of them (`scope:all`) or only A excluded (`scope:first`). "not A and not B", "not in AT and not in DE" have one reading and are answered.
- **A choice keeps the negation**: "excluding held and done" with `done` chosen as a yes/no column counts its "no" rows. So does a short code that is also a small word ("excluding web and OR"), which is an item of the list wherever it can govern nothing ("not held and OR" is asked back like any "not A and B"); a period listed after an excluding word ("excluding web and last month") is refused, never silently counted in.
- **After an excluding word everything is left out; what should be counted goes before it** ("excluding", "except", "without", "other than", "apart from", "aside from", "but not", "not counting", "leaving out"): a value, comparison or period that would be required or counted within after such a word is refused, a period after it included ("orders last month excluding web" is the working form); only a last "by" / "per" grouping may stand there.
- **Limiting words**: where a column holds "only", "just", "solely", "exclusively", "alone", "other", "but", "either", "both", "each" or "every" as a value, that word is asked back (the word, or the value) and never silently read as the value. "other than" is always the negation.
- **Two values of one column side by side are either of them** ("north south orders", "AT DE orders"), and the answer says so. With another word between them they are refused; "A or B", "A, B and C" are one list.
- "amount over 100" beside a column that holds the value "over" is the comparison, and is answered.
- **"not A or B" with B bare** ("not on hold or done", two different columns) is refused: the negation may reach both or only the first.
- **"tasks were done" beside a date column `done_at` that is empty for some rows** is refused (0.2.5 and earlier read "done" as grammar and answered all rows); name the column ("with done at") or a period ("done this month"). A date column that is never empty changes nothing ("orders were created").
- **The period does not take a value's word**: "orders in IN today" and "from IN last month" keep the country "IN". A code written in capitals where it could be the period's own preposition ("orders IN today") is `ambiguous`.
- **A small word is never taken from a longer value**: "all" is not read as "all clear" (0.2.5 and earlier matched it in part).
- **"HR customers orders" counts orders**: of a parent's noun followed by its child's noun, the second is what is counted (0.2.5 and earlier counted the customers who have orders).
- **A unit suffix is dropped from a column name only for number columns**: `made_in` is "made in", no longer also "made".
- A column value that is also the name of a column of the query is no longer excused as that name: it is used or reported.
- Answered again (refused by 0.2.5): "can you tell me how many orders we got", "how many documents got approved last week", "how many documents except those in Sales".

## 0.2.5

**Behaviour changes: some `ok` figures are different, and some questions that were `ok` are now refused.** Ontology files and configs of 0.1.x / 0.2.x load unchanged.

- **Correction to 0.2.4.** Its notes said that a stray argument beside `semantic_query` is refused by the MCP server. It was not: with the MCP SDK as installed, `filters`, `time`, `groupBy` or a misspelling written beside `semantic_query` was dropped and the answer came back `ok` without it (the unfiltered total). 0.2.5 refuses it, on EVERY tool: the server compares the arguments with the tool's own list before anything runs, names the unknown ones, and `tools/list` says `additionalProperties: false`.
- **A small word is grammar only where that can be told.** 0.2.4 and earlier skipped a fixed list of words wherever they stood: "how many done sites" answered the total of ALL sites, "with status done" was read as "status is not empty", and "how many employees in IT" answered everybody. Now:
  - a word a column holds is applied like any value ("IT", "US", "IN", "OR", "A", "to do", "done"), except where it can only be structure ("in Sales", "do we have", "show me", "are there", "in total");
  - a word no column holds is skipped only as a participle or auxiliary at the end after "was / were / have been / did" ("how many bends were done"), as politeness, a pronoun or a sentence word; before the counted noun, after a dimension's name, after "that are / which were / are", or negated, it is `unknown_value` with the known values;
  - a column that lists no values is asked for the word before the word is skipped (one short query per such column; visible in the audit statements). If it holds it, the question is refused: give that dimension `"values": {"sample": true}`;
  - "existing" and "overall" are no longer filler: they say which rows are meant, so they are refused unless they are values;
  - where a word was read as grammar although it could have been meant as a condition, `interpretation` says so.
- **Unreadable dates are said.** A date is `YYYY-MM-DD` (a day that exists) or an ISO 8601 date-time; in an `epoch_ms` column, a number. Rows with anything else are in no period and on no day, and every answer that uses that column for time now carries an `UNREADABLE DATES` warning with the count (also with `--json`). Other forms ("12/05/2026", "Dec 5 2026") are no longer read in some time zones and not in others: they are read in none, and a day that does not exist is not a day. The check reads the whole column (up to the row cap) for each such answer.
- **`in []` on a date column** matches nothing, as on every other column (0.2.4: `source_error` "Invalid time value"; `neq []` still keeps every row).

## 0.2.4

**Behaviour changes: some `ok` figures are different, and some questions that were `ok` are now refused.** Ontology files and configs of 0.1.x / 0.2.x load unchanged.

- **"in the last N days" / "past N days" is N calendar days that end today** (today included, in the configured zone). 0.2.3 counted N+1 days: "last 7 days" covered 8. The interpretation line states the range, the number of days, "today included" and the zone. "last N weeks / months / quarters / years" keep their meaning (whole periods before the current one).
- **"last day" / "past day" without a number is refused** (`operator_not_supported`): it can mean yesterday, today or the last 24 hours. Ask "today", "yesterday" or "in the last 1 day".
- **"previous day" / "previous N days" are whole days before today** ("previous day" is yesterday; 0.2.3 also counted today).
- **A value only a linked table has is not quietly taken from it** when the counted table has its own column of the same meaning (the same column name, or a shared synonym): "how many active documents", where documents have a `status` without "active" and departments have one with it, is now `unanswerable` with the new reason `ambiguous_value`. Name the linked thing ("documents in active departments", "documents of departments that are active") and it is answered through the link as before. A linked thing called by its own name ("documents in Sales", "Sales documents") is answered as before.

- **Date columns are compared by whole days of the time zone.** A condition on a date column in `data_sql` / `nexus-ontology query` (`eq`, `neq`, `in`, `gt`, `gte`, `lt`, `lte`) takes a day as `YYYY-MM-DD` and means the calendar day of the stored date-time in the zone; 0.2.3 compared the text ("sent_at = 2026-12-22" matched nothing). Anything else (a date-time, "yesterday", a day that does not exist) is refused; a column of epoch milliseconds also still takes a number.
- **Period figures change where stored date-times carry an offset.** Stamps written "+00", "+09" or with " UTC" were left out in every zone, and in UTC an offset such as "-08:00" was compared as text (the wrong day near midnight). Both are now read as the instant they are.
- **`data_sql` / `nexus-ontology query` are strict.** A misspelled or unknown key (`filter`, `group_by`, `timezone` inside `time` …), or a key its op does not read (`value` on `linked`, `join` on `eq`), is refused (`invalid_query`) and named; 0.2.3 dropped it and answered without it. The `data_sql` input schema says `additionalProperties: false` (the MCP server then refuses the call before the engine sees it, also a stray argument beside `semantic_query`).

### Notes
- Fixed: `data_sql` and `nexus-ontology query` crashed on the filter ops `any`, `linked` and `unlinked` of 0.2.3, and the `data_sql` input schema demanded a `value` (and a `dimension`) from ops that have none.
- Fixed (structured path): a boolean value on a 0/1, yes/no or true/false column gave a wrong figure with `neq` (every row) and a source error with `eq` / `in`; an unknown `time.zone` was accepted; `data_sql` silently dropped `time.dimension` and `time.zone`; a `time.dimension` a metric does not offer was ignored; a malformed query (a filter that is not an object, `filters` that is not a list) threw instead of being refused.
- With `ambiguous_value`, `allowPartial` answers without the word (`partial`, `ignored`), except where it was negated or joined by "and" / "or".
- The drafting code did not change: drafts are not re-drafted.

## 0.2.3

**Behaviour changes: more questions are refused, and some `ok` figures are different.** 0.2.2 could answer `ok` while reading a word as something else ("or" as "and", a "by X" that was swallowed, "today" as the UTC day, a count of one table for a question about another, the total of a column for "how many ... with X"). Ontology files and configs of 0.1.x / 0.2.x load unchanged.

- **Operator words are never ignored.** `or either neither nor both and except excluding only just within during over under above below between at least at most more than less than fewer than other than as of this next top bottom first last latest newest oldest each every per by average mean median total sum percent percentage share ratio versus vs compared since until till before after today yesterday tomorrow` are done at the place they stand, or the answer is `unanswerable` with reason `operator_not_supported`, naming the word. `only`, `just`, `within` and `during` are no longer filler. `allowPartial` does not turn an unsupported operator into a figure (it still answers past a dropped WORD).
- **"or" is a real or** between values, yes/no and "no X" / "with X" conditions and a definition's own condition; where it can be read two ways (beside another condition, mixed with "and", with a period) it is refused. It is never read as "and".
- **The thing asked about is what is counted.** "how many departments ..." is not answered with a number of documents. A condition on a linked table ("departments with documents in force") counts the departments that have at least one such row, and the answer says so; otherwise `subject_not_supported`.
- **Days, weeks and months are read in a time zone**: `timezone` (IANA) on a source or on the config, `--timezone`, the engine option `timezone`, else the `TZ` variable, else the system zone. The answer says which zone and which range when the zone is not UTC or the period is a day or a week.
- **"by X" / "per X" / "for each X" group by X** (by the key, labelled with the name, so two rows of the same name stay apart) or are refused. Rows with no value form their own group.
- **A negation across a link counts the rows with no link** ("not in X", "without a department"), also when the definition declares the join.
- **"how many <things> with <number column>"** counts the rows where it is greater than 0 and says so. A total or an average is given only when the question asks for one (total, sum, average, how much).
- **A shared column name is not a link.** A value that only an unrelated table holds is "no such value" (`unknown_value`), not 0. A column called `item` no longer makes "stock items" mean "stock rows".
- A count that is 0 only because of the definition's own conditions is `unanswerable` (`outside_definition`) when the question named a code.

### Notes
- `SemanticQuery` (`data_sql`) has new, optional parts: filter ops `any` (a list of filters: at least one holds), `linked` / `unlinked` (with `join`), `keyed` and `exists`.
- `learn` never proposes an operator word as a synonym or a value alias.
- A metric whose phrase is split by a negation or a grouping word is not matched ("parcels without sealed" is not "sealed parcels").
- Two values of one column after two separate cues joined by "and" are refused: name them in one list ("A or B").
- Refused and not yet built: top / bottom / first / latest, median, percentages, shares and ratios, comparisons of periods, before / after / until, tomorrow / next ..., a condition on a count ("more than 3 documents").
- The drafting code did not change: drafts are not re-drafted.

## 0.2.2

fix: a negation on a yes/no column that is not named like a flag answered ok 0 in 0.2.1 ("orders without a gift" was read as "gift is empty").

- What a column IS decides how "no X" / "without X" / "with X" are read, whatever it is called. From the data alone it is yes/no when both members of one pair are stored (0/1, true/false, yes/no, y/n, t/f; any case; empties aside), or the single stored value is a whole word (yes, no, true, false) or a 0 / 1 in a boolean or integer column. A lone Y, N, T or F, or a lone 0 / 1 in a text column, is not enough: then the file's declared values or the name decide, else the question is unanswerable. The source is asked once per column per engine (`SELECT DISTINCT … LIMIT 12` on SQLite; a source without that query is read up to the row cap). Where the file's values, the declared type (boolean) or the name promise yes/no and the stored values are something else or nothing, or where the source does not answer, the question is unanswerable.
- "no <dimension>", "without <dimension>", "missing <dimension>", "<dimension> not set / empty / blank / missing" name the dimension itself: a yes/no column is false, any other column is EMPTY. It is never turned into "not equal to" some value that happens to contain the word (0.2.1 answered "no approver" as "not <the approver whose name contains it>"). "not <value>" is every other value, rows with no value included, and the answer says so.
- "with <dimension>", "having", "that have": the yes rows of a yes/no column, else the rows that have a value (0.2.1: unanswerable). New filter operator `present`.
- A number column has no "no X" / "with X" unless it is empty somewhere and never 0; a column that is never empty gives a count of 0 only when it is a text or date column.
- A name of a dimension is no longer matched as a partial VALUE, and it wins over a value word inside it ("without a shipped at" is the date column, not the status "shipped").
- A `DataSource` may offer `distinct(table, column, limit)` and `columnType(table, column)` (both optional).
- The drafting code did not change: drafts are not re-drafted.

### Notes (how the doubtful cases are read)
- Only "yes" (or 1 / true) and empty stored: empty counts as no, and the answer says so.
- 0, 1 and empty stored: "without X" counts the zeros only; the answer says empty rows are not counted.
- A number column takes "no X" / "with X" only if it is empty somewhere and never 0.
- A boolean column with nothing stored is unanswerable, not 0. The declared type is read for SQLite only.
- A column's reading is kept until the server restarts or `refresh()`.
- Placeholder text ("N/A", "none") is a value, not an empty column.
- "with a X and a Y" does not chain: unanswerable.

## 0.2.1

**Behaviour change: an answer is never `ok` while a word of the question was dropped.** A question with a content word nothing used, a named value that does not exist, or a negation that cannot be honoured is now `status: 'unanswerable'` with `droppedWords` and NO figure (0.2.0 answered `ok`, sometimes `partial: true`, sometimes with no mark, with the total over everything). `allowPartial` (engine option, `ask --allow-partial`, `data_query {allowPartial}`; off by default) restores the old answers. Ontology files and configs of 0.1.x / 0.2.0 load unchanged. In `tests/trust.test.ts` one of the 25 replayed questions changed, for this reason: "… during the last calendar quarter" was `ok, partial (during)` and is now a plain `ok` with the same figure.

### Answers
- New field `droppedWords`; `partial` / `ignored` stay on such an answer. `reason`: `dropped_words`, `unknown_value`, `negation_not_supported`. The message names the words, the known values of the dimension, or the closest definitions.
- Words that used to be swallowed without a trace are ordinary words now: "cost", "part", "tube" and their plurals (leftovers of the example database), any number nothing used, a word of a dimension or table the query does not use, letters outside a–z.
- A value is looked up in the dimension the words before it point to ("approved by X", "owned by X", "of type X", "in the X department"): its synonyms and column name are the cue (no new key in the file). A value it does not hold is unanswerable. A plural finds the singular value; "exactly X" takes whole values only.
- A code (`ABC-001`, `A-1042/3`) is one token that matches a value whole or not at all, never by its pieces.
- Negation ("not", "no", "without", "never", "except", "excluding", "other than", "n't"): `value != x`, a yes/no column false, or a column of the counted thing empty; otherwise unanswerable. New filter operators in a `SemanticQuery`: `neq`, `empty` (applied in code, after the joins). "or" across two different definitions is refused instead of read as "and".
- "by which X" keeps its grouping; "by A and B" groups by both; "X per Y" with a count of X and a count of Y groups X by Y instead of asking which metric.

### Config
- With `ONTOLOGY_CONFIG` (or `--config`) set, a file that is missing or unreadable is an error naming it (CLI exit 1, the MCP call fails). No other config in the search order answers in its place.

### Drafting (`connect`)
- Column types are read from all non-empty values (up to 100,000 rows), not the first 25; an empty date column is no longer typed epoch milliseconds.
- Two or more date columns: `timeCandidates` on the metrics (optional key, ignored by 0.2.0): the question's verb chooses, else it is `ambiguous` (`--choose time=<dimension>`).
- A join whose key values never meet is `"unreviewed": true`. No total / average / minimum / maximum of yes/no columns.
- The "is read before … and replaces it" note is printed only when it is true after the write.
- A file under `"reviewed": false` with no `draftedBy` that does not read like a generated draft is never drafted over (the answers say how to mark it).
- The drafting code changed (`DRAFTER_VERSION` 0.2.1): unreviewed drafts of older versions are re-drafted on their next question (old file kept as `.bak`; a draft a person changed, `revision` above 0, is left alone), approved ones get a notice.

### Not yet
- Not-empty / not-equal / date-age filters as syntax in the ontology file.
- A default filter that a question can override.
- List results ("which … and since when").
- Grouping by month.
- "The last two years" as an age.
- A positive yes/no phrase ("documents that are numbered") without a metric of its own: unanswerable.

## 0.2.0

Three ideas, all deterministic (no model is needed for any of them) and additive: an ontology file or config written by 0.1.x loads and answers exactly as before.
Backward-compatibility test: `tests/trust.test.ts` replays 25 questions against a fixture captured from the 0.1.4 build and requires every answer to be equal once the new fields are removed.

### Trust levels per definition
- `trust?: 'certified' | 'reviewed' | 'draft'` (+ `certifiedBy`, `certifiedAt`) on entities, dimensions, metrics and joins. A definition without `trust` is `reviewed` in a reviewed or hand-written source and `draft` in an unreviewed source; a join with `unreviewed: true` is `draft`.
- The resolver prefers the more trusted definition when two fit the same words (metrics, dimensions, values); equal trust stays `ambiguous`; an explicit `--choose` always wins.
- Every `ok` answer reports `trust` (the lowest level among the definitions it used) and `draftDefinitions`; each `definitionsUsed` line carries its level; a `DRAFT:` warning names draft definitions unless the whole source is already marked unreviewed.
- CLI: `certify <source> <kind>.<id> [--by name]`, `uncertify <source> <kind>.<id>`; `describe` shows the level of every definition (and joins). Certifying is a person's act: there is no MCP tool for it.

### Proposals with human review, fed by usage
- `<ontology>.proposals.jsonl` (append-only): proposals (`id`, `when`, `by`, `kind`, `target`, `change`, `reason`, `evidence`, `status`) and review lines. Kinds: `add_synonym`, `add_value_alias`, `add_metric`, `add_join`, `add_dimension`, `edit_description`.
- MCP tools `data_propose` (writes a proposal, changes nothing; not registered under `ONTOLOGY_READONLY`) and `data_proposals` (list). A change is validated on a copy first; duplicates return the existing id; a rejected proposal is not raised again; at most 100 pending.
- CLI: `proposals <source> [--status ...]`, `review <source> <id> --accept|--reject [--note] [--by]`, `review <source> --accept-all --kind <kind>`. Accepting applies the change atomically (lock, validate, tmp + rename), sets `trust: reviewed` on new definitions, clears the certification of an edited certified definition, bumps `revision`, writes the changelog. Two reviewers racing on one proposal: one wins.
- `learn <source> [--min-count 2] [--dry-run]` reads the audit file and writes proposals only: near-spelling (edit distance to exactly one target), rephrase-pair (a failure followed within 10 minutes by a rephrase that worked), and a gaps report. Rules are listed in the README.

### Lineage and replay
- `revision` (integer, in the ontology file) and a content hash (sha-256 over canonical JSON, computed on load). `<ontology>.changelog.jsonl` records revision, when, who, what and both hashes; the replaced revision is kept under `<ontology>.revisions/`.
- Every answer carries `sources`: tables, columns, joins, definitions with their trust, `ontologyRevision`, `ontologyHash`; tables and columns equal what the fetch guard saw (the eval checks it in every golden case).
- Every question is appended to `<ontology>.audit.jsonl` with its revision, hash, clock, choices and a result hash (off with `ONTOLOGY_NO_AUDIT=1` or `"audit": false`; nothing is written under `ONTOLOGY_READONLY`). `replay <source> <line|id|last> [--logged]` re-runs a logged question and says whether the definitions or the result changed.

### Other
- `approve` bumps the revision and logs who approved. A draft a person has changed (revision above 0) is never re-drafted. A draft written by 0.1.4 is current (the drafting code did not change in 0.2.0): upgrading does not re-draft drafts or flag approved ones.
- Eval: every golden case now also checks that `sources` equal the fetch guard's log (`sources-equal-guard=n/n`); a golden case can require `trust` and `draft`.
- `examples/make-shop-db.mjs` builds the small synthetic example database used in the README.
