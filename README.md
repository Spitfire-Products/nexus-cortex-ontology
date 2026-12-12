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
claude mcp add nexus-ontology -- nexus-ontology-mcp     # tools: data_describe, data_query {question, source?, choices?}, data_sql {semantic_query, source?}, data_detect, data_connect, data_approve, data_remove
```
With no config the built-in **synthetic** tube / CNC job-shop plant is used (4130, 304/316, 6061, mild steel; laser tube cutting, CNC bending). All fixtures are generated; there is no real customer data in this package.

## What comes back
`{status: 'ok'|'ambiguous'|'unanswerable'|'refused', columns, rows, units, explain, definitionsUsed, interpretedTime:{from,to,kind}, interpretation, summary, warnings, ...}`

- **ok** — an answer that did not use some words of the question (`ignored`) is labelled `partial: true` (the CLI prints `[ok, partial — not used: <words>]`, a `PARTIAL` warning names the words; plain filler such as `done`, `made`, `have`, `there`, `please`, `list` is never counted): the figure answers the question WITHOUT them. `explain` is the "SQL": the pushed-down `SELECT`s plus the in-code join/aggregate steps; `definitionsUsed` lists the metric/dimension/value/join definitions relied on; `interpretation` records every rule applied (e.g. `part.od_in > 2 in (strict: "over" excludes the boundary value)`, `"4130" -> part.material = 4130 (also stored as: AISI 4130, 4130 CrMo, ...)`, `50.8 mm = 2 in`, ignored words).
- **ambiguous** — a mention that fits 2+ definitions ("waste" = scrapped pieces vs scrapped remnant length) returns `clarifications` with each interpretation's definition. Never a guess. Re-ask with `choices`.
- **unanswerable** — `missing: ['eb_material_costs', 'eb_material_costs.cost_per_ft']`: names exactly the table/column the source lacks (checked against the live schema), or that no metric / no time dimension matches.
- **refused** — write/DDL phrasing, governance-excluded terms, row cap, timeout, invalid semantic queries.

## The source can only do very little (by design)
The target is SpacetimeDB, whose SQL is `SELECT cols FROM t [JOIN] [WHERE pred] [LIMIT n]` plus `COUNT(*)` — no SUM/AVG/GROUP BY. So the engine pushes down only simple filters (equality, range, IN→OR-chain) and does joins-by-key (inner, optionally **as-of**, e.g. "price effective on the scrap date"), grouping and SUM/AVG/MIN/MAX/COUNT **in code**. Every adapter re-applies the full filter itself.

`DataSource` = `{tables(), columns(t), fetch(t, {columns, where, limit})}` with three adapters: `memory` (tests, fixtures), `sqlite` (built-in `node:sqlite`, opened read-only, no native dependency) and `stdb-http` (`POST https://maincloud.spacetimedb.com/v1/database/<db>/sql`; Option columns `[0,v]`/`[1,[]]` decoded; only a single `SELECT` is ever sent; the bearer token is read at runtime from `~/.config/spacetime/cli.toml` and never logged or placed in an error).

