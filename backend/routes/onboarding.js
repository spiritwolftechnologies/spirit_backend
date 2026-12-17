const express = require("express");
const { prisma } = require("../db/pool");
const { requireUser } = require("../middleware/requireUser");
const { AppError } = require("../utils/appError");
const { validateOnboarding } = require("../utils/onboarding");
const { requireWorkspace, requireModule } = require("../middleware/workspaceAccess");

const router = express.Router();
const PROFILE_SELECT = {
  step1: true,
  step2: true,
  step3: true,
  step4: true,
  completedAt: true,
};

function formatOnboarding(profile) {
  return {
    onboarding: profile
      ? {
          ...(profile.step1 || {}),
          ...(profile.step2 || {}),
          ...(profile.step3 || {}),
          ...(profile.step4 || {}),
        }
      : null,
    completed: Boolean(profile?.completedAt),
    completedAt: profile?.completedAt ? profile.completedAt.toISOString() : null,
  };
}

router.use(requireUser, requireWorkspace, requireModule("business-profile"));

router.get("/", async (request, response, next) => {
  try {
    const profile = await prisma.onboardingProfile.findUnique({
      where: { workspaceId: request.workspace.id },
      select: PROFILE_SELECT,
    });
    response.json(formatOnboarding(profile));
  } catch (error) {
    next(error);
  }
});

router.post("/", async (request, response, next) => {
  try {
    const data = validateOnboarding(request.body?.onboarding);
    const completedAt = new Date();
    let profile;
    try {
      profile = await prisma.onboardingProfile.create({
        data: { userId: request.user.id, workspaceId: request.workspace.id, ...data, completedAt },
        select: PROFILE_SELECT,
      });
    } catch (error) {
      if (error.code === "P2002") {
        throw new AppError(409, "This workspace already has an onboarding profile. Use PUT /api/onboarding to edit it.");
      }
      throw error;
    }
    await prisma.workspace.update({ where: { id: request.workspace.id }, data: { profile: { ...data.step1, ...data.step2, ...data.step3, ...data.step4 } } });
    response.json({
      ...formatOnboarding(profile),
      next: "analysis",
    });
  } catch (error) {
    next(error);
  }
});

router.put("/", async (request, response, next) => {
  try {
    const data = validateOnboarding(request.body?.onboarding);
    let profile;
    try {
      profile = await prisma.onboardingProfile.update({
        where: { workspaceId: request.workspace.id },
        data: { ...data, completedAt: new Date() },
        select: PROFILE_SELECT,
      });
    } catch (error) {
      if (error.code === "P2025") {
        throw new AppError(404, "No onboarding profile exists for this workspace. Submit it with POST /api/onboarding first.");
      }
      throw error;
    }
    await prisma.workspace.update({ where: { id: request.workspace.id }, data: { profile: { ...data.step1, ...data.step2, ...data.step3, ...data.step4 } } });
    response.json({
      ...formatOnboarding(profile),
      next: "analysis",
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
