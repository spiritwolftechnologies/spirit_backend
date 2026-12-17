const { prisma } = require("../db/pool");
const { AppError } = require("../utils/appError");

async function requireWorkspace(request, _response, next) {
  try {
    const requestedId = request.get("x-workspace-id");
    const membership = await prisma.workspaceMember.findFirst({
      where: { userId: request.user.id, ...(requestedId ? { workspaceId: requestedId } : {}) },
      include: { workspace: true, role: true },
      orderBy: { createdAt: "asc" },
    });
    if (!membership || membership.workspace.status === "deleted") {
      throw new AppError(404, "Workspace not found or you do not have access to it.");
    }
    if (membership.workspace.status === "archived") throw new AppError(409, "This workspace is archived. Restore it before using workspace features.");
    request.workspace = membership.workspace;
    request.workspaceMembership = membership;
    request.workspacePermissions = Array.isArray(membership.role.permissions?.modules)
      ? membership.role.permissions.modules : [];
    return next();
  } catch (error) { return next(error); }
}

function requireModule(moduleName) {
  return (request, _response, next) => {
    if (!request.workspacePermissions?.includes("*") && !request.workspacePermissions?.includes(moduleName)) {
      return next(new AppError(403, `Your workspace role does not grant access to ${moduleName}.`));
    }
    return next();
  };
}

function requireWorkspaceAdmin(request, _response, next) {
  if (request.workspaceMembership?.role?.name !== "admin") {
    return next(new AppError(403, "Only a workspace admin can manage members and roles."));
  }
  return next();
}

module.exports = { requireWorkspace, requireModule, requireWorkspaceAdmin };
