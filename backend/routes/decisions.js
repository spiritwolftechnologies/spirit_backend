const express = require("express");
const { prisma } = require("../db/pool");
const { requireUser } = require("../middleware/requireUser");
const { requireWorkspace, requireModule } = require("../middleware/workspaceAccess");
const { AppError } = require("../utils/appError");
const { createPdf } = require("../utils/pdf");

const router = express.Router();
const STAGES = ["Signal Detection", "Context Intelligence", "Multi-Scenario Evaluation", "Decision Validation", "Decision & Execution", "Outcome Intelligence"];
const STATUSES = ["draft", "under_review", "approved", "rejected", "executing", "completed"];
router.use(requireUser, requireWorkspace, requireModule("decisions"));

async function decisionFor(request) {
  const decision = await prisma.decision.findFirst({ where: { id: request.params.id, workspaceId: request.workspace.id }, include: { trail: { orderBy: { createdAt: "asc" } }, tasks: { orderBy: { createdAt: "desc" } }, evidence: { orderBy: { createdAt: "desc" } } } });
  if (!decision) throw new AppError(404, "Decision not found in this workspace.");
  return decision;
}
async function addTrail(tx, decisionId, stage, status, summary, actorId, evidence = []) {
  return tx.decisionTrailEntry.create({ data: { decisionId, stage, status, summary, actorId, evidence } });
}
async function logActivity(workspaceId, actorId, action, entityType, entityId, metadata = {}) {
  await prisma.activityEvent.create({ data: { workspaceId, actorId, action, entityType, entityId, metadata } });
}

