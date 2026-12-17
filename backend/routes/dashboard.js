const express = require("express");
const { prisma } = require("../db/pool");
const { requireUser } = require("../middleware/requireUser");
const { requireWorkspace, requireModule } = require("../middleware/workspaceAccess");

const router = express.Router();
router.use(requireUser, requireWorkspace, requireModule("dashboard"));
router.get("/", async (request, response) => {
  const workspaceId = request.workspace.id;
  const [decisions, pendingApprovals, tasks, overdueTasks, overdueItems, riskDecisions, recentActivity] = await Promise.all([
    prisma.decision.count({ where: { workspaceId, status: { notIn: ["completed", "rejected"] } } }),
    prisma.decision.count({ where: { workspaceId, status: "under_review" } }),
    prisma.decisionTask.count({ where: { decision: { workspaceId }, status: { not: "completed" } } }),
    prisma.decisionTask.count({ where: { decision: { workspaceId }, status: { not: "completed" }, dueAt: { lt: new Date() } } }),
    prisma.decisionTask.findMany({ where: { decision: { workspaceId }, status: { not: "completed" }, dueAt: { lt: new Date() } }, include: { decision: { select: { title: true, createdById: true } } } }),
    prisma.decision.findMany({ where: { workspaceId, status: { not: "completed" } }, select: { risks: true } }),
    prisma.activityEvent.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 10, include: { actor: { select: { name: true } } } }),
  ]);
  for (const task of overdueItems) {
    const recipients = new Set([task.ownerId, task.decision.createdById].filter(Boolean));
    for (const userId of recipients) {
      const message = `${task.title} (task ${task.id}) is past its due date.`;
      const exists = await prisma.notification.findFirst({ where: { workspaceId, userId, title: "Execution task overdue", message } });
      if (!exists) await prisma.notification.create({ data: { workspaceId, userId, title: "Execution task overdue", message } });
    }
  }
  const unreadNotifications = await prisma.notification.count({ where: { workspaceId, userId: request.user.id, readAt: null } });
  const risks = riskDecisions.filter((decision) => Array.isArray(decision.risks) && decision.risks.length > 0).length;
  response.json({ workspace: { id: request.workspace.id, name: request.workspace.name }, metrics: { activeDecisions: decisions, pendingApprovals, openTasks: tasks, overdueTasks, decisionsWithRisks: risks, unreadNotifications }, recentActivity });
});
module.exports = router;
