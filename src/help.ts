// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
import { VERSION } from './version.js';

/** `nexus-ontology --help`: every verb with one example. stdout + exit 0 for --help / -h / no arguments; stderr + exit 2 for an unknown verb. */
export const HELP = `nexus-ontology ${VERSION} — plain-language questions over your databases, answered through reviewed definitions. Access is READ-ONLY; no password or connection string is ever accepted or stored.

Connect a database (the first time):
  detect [dir]                  nexus-ontology detect ~/projects/shop        look for SQLite files, SpacetimeDB modules and the NAMES of connection variables (it only looks)
  connect --sqlite <file> | --stdb <database> [--host url] [--tables a,b] [--name x] [--project] [--dry-run]
      nexus-ontology connect --sqlite ~/projects/shop/shop.db --dry-run     preview: tables, drafted definitions, excluded secret-looking columns
      nexus-ontology connect --sqlite ~/projects/shop/shop.db               connect read-only; writes a DRAFT ontology (answers say UNREVIEWED until you approve)
  approve <name>                nexus-ontology approve shop                  after you looked at the draft (edit the file first if you like)
  sources                       nexus-ontology sources                       each source: default, reviewed or UNREVIEWED, read-only, in scope here
  remove <name> [--delete-draft]  nexus-ontology remove shop                disconnect; the database is never touched

Trust, proposals and lineage (0.2.0; a person's acts, none of them is an agent tool):
  certify <source> <kind>.<id> [--by name]   nexus-ontology certify shop metric.order_count   mark one definition certified (kinds: metric, dimension, join, entity); uncertify <source> <kind>.<id> removes it
  proposals <source> [--status pending|accepted|rejected|all]   nexus-ontology proposals shop        changes the agent or usage proposed, waiting for review
  review <source> <id> --accept | --reject [--note text] [--by name]   nexus-ontology review shop p-1a2b3c4d --accept     apply (or refuse) one proposal; --accept-all --kind add_synonym for scripts
  learn <source> [--min-count 2] [--dry-run]   nexus-ontology learn shop                          turn the questions that went wrong into proposals (never edits the ontology)
  replay <source> <line|id|last> [--logged]    nexus-ontology replay shop last                     run a logged question again: did the definitions or the result change?

Ask:
  ask <question>                nexus-ontology ask "total amount by region last month"
      options: --source <name>, --choose <mention>=<id> (answer an "ambiguous" result: it prints
               the whole command per reading; split at the first "=", the id may hold "=" itself), --json,
               --allow-partial (answer even though words of the question were not used; off by default: such a question is unanswerable)
               --timezone <zone> (IANA, e.g. Europe/Paris: the zone "today", "this week" and "last month" are read in; default:
               "timezone" in the config, else the TZ variable, else the system zone)
  describe                      nexus-ontology describe                      the entities, dimensions and metrics you can ask about
  query <semantic.json>         nexus-ontology query q.json                  run a structured semantic query (JSON, not SQL)
  eval <golden.json>            nexus-ontology eval shop.golden.json         check answers against expected results
  introspect [--out draft.json] nexus-ontology introspect --out draft.json   draft an ontology for the default source

Other: --version (-v), --help (-h). The agent server is nexus-ontology-mcp. From the nexus-cortex harness the same commands are: cortex ontology detect, cortex ontology connect --sqlite <file>, cortex ontology approve <name>, cortex ontology sources, cortex ontology remove <name>, and cortex data "<question>".
Environment: ONTOLOGY_CONFIG (use this file and no other; it must exist), ONTOLOGY_READONLY=1 (refuse connect / approve / remove), ONTOLOGY_NO_DEMO=1 (never use the built-in synthetic demo). With no config the demo is used so you can try it.
First time: nexus-ontology connect --sqlite <file>   (or --stdb <database>)
Exit codes: 0 ok · 1 error or the question was not answered · 2 usage.`;
