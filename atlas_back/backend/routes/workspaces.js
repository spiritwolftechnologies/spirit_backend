const express = require("express");
const { prisma } = require("../db/pool");
const { requireUser } = require("../middleware/requireUser");
const { requireWorkspace, requireWorkspaceAdmin, requireModule } = require("../middleware/workspaceAccess");
const { AppError } = require("../utils/appError");

const router = express.Router();
router.use(requireUser);
const modules = ["dashboard", "business-profile", "knowledge-base", "analysis", "decisions", "approvals", "execution", "reports", "members", "roles", "audit"];
const defaultRoles = [
  ["admin", modules], ["manager", modules.filter((item) => item !== "roles")],
  ["employee", ["dashboard", "business-profile", "knowledge-base", "analysis", "decisions", "execution"]],
  ["intern", ["dashboard", "knowledge-base", "analysis"]],
];

function cleanName(value, label = "Name") {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 120) throw new AppError(400, `${label} must be 1–120 characters.`);
  return value.trim();
}
function validateModules(value) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || (item !== "*" && !modules.includes(item)))) {
    throw new AppError(400, `modules must be a list of: ${modules.join(", ")}, or *.`);
  }
  return [...new Set(value)];
}
async function logEvent(workspaceId, actorId, action, entityType, entityId, metadata = {}) {
  await prisma.activityEvent.create({ data: { workspaceId, actorId, action, entityType, entityId, metadata } });
}

router.get("/", async (request, response) => {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId: request.user.id, workspace: { status: { not: "deleted" } } },
    include: { workspace: { select: { id: true, name: true, ownerId: true, status: true, createdAt: true, updatedAt: true } }, role: true }, orderBy: { createdAt: "asc" },
  });
  response.json({ workspaces: memberships.map(({ workspace, role }) => ({ ...workspace, role: role.name, modules: Array.isArray(role.permissions?.modules) ? role.permissions.modules : [] })) });
});

router.post("/", async (request, response) => {
  const name = cleanName(request.body?.name, "Workspace name");
  const workspace = await prisma.$transaction(async (tx) => {
    const created = await tx.workspace.create({ data: { name, ownerId: request.user.id } });
    const roles = await Promise.all(defaultRoles.map(([roleName, permissions]) => tx.workspaceRole.create({
      data: { workspaceId: created.id, name: roleName, system: true, permissions: { modules: permissions } },
    })));
    const admin = roles.find((role) => role.name === "admin");
    await tx.workspaceMember.create({ data: { workspaceId: created.id, userId: request.user.id, roleId: admin.id } });
    return created;
  });
  await logEvent(workspace.id, request.user.id, "workspace.created", "workspace", workspace.id);
  response.status(201).json({ workspace: { ...workspace, role: "admin" } });
});

router.post("/:workspaceId/restore", async (request, response) => {
  const membership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: request.params.workspaceId, userId: request.user.id } }, include: { role: true } });
  if (!membership || membership.role.name !== "admin") throw new AppError(403, "Only a workspace admin can restore it.");
  const workspace = await prisma.workspace.update({ where: { id: request.params.workspaceId }, data: { status: "active" } });
  await logEvent(workspace.id, request.user.id, "workspace.restored", "workspace", workspace.id);
  response.json({ workspace });
});

