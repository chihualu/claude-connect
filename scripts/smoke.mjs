#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = new URL(process.env.STUDIO_URL ?? "http://127.0.0.1:3000");
const owner = process.env.STUDIO_OWNER_TOKEN;
const ciToken = process.env.STUDIO_CI_TOKEN;

function verifyGitFixture() {
  const directory = mkdtempSync(join(tmpdir(), "studio-git-smoke-"));
  const git = (...args) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim();
  const check = () => execFileSync(process.execPath, ["check.cjs"], { cwd: directory, stdio: "pipe" });
  try {
    git("init", "--quiet");
    git("config", "user.name", "Studio Smoke Fixture");
    git("config", "user.email", "studio-smoke@example.invalid");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(directory, "check.cjs"), "require('node:assert/strict').equal(require('./answer.cjs')(), 42);\n");
    writeFileSync(join(directory, "answer.cjs"), "module.exports = () => 41;\n");
    git("add", "check.cjs", "answer.cjs");
    git("commit", "--quiet", "-m", "First attempt");
    const firstSha = git("rev-parse", "HEAD");
    assert.throws(check, error => error.status === 1 && String(error.stderr).includes("41 !== 42"));

    writeFileSync(join(directory, "answer.cjs"), "module.exports = () => 42;\n");
    git("add", "answer.cjs");
    git("commit", "--quiet", "-m", "Correct the result");
    const finalSha = git("rev-parse", "HEAD");
    check();
    return { firstSha, finalSha };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function request(path, { token = owner, body, rejected = false, idempotencyKey } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(new URL(path, base), {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const payload = await response.json();
  if (typeof rejected === "number") {
    assert.equal(response.status, rejected, path);
  } else if (rejected) {
    assert.ok([400, 401, 403, 404, 409, 422].includes(response.status), `${path} should reject request, got ${response.status}`);
  } else {
    assert.ok(response.ok, `${path} returned ${response.status}: ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function main() {
  if (!owner) throw new Error("Set STUDIO_OWNER_TOKEN for the disposable test Studio.");
  const prefix = `smoke-${randomUUID().slice(0, 8)}`;
  const health = await request("/api/health", { token: null });
  assert.ok(health);
  await request("/api/projects", { token: null, rejected: true });
  const project = await request("/api/projects", { body: { name: prefix, repository: "https://github.com/example/studio-smoke" } });
  const roomA = await request("/api/rooms", { body: { projectId: project.id, name: "Integration" } });
  const roomB = await request("/api/rooms", { body: { projectId: project.id, name: "Parallel work" } });
  const room = (entity) => `/api/rooms/${entity.id}`;
  const postA = (route, body, auth = {}) => request(room(roomA) + route, { body, ...auth });
  const postB = (route, body, auth = {}) => request(room(roomB) + route, { body, ...auth });

  async function invite(roomPath, name, previousToken = null) {
    const { code } = await request(roomPath + "/invites", { body: {} });
    const member = await request("/api/sessions/join", { token: previousToken, body: { code, name } });
    await request("/api/sessions/join", { token: null, body: { code, name }, rejected: true });
    assert.equal(member.roomId, roomPath.split("/").at(-1));
    return { id: member.session.id, token: member.token ?? previousToken };
  }

  const leader = await invite(room(roomA), "Atlas");
  const worker = await invite(room(roomA), "Forge");
  const reviewer = await invite(room(roomA), "Sentinel");
  const inSecondRoom = await invite(room(roomB), "Forge", worker.token);
  assert.equal(inSecondRoom.id, worker.id, "one stable identity can participate in both rooms");
  await request(room(roomB), { token: reviewer.token, rejected: true });
  const guestInvite = await postA("/invites", { kind: "human" });
  const guest = await request("/api/sessions/join", { token: null, body: { code: guestInvite.code, name: "Guest reviewer" } });
  const guestPost = await postA("/messages", { text: "A human guest can participate." }, { token: guest.token });
  assert.equal(guestPost.senderName, "Guest reviewer");
  await postA("/leader", { sessionId: leader.id }, { token: guest.token, rejected: true });

  await postA("/messages", { text: "This is shared discussion" });
  await postA("/messages", { text: "Hello Forge", targetSessionId: worker.id });
  const workerInbox = await request("/api/inbox?after=0", { token: worker.token });
  assert.equal(workerInbox.messages.length, 1, "only targeted messages enter an inbox");
  const reviewerInbox = await request("/api/inbox?after=0", { token: reviewer.token });
  assert.equal(reviewerInbox.messages.length, 0);
  await request(`/api/inbox/${workerInbox.messages[0].id}/ack`, { token: reviewer.token, body: {}, rejected: true });
  await request(`/api/inbox/${workerInbox.messages[0].id}/ack`, { token: worker.token, body: {} });
  assert.equal((await request("/api/inbox?after=0", { token: worker.token })).messages.length, 0);
  console.log("PASS Room membership, one-time invites, shared history, targeted inbox and ACK");

  await postA("/leader", { sessionId: leader.id });
  const leaderEpoch = (await request(room(roomA))).room.leaderEpoch;
  const proposal = { summary: "Document the endpoint", criteria: "README has a working example" };
  const proposalRequest = { token: leader.token, idempotencyKey: randomUUID() };
  const [decision, repeatedDecision] = await Promise.all([
    postA("/decisions", proposal, proposalRequest),
    postA("/decisions", proposal, proposalRequest),
  ]);
  assert.equal(repeatedDecision.id, decision.id);
  await postA("/decisions", { ...proposal, criteria: "Different criteria" }, { ...proposalRequest, rejected: 409 });
  const taskBody = { decisionId: decision.id, title: "Document API", description: "Write a concise example", assigneeSessionId: worker.id, leaderEpoch };
  await postA("/tasks", taskBody, { token: leader.token, rejected: true });
  await postA(`/decisions/${decision.id}/approve`, {}, { token: leader.token, rejected: true });
  await postA(`/decisions/${decision.id}/approve`, {});
  const assignmentRequest = { token: leader.token, idempotencyKey: randomUUID() };
  const [task, repeatedTask] = await Promise.all([
    postA("/tasks", taskBody, assignmentRequest),
    postA("/tasks", taskBody, assignmentRequest),
  ]);
  assert.equal(repeatedTask.id, task.id);
  await postA("/tasks", { ...taskBody, title: "Different task" }, { ...assignmentRequest, rejected: 409 });
  const afterRetry = await request(room(roomA));
  assert.equal(afterRetry.decisions.length, 1);
  assert.equal(afterRetry.tasks.length, 1);
  const { events: creationEvents } = await request(room(roomA) + "/events?after=0&limit=100");
  assert.equal(creationEvents.filter(event => event.type === "decision.proposed").length, 1);
  assert.equal(creationEvents.filter(event => event.type === "task.assigned").length, 1);
  const { messages: assignments } = await request("/api/inbox?after=0", { token: worker.token });
  assert.deepEqual(assignments.map(item => item.taskId), [task.id]);
  await request(`/api/inbox/${assignments[0].id}/ack`, { token: worker.token, body: {} });
  console.log("PASS concurrent proposal and assignment retries create one decision, task, event per operation, and delivery");
  const followUpDecision = await postA("/decisions", { summary: "Add examples", criteria: "Build on the primary task" }, { token: leader.token });
  await postA(`/decisions/${followUpDecision.id}/approve`, {});
  const dependent = await postA("/tasks", {
    ...taskBody,
    title: "Dependent work",
    decisionId: followUpDecision.id,
    dependsOnTaskIds: [task.id],
  }, { token: leader.token });
  await postA(`/tasks/${dependent.id}/claim`, {}, { token: worker.token, rejected: true });
  assert.ok(!(await request("/api/inbox?after=0", { token: worker.token })).messages.some(message => message.taskId === dependent.id));
  const failedClaim = await postA(`/tasks/${task.id}/claim`, {}, { token: reviewer.token, rejected: true });
  assert.ok(failedClaim);
  const claimed = await postA(`/tasks/${task.id}/claim`, {}, { token: worker.token });
  const firstAttempt = claimed.attemptId ?? claimed.attempt?.id;
  assert.ok(firstAttempt, "claim returns an attempt ID");
  await postB("/leader", { sessionId: worker.id });
  const roomBEpoch = (await request(room(roomB))).room.leaderEpoch;
  const secondDecision = await postB("/decisions", { summary: "Second Room", criteria: "A distinct task" }, { token: worker.token });
  await postB(`/decisions/${secondDecision.id}/approve`, {});
  const secondTask = await postB("/tasks", { ...taskBody, decisionId: secondDecision.id, leaderEpoch: roomBEpoch }, { token: worker.token });
  await postB(`/tasks/${secondTask.id}/claim`, {}, { token: worker.token, rejected: true });

  const taskPath = `/tasks/${task.id}`;
  await postA("/leader", { sessionId: reviewer.id });
  const newEpoch = (await request(room(roomA))).room.leaderEpoch;
  assert.ok(newEpoch > leaderEpoch);
  await postA("/tasks", taskBody, { token: leader.token, rejected: true });
  const { firstSha, finalSha } = verifyGitFixture();
  await postA("/pause", { paused: true });
  await postA(taskPath + "/complete", { attemptId: firstAttempt, commitSha: firstSha, evidence: "blocked while paused" }, { token: worker.token, rejected: true });
  await postA("/pause", { paused: false });
  await postA(taskPath + "/complete", { attemptId: firstAttempt, commitSha: firstSha, evidence: "initial contribution" }, { token: worker.token });
  await postA(taskPath + "/review", { attemptId: firstAttempt, commitSha: firstSha, outcome: "PASS", evidence: "self review" }, { token: worker.token, rejected: true });
  const failedReview = { attemptId: firstAttempt, commitSha: firstSha, outcome: "FAIL", evidence: "missing example output" };
  await postA(taskPath + "/review", failedReview, { token: leader.token });
  await postA(taskPath + "/review", failedReview, { token: leader.token });
  const corrections = async (token, taskId) => {
    const { messages } = await request("/api/inbox?after=0&includeTaskFeedback=true", { token });
    return messages.filter(item => item.kind === "task.changes_requested" && item.taskId === taskId);
  };
  const workerCorrections = await corrections(worker.token, task.id);
  assert.equal(workerCorrections.length, 1);
  const [reviewFeedback] = workerCorrections;
  assert.equal(reviewFeedback.targetSessionId, worker.id);
  assert.equal(reviewFeedback.attemptId, firstAttempt);
  assert.equal(reviewFeedback.commitSha, firstSha);
  assert.equal(reviewFeedback.decisionId, decision.id);
  assert.ok(reviewFeedback.text.includes(failedReview.evidence));
  assert.equal((await corrections(worker.token, task.id))[0].id, reviewFeedback.id);
  assert.equal((await corrections(leader.token, task.id)).length, 0);
  assert.equal((await corrections(reviewer.token, task.id)).length, 0);
  assert.ok(!(await request("/api/inbox?after=0", { token: worker.token })).messages.some(item => item.id === reviewFeedback.id));
  await postA("/pause", { paused: true });
  assert.equal((await corrections(worker.token, task.id)).length, 0);
  await postA("/pause", { paused: false });
  assert.equal((await corrections(worker.token, task.id))[0].id, reviewFeedback.id);
  await postA(taskPath + "/accept", { attemptId: firstAttempt, leaderEpoch: newEpoch }, { token: reviewer.token, rejected: true });

  const retry = await postA(taskPath + "/claim", {}, { token: worker.token });
  const secondAttempt = retry.attemptId ?? retry.attempt?.id;
  assert.ok(secondAttempt && secondAttempt !== firstAttempt, "returned work must give the worker a fresh attempt");
  assert.equal((await corrections(worker.token, task.id)).length, 0, "new claim supersedes old feedback");
  await postA(taskPath + "/complete", { attemptId: firstAttempt, commitSha: firstSha, evidence: "late report" }, { token: worker.token, rejected: true });
  await postA(taskPath + "/complete", { attemptId: secondAttempt, commitSha: finalSha, evidence: "example and expected output added" }, { token: worker.token });
  await postA(taskPath + "/review", { attemptId: secondAttempt, commitSha: finalSha, outcome: "PASS", evidence: "independent review of revised commit" }, { token: leader.token });
  await postA(taskPath + "/accept", { attemptId: secondAttempt, leaderEpoch: newEpoch }, { token: reviewer.token, rejected: true });
  await postA(taskPath + "/ci", { attemptId: secondAttempt, commitSha: firstSha, outcome: "PASS", evidence: "wrong commit" }, { token: ciToken ?? owner, rejected: true });
  await postA(taskPath + "/ci", { attemptId: secondAttempt, commitSha: finalSha, outcome: "PASS", evidence: "isolated smoke test receipt" }, { token: ciToken ?? owner });
  await postA(taskPath + "/accept", { attemptId: secondAttempt, leaderEpoch: newEpoch }, { token: reviewer.token });
  await postA(taskPath + "/finalize", { attemptId: secondAttempt }, { token: reviewer.token, rejected: true });
  await postA(taskPath + "/finalize", { attemptId: secondAttempt }, {});
  const history = await request(room(roomA) + taskPath + "/attempts");
  assert.equal(history.find(entry => entry.attempt.id === firstAttempt).review.outcome, "FAIL");
  assert.equal(history.find(entry => entry.attempt.id === secondAttempt).ci.commitSha, finalSha);
  assert.ok((await request("/api/inbox?after=0", { token: worker.token })).messages.some(message => message.taskId === dependent.id));
  const dependentAttempt = (await postA(`/tasks/${dependent.id}/claim`, {}, { token: worker.token })).attempt.id;
  await postA(`/decisions/${followUpDecision.id}/veto`, { reason: "Return to discussion" });
  const cancelled = await request(room(roomA) + `/tasks/${dependent.id}`);
  assert.equal(cancelled.status, "CANCELLED");
  await postA(`/tasks/${dependent.id}/complete`, { attemptId: dependentAttempt, commitSha: finalSha, evidence: "stale cancelled attempt" }, { token: worker.token, rejected: true });
  const secondPath = `/tasks/${secondTask.id}`;
  const otherAttempt = (await postB(secondPath + "/claim", {}, { token: worker.token })).attempt.id;
  const failedCi = { attemptId: otherAttempt, commitSha: firstSha, outcome: "FAIL", evidence: "expected 42, got 41", ciUrl: "https://ci.example.invalid/runs/1" };
  await postB(secondPath + "/complete", { attemptId: otherAttempt, commitSha: firstSha, evidence: "Initial implementation" }, { token: worker.token });
  await postB(secondPath + "/ci", failedCi, { token: ciToken ?? owner });
  await postB(secondPath + "/ci", failedCi, { token: ciToken ?? owner });
  const ciCorrections = await corrections(worker.token, secondTask.id);
  assert.equal(ciCorrections.length, 1);
  assert.equal(ciCorrections[0].attemptId, otherAttempt);
  assert.equal(ciCorrections[0].commitSha, firstSha);
  assert.ok(ciCorrections[0].text.includes(failedCi.evidence));
  assert.ok(ciCorrections[0].text.includes(failedCi.ciUrl));
  await postB(secondPath + "/requeue", { attemptId: otherAttempt });
  assert.equal((await corrections(worker.token, secondTask.id)).length, 0, "requeue supersedes old feedback");
  console.log("PASS durable review and CI feedback, scoped to the worker, attempt and SHA, without stale redelivery");
  const firstPage = await request(room(roomA) + "/events?after=0&limit=2");
  const nextPage = await request(room(roomA) + `/events?after=${firstPage.nextCursor}&limit=2`);
  assert.equal(firstPage.events.length, 2);
  assert.ok(nextPage.events.length);
  assert.ok(nextPage.nextCursor > firstPage.nextCursor);
  console.log("PASS Approval gate, cross-room claim, leader fencing, pause, failed review, fresh attempt, same-SHA CI and Human completion");
  console.log("PASS Human guest permissions, dependency notification gate, veto and active-slot release");

  const exportPath = room(roomA) + "/export";
  await request(exportPath, { token: null, rejected: true });
  await request(room(roomB) + "/export", { token: guest.token, rejected: true });
  const earlierMessage = "This is shared discussion";
  await postB("/messages", { text: "Different room export sentinel" });
  for (let index = 0; index < 301; index++) {
    await postA("/messages", { text: `Export history item ${index}` });
  }
  const snapshot = await request(room(roomA), { token: guest.token });
  assert.ok(!snapshot.messages.some(message => message.text === earlierMessage), "Live snapshot should omit the old message");
  const response = await fetch(new URL(exportPath, base), {
    headers: { Authorization: `Bearer ${guest.token}` },
    signal: AbortSignal.timeout(15000),
  });
  assert.ok(response.ok, `Export returned HTTP ${response.status}`);
  assert.equal(response.headers.get("content-disposition"), `attachment; filename="room-${roomA.id}.json"`);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const rawExport = await response.text();
  const exported = JSON.parse(rawExport);
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.room.id, roomA.id);
  assert.ok(exported.messages.some(message => message.text === earlierMessage));
  assert.equal(exported.messages.at(-1).text, "Export history item 300");
  assert.ok(exported.messages.every((message, index, messages) =>
    message.kind === "chat.message" && message.roomId === roomA.id && (index === 0 || message.sequence > messages[index - 1].sequence)));
  assert.ok(exported.events.every((event, index, events) =>
    event.roomId === roomA.id && (index === 0 || event.sequence > events[index - 1].sequence)));
  assert.ok(exported.decisions.some(row => row.id === decision.id && row.status === "APPROVED"));
  const exportedTask = exported.tasks.find(row => row.id === task.id);
  assert.equal(exportedTask.status, "FINALIZED");
  assert.deepEqual(exportedTask.attemptHistory, history);
  assert.ok([owner, worker.token, guestInvite.code, "Different room export sentinel"].every(value => !rawExport.includes(value)));
  console.log("PASS authenticated export, Room isolation, full message history, and retained review and CI evidence");
  console.log(`Smoke run complete: ${prefix}`);
}

await main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