router.get("/", async (request, response) => {
  const status = request.query.status;
  if (status && !STATUSES.includes(status)) throw new AppError(400, `status must be one of: ${STATUSES.join(", ")}.`);
  const query = typeof request.query.q === "string" ? request.query.q.trim() : "";
  const decisions = await prisma.decision.findMany({ where: { workspaceId: request.workspace.id, ...(status ? { status } : {}), ...(query ? { OR: [{ title: { contains: query, mode: "insensitive" } }, { problem: { contains: query, mode: "insensitive" } }] } : {}) }, orderBy: { updatedAt: "desc" }, include: { trail: { orderBy: { createdAt: "asc" } }, tasks: true, evidence: true } });
  response.json({ decisions, stages: STAGES });
});
router.post("/", async (request, response) => {
  const { title, problem, context = "", alternatives = [], recommendation = "", assumptions = [], risks = [], expectedOutcome, dueAt } = request.body || {};
  if (typeof title !== "string" || !title.trim() || title.trim().length > 500) throw new AppError(400, "title is required and must be 500 characters or fewer.");
  if (typeof problem !== "string" || !problem.trim()) throw new AppError(400, "problem is required.");
  for (const [key, value] of [["alternatives", alternatives], ["assumptions", assumptions], ["risks", risks]]) if (!Array.isArray(value)) throw new AppError(400, `${key} must be an array.`);
  const decision = await prisma.$transaction(async (tx) => {
    const created = await tx.decision.create({ data: { workspaceId: request.workspace.id, createdById: request.user.id, title: title.trim(), problem: problem.trim(), context, alternatives, recommendation, assumptions, risks, expectedOutcome, dueAt: dueAt ? new Date(dueAt) : null } });
    await addTrail(tx, created.id, 1, "draft", "Signal detected and decision record created.", request.user.id);
    return created;
  });
  await logActivity(request.workspace.id, request.user.id, "decision.created", "decision", decision.id);
  response.status(201).json({ decision, stages: STAGES });
});
router.get("/:id", async (request, response) => response.json({ decision: await decisionFor(request), stages: STAGES }));
router.patch("/:id", async (request, response) => {
  const current = await decisionFor(request);
  if (["approved", "rejected", "completed"].includes(current.status)) throw new AppError(409, "This decision is finalized and cannot be edited.");
  const allowed = ["title", "problem", "context", "alternatives", "recommendation", "assumptions", "risks", "expectedOutcome", "actualOutcome", "dueAt"];
  const data = Object.fromEntries(Object.entries(request.body || {}).filter(([key]) => allowed.includes(key)));
  if (!Object.keys(data).length) throw new AppError(400, "No editable decision fields were provided.");
  if (data.dueAt) data.dueAt = new Date(data.dueAt);
  const decision = await prisma.decision.update({ where: { id: current.id }, data });
  await logActivity(request.workspace.id, request.user.id, "decision.updated", "decision", decision.id);
  response.json({ decision });
});
router.post("/:id/stage", async (request, response) => {
  const current = await decisionFor(request);
  const nextStage = Number(request.body?.stage);
  const summary = typeof request.body?.summary === "string" ? request.body.summary.trim() : "";
  if (nextStage !== current.currentStage + 1 || nextStage > STAGES.length) throw new AppError(409, "Decision stages must be recorded in order, one stage at a time.");
  if (summary.length < 3) throw new AppError(400, "Add a short summary for this stage.");
  if (nextStage === 5 && current.status !== "approved") throw new AppError(409, "A decision must be approved before execution begins.");
  const decision = await prisma.$transaction(async (tx) => {
    const updated = await tx.decision.update({ where: { id: current.id }, data: {
      currentStage: nextStage,
      status: nextStage === 6 ? "completed" : nextStage === 5 ? "executing" : current.status,
      ...(nextStage === 6 ? { actualOutcome: request.body?.outcome || { summary } } : {}),
    } });
    await addTrail(tx, current.id, nextStage, updated.status, summary, request.user.id, request.body?.evidence || []);
    return updated;
  });
  await logActivity(request.workspace.id, request.user.id, "decision.stage_recorded", "decision", decision.id, { stage: nextStage, stageName: STAGES[nextStage - 1] });
  response.json({ decision, stageName: STAGES[nextStage - 1] });
});
router.post("/:id/submit", async (request, response) => {
  const current = await decisionFor(request);
  if (!["draft", "rejected"].includes(current.status)) throw new AppError(409, "Only draft or rejected decisions can be submitted for review.");
  if (current.currentStage !== 4) throw new AppError(409, "Complete stages 1–4 and decision validation before submitting for approval.");
  const updated = await prisma.$transaction(async (tx) => {
    const item = await tx.decision.update({ where: { id: current.id }, data: { status: "under_review" } });
    await addTrail(tx, current.id, current.currentStage, "under_review", "Submitted for human review.", request.user.id);
    const admins = await tx.workspaceMember.findMany({ where: { workspaceId: request.workspace.id, role: { name: "admin" }, userId: { not: request.user.id } }, select: { userId: true } });
    if (admins.length) await tx.notification.createMany({ data: admins.map(({ userId }) => ({ workspaceId: request.workspace.id, userId, title: "Decision awaiting review", message: current.title })) });
    return item;
  });
  await logActivity(request.workspace.id, request.user.id, "decision.submitted", "decision", current.id);
  response.json({ decision: updated });
});
router.post("/:id/approval", requireModule("approvals"), async (request, response) => {
  const current = await decisionFor(request);
  if (current.status !== "under_review") throw new AppError(409, "Only decisions under review can be approved or rejected.");
  const action = request.body?.action;
  if (!["approved", "rejected"].includes(action)) throw new AppError(400, "action must be approved or rejected.");
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "";
  const updated = await prisma.$transaction(async (tx) => {
    const item = await tx.decision.update({ where: { id: current.id }, data: { status: action, approver: request.user.id, currentStage: 4 } });
    await addTrail(tx, current.id, 4, action, note || `Decision ${action} by authorized reviewer.`, request.user.id);
    await tx.notification.create({ data: { workspaceId: request.workspace.id, userId: current.createdById, title: `Decision ${action}`, message: `${current.title}${note ? `: ${note}` : ""}` } });
    return item;
  });
  await logActivity(request.workspace.id, request.user.id, `decision.${action}`, "decision", current.id);
  response.json({ decision: updated });
});

