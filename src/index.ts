// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Spitfire-Commercial
// Copyright (c) 2025-2026 Spitfire Products. See LICENSE and LICENSE-COMMERCIAL.md.
export type * from './types.js';
export { loadOntology, validateOntology, OntologyError, metricText } from './ontology.js';
export { MemorySource, GuardedSource } from './source.js';
export { SqliteSource, sqliteAvailable } from './sqlite.js';
export { StdbHttpSource, StdbError, readCliToken, decodeValue, decodeResult, assertSelectOnly } from './stdb.js';
export { MultiSource } from './multi.js';
export { Linker } from './linker.js';
export { parseTime } from './time.js';
export { resolve, checkRefusal, type Resolution } from './resolver.js';
export { RulePlanner, ModelPlanner, validateSemanticQuery, type Planner } from './planner.js';
export { compile, validatePlan, PlanRefusal } from './compiler.js';
export { execute } from './executor.js';
export { OntologyEngine, formatValue } from './engine.js';
export { runEval, checkCase, sourcesMatchGuard, loadGolden, formatReport, formatTable, type GoldenCase, type EvalReport } from './eval.js';
export { loadConfig, openEngine, openSource, pickSource, isNoDemo, configFiles, type OntologyConfig, type SourceEntry, type SourceSpec } from './config.js';
export * from './setup.js';
export { unreviewedWarning } from './util.js';
export { planSqliteOpen, readSqliteHeader, SQLITE_MAGIC } from './sqlite.js';
export { createOntologyMCP } from './mcp.js';
export { PLANT_ONTOLOGY, buildPlant, FIXTURE_NOW } from './fixture.js';
export { introspect, schemaFromSource, type SchemaInfo, type SchemaTable, type SchemaColumn, type IntrospectReport } from './introspect.js';
// 0.2.0: trust levels, lineage, proposals with human review, usage mining, replay
export { TRUSTS, isTrust, trustRank, defaultTrust, effectiveTrust, lowestTrust, trustOf, parseDefRef, type DefKind } from './trust.js';
export { canonicalJson, ontologyHash, ontologyRevision, resultHashOf, siblingPath, revisionsDir, readJsonl, appendJsonl, sourcesOfPlan, sourcesOfLog } from './lineage.js';
export { mutateOntology, resolveSource, defaultWho, type MutateResult, type SourceRef } from './mutate.js';
export { certify, uncertify, formatCertify, type CertifySummary } from './certify.js';
export { PROPOSAL_KINDS, propose, listProposals, readProposals, reviewProposal, acceptAll, applyChange, checkChange, proposalsFile, formatProposals, formatReview, type Proposal, type ProposalState, type ProposalInput, type ProposalKind, type ProposalStatus, type ProposeResult, type ReviewResult } from './proposals.js';
export { learn, formatLearn, editDistance, type LearnResult, type LearnOptions } from './learn.js';
export { replay, formatReplay, type ReplayResult } from './replay.js';
export { auditFileFor } from './config.js';
export type { AuditEntry } from './engine.js';
export { VERSION } from './version.js';
