/**
 * @file packages/wiki/src/services/compile-jobs/messages.ts
 * @description The one sentence a host without compile-job tracking answers with.
 *
 * Both the HTTP compile-job routes (`packages/api/src/host/compile-jobs/api-compile-jobs.ts`,
 * which re-exports this constant) and the wiki MCP `compile_job_create` tool answer the
 * unwired `jobs_unavailable` refusal with this exact text. Keeping a single declaration in
 * the wiki-owned compile-job service module stops the two surfaces from drifting while
 * letting the wiki package name the sentence without importing the host package.
 */
export const COMPILE_JOBS_UNAVAILABLE_MESSAGE = "this host does not track compile jobs";