router.use(requireWorkspace);
router.get("/current", async (request, response) => {
  const canReadProfile = request.workspacePermissions.includes("*") || request.workspacePermissions.includes("business-profile");
  const { profile, ...workspace } = request.workspace;
  response.json({ workspace: canReadProfile ? { ...workspace, profile } : workspace, role: request.workspaceMembership.role.name });
});
router.get("/current/dna", requireModule("business-profile"), async (request, response) => {
  const profile = request.workspace.profile || {};
  const requiredFields = ["businessName", "industry", "businessModel", "products", "stage", "targetCustomerProfile", "customerTypes", "geographicMarkets"];
  const missingFields = requiredFields.filter((field) => Array.isArray(profile[field]) ? profile[field].length === 0 : typeof profile[field] !== "string" || !profile[field].trim());
  const documents = await prisma.knowledgeDocument.findMany({ where: { workspaceId: request.workspace.id }, select: { id: true, fileName: true, extractedText: true } });
  const labels = { "business name": "businessName", industry: "industry", stage: "stage", "target customer profile": "targetCustomerProfile", "target market": "geographicMarkets" };
  const conflicts = [];
  for (const document of documents) {
    for (const [label, field] of Object.entries(labels)) {
      const match = document.extractedText.match(new RegExp(`^\\s*${label}\\s*[:=-]\\s*(.{2,120})$`, "im"));
      if (!match) continue;
      const sourceValue = match[1].trim();
      const profileValue = Array.isArray(profile[field]) ? profile[field].join(", ") : String(profile[field] || "");
      if (profileValue && sourceValue.toLocaleLowerCase() !== profileValue.toLocaleLowerCase()) conflicts.push({ field, profileValue, sourceValue, documentId: document.id, fileName: document.fileName, status: "needs_verification" });
    }
  }
  response.json({ businessDNA: { profile, missingFields, conflicts, documentCount: documents.length, updatedAt: request.workspace.updatedAt } });
});
router.get("/current/export", requireModule("reports"), async (request, response) => {
  const [onboarding, analyses, documents, decisions, activity] = await Promise.all([
    prisma.onboardingProfile.findUnique({ where: { workspaceId: request.workspace.id } }),
    prisma.analysis.findMany({ where: { workspaceId: request.workspace.id }, orderBy: { createdAt: "asc" } }),
    prisma.knowledgeDocument.findMany({ where: { workspaceId: request.workspace.id }, orderBy: { createdAt: "asc" } }),
    prisma.decision.findMany({ where: { workspaceId: request.workspace.id }, include: { trail: true, tasks: true, evidence: true }, orderBy: { createdAt: "asc" } }),
    prisma.activityEvent.findMany({ where: { workspaceId: request.workspace.id }, orderBy: { createdAt: "asc" } }),
  ]);
  const snapshot = { exportedAt: new Date().toISOString(), workspace: request.workspace, onboarding, analyses, documents, decisions, activity };
  response.type("application/json").set("Content-Disposition", `attachment; filename="workspace-${request.workspace.id}-backup.json"`).json(snapshot);
});
router.patch("/current", requireWorkspaceAdmin, async (request, response) => {
  const data = {};
  if (request.body?.name !== undefined) data.name = cleanName(request.body.name, "Workspace name");
  if (request.body?.profile !== undefined) {
    if (!request.body.profile || typeof request.body.profile !== "object" || Array.isArray(request.body.profile)) throw new AppError(400, "profile must be a JSON object.");
    data.profile = request.body.profile;
  }
  if (!Object.keys(data).length) throw new AppError(400, "Provide a workspace name or profile to update.");
  const workspace = await prisma.workspace.update({ where: { id: request.workspace.id }, data });
  await logEvent(workspace.id, request.user.id, "workspace.updated", "workspace", workspace.id);
  response.json({ workspace });
});
router.post("/current/archive", requireWorkspaceAdmin, async (request, response) => {
  const workspace = await prisma.workspace.update({ where: { id: request.workspace.id }, data: { status: "archived" } });
  await logEvent(workspace.id, request.user.id, "workspace.archived", "workspace", workspace.id);
  response.json({ workspace });
});
router.delete("/current", requireWorkspaceAdmin, async (request, response) => {
  await logEvent(request.workspace.id, request.user.id, "workspace.deleted", "workspace", request.workspace.id);
  await prisma.workspace.delete({ where: { id: request.workspace.id } });
  response.status(204).end();
});

router.get("/current/roles", requireWorkspaceAdmin, async (request, response) => {
  const roles = await prisma.workspaceRole.findMany({ where: { workspaceId: request.workspace.id }, orderBy: { createdAt: "asc" } });
  response.json({ modules, roles });
});
router.post("/current/roles", requireWorkspaceAdmin, async (request, response) => {
  const role = await prisma.workspaceRole.create({ data: {
    workspaceId: request.workspace.id, name: cleanName(request.body?.name, "Role name"),
    permissions: { modules: validateModules(request.body?.modules) },
  } });
  await logEvent(request.workspace.id, request.user.id, "role.created", "role", role.id);
  response.status(201).json({ role });
});
router.patch("/current/roles/:roleId", requireWorkspaceAdmin, async (request, response) => {
  const role = await prisma.workspaceRole.findFirst({ where: { id: request.params.roleId, workspaceId: request.workspace.id } });
  if (!role) throw new AppError(404, "Role not found.");
  const data = {};
  if (request.body?.name !== undefined) {
    if (role.system && request.body.name !== role.name) throw new AppError(409, "Built-in role names are fixed; edit the module access instead.");
    data.name = cleanName(request.body.name, "Role name");
  }
  if (request.body?.modules !== undefined) {
    const selectedModules = validateModules(request.body.modules);
    if (role.name === "admin" && !selectedModules.includes("*")) throw new AppError(409, "The built-in admin role must retain full module access.");
    data.permissions = { modules: selectedModules };
  }
  if (!Object.keys(data).length) throw new AppError(400, "Provide a role name or modules to update.");
  const updated = await prisma.workspaceRole.update({ where: { id: role.id }, data });
  await logEvent(request.workspace.id, request.user.id, "role.updated", "role", role.id);
  response.json({ role: updated });
});
router.delete("/current/roles/:roleId", requireWorkspaceAdmin, async (request, response) => {
  const role = await prisma.workspaceRole.findFirst({ where: { id: request.params.roleId, workspaceId: request.workspace.id } });
  if (!role) throw new AppError(404, "Role not found.");
  if (role.system) throw new AppError(409, "Built-in roles cannot be deleted; edit their module access instead.");
  const assigned = await prisma.workspaceMember.count({ where: { workspaceId: request.workspace.id, roleId: role.id } });
  if (assigned) throw new AppError(409, "Reassign workspace members before deleting this role.");
  await prisma.workspaceRole.delete({ where: { id: role.id } });
  await logEvent(request.workspace.id, request.user.id, "role.deleted", "role", role.id);
  response.status(204).end();
});