router.post("/:id/tasks", requireModule("execution"), async (request, response) => {
  const current = await decisionFor(request);
  const { title, description = "", ownerId = null, dueAt = null } = request.body || {};
  if (typeof title !== "string" || !title.trim()) throw new AppError(400, "Task title is required.");
  if (ownerId) {
    const membership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: request.workspace.id, userId: ownerId } } });
    if (!membership) throw new AppError(400, "Task owner must be a member of this workspace.");
  }
  const task = await prisma.decisionTask.create({ data: { decisionId: current.id, title: title.trim(), description, ownerId, dueAt: dueAt ? new Date(dueAt) : null } });
  if (ownerId) await prisma.notification.create({ data: { workspaceId: request.workspace.id, userId: ownerId, title: "Decision task assigned", message: task.title } });
  await logActivity(request.workspace.id, request.user.id, "task.created", "task", task.id, { decisionId: current.id });
  response.status(201).json({ task });
});
router.post("/:id/evidence", async (request, response) => {
  const current = await decisionFor(request);
  const { kind = "internal", title, url = null, excerpt = "", sourceDate = null } = request.body || {};
  if (!['internal', 'external', 'calculation', 'document'].includes(kind)) throw new AppError(400, "Invalid evidence kind.");
  if (typeof title !== "string" || !title.trim() || title.length > 300) throw new AppError(400, "Evidence title is required and limited to 300 characters.");
  if (url !== null && (typeof url !== "string" || !/^https?:\/\//i.test(url))) throw new AppError(400, "Evidence URL must be an HTTP or HTTPS link.");
  const evidence = await prisma.decisionEvidence.create({ data: { decisionId: current.id, kind, title: title.trim(), url, excerpt: String(excerpt).slice(0, 10000), sourceDate: sourceDate ? new Date(sourceDate) : null } });
  await logActivity(request.workspace.id, request.user.id, "decision.evidence_added", "decision", current.id, { evidenceId: evidence.id, kind });
  response.status(201).json({ evidence });
});
router.patch("/:id/tasks/:taskId", requireModule("execution"), async (request, response) => {
  const current = await decisionFor(request);
  const task = await prisma.decisionTask.findFirst({ where: { id: request.params.taskId, decisionId: current.id } });
  if (!task) throw new AppError(404, "Task not found.");
  const data = {};
  if (request.body?.status !== undefined) {
    if (!["todo", "in_progress", "blocked", "completed"].includes(request.body.status)) throw new AppError(400, "Invalid task status.");
    data.status = request.body.status;
    data.completedAt = data.status === "completed" ? new Date() : null;
  }
  if (request.body?.title !== undefined) data.title = request.body.title;
  if (request.body?.dueAt !== undefined) data.dueAt = request.body.dueAt ? new Date(request.body.dueAt) : null;
  const updated = await prisma.decisionTask.update({ where: { id: task.id }, data });
  if (updated.status === "completed") await prisma.notification.create({ data: { workspaceId: request.workspace.id, userId: current.createdById, title: "Decision task completed", message: updated.title } });
  await logActivity(request.workspace.id, request.user.id, "task.updated", "task", task.id, { status: updated.status });
  response.json({ task: updated });
});

router.get("/:id/export", requireModule("reports"), async (request, response) => {
  const decision = await decisionFor(request);
  const format = request.query.format || "json";
  if (format === "json") return response.json({ decision });
  if (format === "pdf") {
    const lines = [
      `Problem: ${decision.problem}`,
      `Status: ${decision.status}`,
      `Current stage: ${decision.currentStage}`,
      `Context: ${decision.context}`,
      `Recommendation: ${decision.recommendation}`,
      `Alternatives: ${JSON.stringify(decision.alternatives)}`,
      `Assumptions: ${JSON.stringify(decision.assumptions)}`,
      `Risks: ${JSON.stringify(decision.risks)}`,
      "Decision history:",
      ...decision.trail.map((entry) => `${entry.createdAt.toISOString()} | Stage ${entry.stage} | ${entry.status}: ${entry.summary}`),
      "Tasks:",
      ...decision.tasks.map((task) => `${task.status} | ${task.title}${task.dueAt ? ` | Due ${task.dueAt.toISOString()}` : ""}`),
      "Evidence:",
      ...decision.evidence.map((item) => `${item.kind} | ${item.title}${item.url ? ` | ${item.url}` : ""} | ${item.excerpt}`),
    ];
    const pdf = createPdf(lines, `Decision: ${decision.title}`);
    return response.type("application/pdf")
      .set("Content-Disposition", `attachment; filename=\"decision-${decision.id}.pdf\"`)
      .send(pdf);
  }
  if (format === "csv") {
    const fields = ["id", "title", "problem", "context", "recommendation", "status", "currentStage", "createdAt", "updatedAt"];
    const quote = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const csv = [fields.join(","), fields.map((field) => quote(decision[field])).join(",")].join("\r\n");
    response.type("text/csv").set("Content-Disposition", `attachment; filename="decision-${decision.id}.csv"`).send(csv);
    return;
  }
  throw new AppError(400, "format must be json, csv, or pdf.");
});

module.exports = router;
