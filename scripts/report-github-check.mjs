#!/usr/bin/env node

import { pathToFileURL } from "node:url";

export function readOutcome(run, repository, workflowId, sha) {
  if (run.repository?.full_name?.toLowerCase() !== repository.toLowerCase()
      || String(run.workflow_id) !== workflowId || run.head_sha !== sha) {
    throw new Error("The workflow run does not match the configured repository, workflow, and commit.");
  }
  if (run.status !== "completed") throw new Error("The workflow run has not completed.");
  if (run.conclusion === "success") return "PASS";
  if (["failure", "timed_out", "startup_failure", "action_required", "cancelled", "stale"].includes(run.conclusion)) return "FAIL";
  throw new Error("The run conclusion does not demonstrate that the required checks ran.");
}

async function main() {
  const [repository, runId, roomId, taskId, attemptId, sha] = process.argv.slice(2);
  const workflowId = process.env.STUDIO_GITHUB_WORKFLOW_ID;
  const studioToken = process.env.STUDIO_CI_TOKEN;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || !/^\d+$/.test(runId ?? "")
      || !roomId || !taskId || !attemptId || !/^[a-f0-9]{40}$/.test(sha ?? "")
      || !/^\d+$/.test(workflowId ?? "") || !studioToken) {
    throw new Error("Usage: STUDIO_GITHUB_WORKFLOW_ID=<id> STUDIO_CI_TOKEN=<secret> node scripts/report-github-check.mjs OWNER/REPO RUN_ID ROOM_ID TASK_ID ATTEMPT_ID COMMIT_SHA");
  }

  const githubHeaders = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) githubHeaders.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const runResponse = await fetch(`https://api.github.com/repos/${repository}/actions/runs/${runId}`, {
    headers: githubHeaders,
    signal: AbortSignal.timeout(15000),
  });
  if (!runResponse.ok) throw new Error(`GitHub API responded ${runResponse.status}.`);
  const run = await runResponse.json();
  const outcome = readOutcome(run, repository, workflowId, sha);
  const studioUrl = new URL(process.env.STUDIO_URL ?? "http://127.0.0.1:3000");
  if (studioUrl.protocol !== "https:" && !(studioUrl.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(studioUrl.hostname))) {
    throw new Error("Use HTTPS when sending a CI token to a remote Studio.");
  }
  const id = encodeURIComponent;
  const response = await fetch(new URL(`/api/rooms/${id(roomId)}/tasks/${id(taskId)}/ci`, studioUrl), {
    method: "POST",
    headers: { authorization: `Bearer ${studioToken}`, "content-type": "application/json" },
    body: JSON.stringify({
      attemptId,
      commitSha: sha,
      outcome,
      evidence: `GitHub Actions workflow ${workflowId}, run ${runId}: ${run.conclusion}`,
      ciUrl: `https://github.com/${repository}/actions/runs/${runId}`,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Studio rejected CI evidence with HTTP ${response.status}.`);
  console.log(`Recorded ${outcome} for ${sha} (workflow run ${runId}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