router.get("/current/members", requireModule("members"), async (request, response) => {
  const members = await prisma.workspaceMember.findMany({ where: { workspaceId: request.workspace.id }, include: { user: { select: { id: true, name: true, email: true } }, role: true } });
  response.json({ members: members.map(({ user, role, createdAt }) => ({ ...user, role: role.name, roleId: role.id, joinedAt: createdAt })) });
});
router.post("/current/members", requireWorkspaceAdmin, async (request, response) => {
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const roleId = request.body?.roleId;
  if (!email || typeof roleId !== "string") throw new AppError(400, "email and roleId are required.");
  const [user, role] = await Promise.all([
    prisma.user.findUnique({ where: { email } }),
    prisma.workspaceRole.findFirst({ where: { id: roleId, workspaceId: request.workspace.id } }),
  ]);
  if (!user) throw new AppError(404, "Create and verify the user's account before adding them to a workspace.");
  if (!role) throw new AppError(404, "Role not found in this workspace.");
  if (user.id === request.workspace.ownerId && role.name !== "admin") throw new AppError(409, "The workspace owner must retain the admin role.");
  const existingMembership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: request.workspace.id, userId: user.id } }, include: { role: true } });
  if (existingMembership?.role.name === "admin" && role.name !== "admin") {
    const adminCount = await prisma.workspaceMember.count({ where: { workspaceId: request.workspace.id, role: { name: "admin" } } });
    if (adminCount <= 1) throw new AppError(409, "A workspace must keep at least one admin.");
  }
  const membership = await prisma.workspaceMember.upsert({ where: { workspaceId_userId: { workspaceId: request.workspace.id, userId: user.id } }, create: { workspaceId: request.workspace.id, userId: user.id, roleId }, update: { roleId } });
  await logEvent(request.workspace.id, request.user.id, "member.role_assigned", "member", user.id, { roleId });
  response.status(201).json({ membership: { userId: membership.userId, roleId: membership.roleId } });
});
router.delete("/current/members/:userId", requireWorkspaceAdmin, async (request, response) => {
  if (request.params.userId === request.workspace.ownerId) throw new AppError(409, "The workspace owner cannot be removed.");
  const membership = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: request.workspace.id, userId: request.params.userId } }, include: { role: true } });
  if (membership?.role.name === "admin") {
    const adminCount = await prisma.workspaceMember.count({ where: { workspaceId: request.workspace.id, role: { name: "admin" } } });
    if (adminCount <= 1) throw new AppError(409, "A workspace must keep at least one admin.");
  }
  await prisma.workspaceMember.deleteMany({ where: { workspaceId: request.workspace.id, userId: request.params.userId } });
  await logEvent(request.workspace.id, request.user.id, "member.removed", "member", request.params.userId);
  response.status(204).end();
});

router.get("/current/activity", requireModule("audit"), async (request, response) => {
  const events = await prisma.activityEvent.findMany({ where: { workspaceId: request.workspace.id }, orderBy: { createdAt: "desc" }, take: 100, include: { actor: { select: { name: true, email: true } } } });
  response.json({ events });
});
router.get("/current/notifications", async (request, response) => {
  const notifications = await prisma.notification.findMany({ where: { workspaceId: request.workspace.id, userId: request.user.id }, orderBy: { createdAt: "desc" }, take: 100 });
  response.json({ notifications });
});
router.patch("/current/notifications/:id/read", async (request, response) => {
  const result = await prisma.notification.updateMany({ where: { id: request.params.id, workspaceId: request.workspace.id, userId: request.user.id }, data: { readAt: new Date() } });
  if (!result.count) throw new AppError(404, "Notification not found.");
  response.json({ read: true });
});

module.exports = router;