## ontology.json (see `examples/ontology.json`)
`entities` (table + primary key), `joins` (keys, cardinality, optional `asof`, `normalize` = compare keys after value-linking), `dimensions` (column, `type` string|number|date, `unit`, `synonyms`, `values.canonical` aliases + `sample` distinct values from the source), `metrics` (`agg` + a small expression over `entity.column`, required `joins`, fixed `where`, `unit`, `synonyms`, `time` dimension), `time` (`defaultQuarter` calendar|fiscal, `fiscalYearStartMonth`), `governance` (`excludeTables`, `excludeColumns`, `excludeTerms`, `maxRows`, `timeoutMs`). The loader reports every problem with its path; an ontology that uses an excluded column is rejected.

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
`nexus-ontology --help` lists every command with an example (`--version` prints 0.1.4); an unknown command exits 2 with that help. Every output ends with what to do next (`connect` → look at the draft, approve, ask; `sources` → approve an unreviewed draft, or detect and connect when nothing is connected).
- **Detect** looks in a directory (3 levels deep; symlinks, `node_modules`, `.git` and other dot-directories are skipped; the filesystem root, your home directory, credential folders and system directories are refused). It reports SQLite files **by their header**, not their extension (a text file named `x.db` is not one), SpacetimeDB module markers (`spacetime.json`, a Cargo.toml that depends on `spacetimedb`) with the database name when a config file states it, and the **names** of connection variables in `.env`-style files (`DATABASE_URL`, `PG*`, `MYSQL_*`, `*_DSN`, …) — never their values. Only sqlite and stdb have adapters, so a `DATABASE_URL` is reported as "found, adapter not available".
- **Connect** validates first (a SQLite file must exist, be a regular file, carry the SQLite header and not sit in a refused place; a SpacetimeDB database needs a name and an http(s) host), opens the source **read-only**, introspects it, drafts an ontology and shows you what it found. `--dry-run` writes nothing at all. A real connect writes the draft to `~/.cortex/ontology/<name>.draft.json` (`<project>/.cortex/ontology/` with `--project`) and registers the source atomically in `~/.cortex/ontology.json` with `"reviewed": false`, `addedAt` and, for a file, `root` (its directory). Unknown keys and your other sources in the config are preserved; a config that is not valid JSON is refused and left untouched. The first source in a new config becomes the default (the built-in demo is never kept as the default). **No credential is accepted anywhere** — not as an argument, not in a URL, not in the config: the SpacetimeDB adapter reads the CLI login at run time (`spacetime login`).
- **Read-only, enforced.** Statements are only ever parameterised `SELECT`s built from validated identifiers (the stdb adapter additionally refuses anything but a single `SELECT` before sending it). A SQLite file is opened with `SQLITE_OPEN_READONLY` plus `PRAGMA query_only`. Opening a WAL-mode database read-only with the plain flag would create `-shm`/`-wal` files beside it, so the adapter opens a WAL database that is at rest through the immutable URI (nothing is created), a WAL database an application has open through the plain read-only open (the files already exist), and refuses one that was not closed cleanly. Connect compares the database file and the files beside it before and after reading and fails if anything differs. Secret-looking columns (`token`, `secret`, `password`, `api_key`, `salt`, `hash`, …) are excluded from the draft and their values are never selected.
- **Unreviewed.** A drafted source is usable at once, but every answer from it carries `unreviewed: true` and the warning *"These definitions were drafted automatically and have not been reviewed; treat the figures as provisional (approve with: nexus-ontology approve <name>)."* (the CLI prints it on its own line). A draft carries no value spellings: a word in a question that names a column VALUE ("west", "shipped") is not recognised and shows up under `ignored words` in the interpretation, with status `ok` and the figure for all rows; add `"values": { "sample": true }` to that string dimension in the draft to make it filterable. Edit the draft file if you like, then `approve`: the file is validated again and an invalid one is refused with the problems listed. A source with no `reviewed` field (a hand-written config, the fixtures) behaves exactly as before.
- **Which source answers.** With no `--source`, a source whose `root` contains the current directory wins (the nearest root first), else the configured `default`, else the first source. A config without any `root` behaves as before. The package reads the first config file it finds (`$ONTOLOGY_CONFIG`, `<cwd>/.cortex/ontology.json`, `~/.cortex/ontology.json`), so a project config replaces the global one while you work in that directory.

**What a draft contains (0.1.1).** A count per entity; a sum for quantity-like numeric columns; an average, a minimum and a maximum for every other numeric column ("average springback", "maximum wall"); text columns with few distinct values (40 or fewer, including code-like ones such as `machine_id` = `M-TB1`) are value-linked, and a value word that is only part of a stored value ("304 tube" for `304 tube 2.0x0.083`) selects every value containing those words. `connect` labels the numbers next to table names as column counts, and when two tables share an `x_id` column that no entity is named after, a review note says why no join was drafted.

**Agent tool approval.** When the AGENT calls `data_connect`, `data_approve` or `data_remove` the harness asks you first (like a file write); commands you type yourself (`nexus-ontology connect …`, `cortex ontology connect …`) do not ask — you are the one acting.

### Package-level switches (not harness levers)
- `ONTOLOGY_READONLY=1` (or `true`): the three write tools (`data_connect`, `data_approve`, `data_remove`) are not registered and `nexus-ontology connect|approve|remove` refuse (even a dry run). `detect`, `sources` and every question tool keep working. The harness sets it for sub-agents.
- `ONTOLOGY_NO_DEMO=1` (or `true`): with no config file there are **zero sources** instead of the built-in synthetic demo. Every question tool then answers `unanswerable` (`reason: no_data_source`) and tells the agent to offer `data_detect` / `data_connect`. The harness sets it for its in-process server, always. Run by hand without it, `nexus-ontology` keeps its demo.

## Planners
`RulePlanner` (deterministic) and `ModelPlanner` (any OpenAI-compatible `/chat/completions`; strict JSON validated against the ontology; must keep every resolved filter and the time range; falls back to the rules on any failure).

## Config (`~/.cortex/ontology.json` or `$ONTOLOGY_CONFIG`) — written for you by `connect`; hand-written files keep working
```
{ "sources": { "shop": { "ontology": "/srv/ontology/shop.json", "source": { "type": "stdb", "database": "my-shop-floor", "tables": ["sf_jobs", "sf_operations"] } } },
  "default": "shop", "planner": { "type": "model", "baseUrl": "http://localhost:11434/v1", "model": "llama3.1:8b" } }
```

**0.1.2 (field fixes).**
- **A draft remembers its version.** `draftedBy` in the draft file is the package version that wrote it. On the next question an UNREVIEWED draft written by an older version (or by one that recorded none, i.e. every 0.1.0 / 0.1.1 draft) is re-drafted automatically from the live database; one line says so and the previous file is kept as `<draft>.<version|unversioned>.bak`. An APPROVED draft is never overwritten: every answer carries a warning, and `sources` / `cortex ontology status` print a note, saying how to pick up the new defaults (`remove <name> --delete-draft`, `connect` again, review, approve). The answer's status never changes.
- **"How much" and "where".** `how many <entity>` counts rows; `how much <entity> …` sums the one quantity-like numeric column (qty, quantity, on_hand, amount, stock, balance) and `… and where` groups by the one location-like column (location, bin, warehouse, site, rack, shelf, area). Zero or several candidates: status `ambiguous`, listing them (`--choose "how much=<metric id>"` / `"where=<dimension id>"`).
- **Proposed joins.** Two tables that share a column ending in `_id` and have no declared relationship get a join in each direction in the draft, marked `"unreviewed": true` with a review note. This package's approval model is per source (the whole draft is approved at once) and an unapproved draft is already usable with every answer labelled, so an answer that uses such a join is given, labelled with an `UNREVIEWED JOIN` warning and `unreviewedJoins` (status stays `ok`); `approve` lists the proposals that are still marked. Delete the `"unreviewed": true` line once the join is checked (a repeated key in the joined table can count rows more than once). Where a word fits both the metric's own table and a table reached only through such a join (a machine id present in both), the metric's own table is used.
- **Numbers.** Figures show two decimals with thousands separators (`1,234.5`, `7,199.56`); a small value keeps enough decimals for three significant digits (`0.097 in`, not `0.1 in`); whole numbers are shown whole.

## Status / known limits
Status: 0.1.4. `connect` needs Node 22.5+ for SQLite files (built-in `node:sqlite`). Only sqlite and stdb can be connected; Postgres / MySQL connection strings are reported by `detect` but not supported. Time columns: ISO strings and `format: "epoch_ms"` are supported; STDB `Timestamp` values decode to ISO strings. Fiscal years are labelled by the year they START. Value sampling reads a column once per engine (`refresh()` re-samples); spellings that appear only after sampling are not in the pushed-down IN list. One metric per question.

License: AGPL-3.0-only OR a Spitfire commercial licence (see LICENSE, LICENSE-COMMERCIAL.md) — the same terms as `@nexus-cortex/browser`, `@nexus-cortex/desktop` and `@nexus-cortex/librarian`.
