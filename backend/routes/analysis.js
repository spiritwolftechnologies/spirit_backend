const crypto = require("node:crypto");
const express = require("express");
const { prisma } = require("../db/pool");
const { requireUser } = require("../middleware/requireUser");
const { requestAnalysis } = require("../services/aiProvider");
const { searchExternalSources } = require("../services/externalResearch");
const { AppError } = require("../utils/appError");
const { requireWorkspace, requireModule } = require("../middleware/workspaceAccess");
const { createPdf } = require("../utils/pdf");

const router = express.Router();
const MAX_CONTEXT_CHARS = 50_000;

router.use(requireUser, requireWorkspace, requireModule("analysis"));

router.post("/scenarios", async (request, response) => {
  const { monthlyRevenue, monthlyCosts, months, bestGrowthPct, baseGrowthPct, worstGrowthPct, costGrowthPct = 0 } = request.body || {};
  const numeric = { monthlyRevenue, monthlyCosts, months, bestGrowthPct, baseGrowthPct, worstGrowthPct, costGrowthPct };
  for (const [key, value] of Object.entries(numeric)) if (typeof value !== "number" || !Number.isFinite(value)) throw new AppError(400, `${key} must be a finite number.`);
  if (monthlyRevenue < 0 || monthlyCosts < 0 || months < 1 || months > 120 || !Number.isInteger(months)) throw new AppError(400, "Revenue and costs must be non-negative; months must be an integer from 1 to 120.");
  if (monthlyRevenue > 1e12 || monthlyCosts > 1e12 || [bestGrowthPct, baseGrowthPct, worstGrowthPct, costGrowthPct].some((rate) => rate < -100 || rate > 1000)) throw new AppError(400, "Monthly financial inputs are out of supported bounds (amounts up to 1 trillion; growth from -100% to 1,000%).");
  const project = (growthPct) => {
    const revenue = monthlyRevenue * ((1 + growthPct / 100) ** months);
    const costs = monthlyCosts * ((1 + costGrowthPct / 100) ** months);
    return { monthlyRevenue: Number(revenue.toFixed(2)), monthlyCosts: Number(costs.toFixed(2)), monthlyProfit: Number((revenue - costs).toFixed(2)) };
  };
  response.json({
    scenarios: { bestCase: project(bestGrowthPct), baseCase: project(baseGrowthPct), worstCase: project(worstGrowthPct) },
    methodology: "Projected monthly revenue = current monthly revenue × (1 + scenario revenue growth rate ÷ 100)^months. Projected monthly costs = current monthly costs × (1 + cost growth rate ÷ 100)^months. Monthly profit = projected revenue − projected costs.",
    assumptions: ["Growth rates compound monthly at the supplied rate for the full horizon.", "Revenue and cost inputs represent the current monthly run rate.", "Taxes, seasonality, cash timing, and one-time expenses are excluded."],
    inputs: numeric,
  });
});

router.post("/", async (request, response, next) => {
  try {
    const { decision, details = "", context = "", externalResearch = false } = request.body || {};
    if (typeof decision !== "string" || decision.trim().length < 8 || decision.trim().length > 500) {
      throw new AppError(400, "Decision must be between 8 and 500 characters.");
    }
    if (typeof details !== "string" || details.length > 2000) {
      throw new AppError(400, "Additional details must be 2,000 characters or fewer.");
    }
    if (typeof context !== "string" || context.length > MAX_CONTEXT_CHARS) {
      throw new AppError(400, "Attached context must be 50,000 characters or fewer.");
    }
    if (typeof externalResearch !== "boolean") {
      throw new AppError(400, "externalResearch must be a boolean.");
    }

    const onboarding = await prisma.onboardingProfile.findUnique({
      where: { workspaceId: request.workspace.id },
      select: {
        step1: true,
        step2: true,
        step3: true,
        step4: true,
        completedAt: true,
      },
    });
    if (!onboarding?.completedAt) {
      throw new AppError(409, "Complete all four onboarding steps before starting an analysis.");
    }

    const businessContext = JSON.stringify({
      ...onboarding.step1,
      ...onboarding.step2,
      ...onboarding.step3,
      ...onboarding.step4,
    }, null, 2);
    const searchTerms = [...new Set(decision.toLocaleLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [])].slice(0, 8);
    const knowledgeMatches = searchTerms.length ? await prisma.knowledgeDocument.findMany({
      where: { workspaceId: request.workspace.id, OR: searchTerms.map((term) => ({ extractedText: { contains: term, mode: "insensitive" } })) },
      select: { id: true, fileName: true, extractedText: true }, take: 5,
    }) : [];
    const internalEvidence = knowledgeMatches.map((document) => {
      const lower = document.extractedText.toLocaleLowerCase();
      const term = searchTerms.find((item) => lower.includes(item));
      const index = term ? lower.indexOf(term) : 0;
      return { documentId: document.id, fileName: document.fileName, excerpt: document.extractedText.slice(Math.max(0, index - 150), index + 850) };
    });
    const sources = externalResearch
      ? await searchExternalSources(`${decision.trim()} ${details.trim()}`.trim())
      : [];
    const report = await requestAnalysis({
      decision: decision.trim(),
      details: details.trim(),
      context: [
        context.trim(),
        `Completed business onboarding profile:\n${businessContext}`,
        internalEvidence.length ? `Workspace knowledge-base evidence:\n${JSON.stringify(internalEvidence)}` : "No matching indexed workspace documents were found.",
        sources.length ? `External research sources (retrieved ${new Date().toISOString()}):\n${JSON.stringify(sources)}` : "",
      ].filter(Boolean).join("\n\n"),
      externalResearch,
    });
    report.externalResearch = externalResearch;
    report.sources = sources;
    report.internalEvidence = internalEvidence;
    const analysis = {
      id: crypto.randomUUID(),
      decision: decision.trim(),
      report,
      createdAt: new Date().toISOString(),
    };
    await prisma.analysis.create({
      data: {
        id: analysis.id,
        userId: request.user.id,
        workspaceId: request.workspace.id,
        decision: analysis.decision,
        report,
      },
    });
    response.status(201).json({ analysis });
  } catch (error) {
    next(error);
  }
});

router.get("/history", async (request, response, next) => {
  try {
    response.json({
      analyses: (await prisma.analysis.findMany({
        where: { workspaceId: request.workspace.id },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, decision: true, report: true, createdAt: true },
      })).map((analysis) => ({
        ...analysis,
        createdAt: analysis.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id/export", requireModule("reports"), async (request, response, next) => {
  try {
    const analysis = await prisma.analysis.findFirst({
      where: { id: request.params.id, workspaceId: request.workspace.id },
      select: { id: true, decision: true, report: true, createdAt: true },
    });
    if (!analysis) throw new AppError(404, "Analysis report not found in this workspace.");
    const format = request.query.format || "json";
    if (format === "json") return response.json({ analysis });
    if (format !== "pdf") throw new AppError(400, "format must be json or pdf.");
    const report = analysis.report && typeof analysis.report === "object" ? analysis.report : {};
    const lines = [
      `Decision: ${analysis.decision}`,
      `Created: ${analysis.createdAt.toISOString()}`,
      "",
      ...Object.entries(report).flatMap(([key, value]) => {
        const label = key.replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase());
        const content = typeof value === "string" ? value : JSON.stringify(value);
        return [`${label}:`, content || "Not provided", ""];
      }),
    ];
    const pdf = createPdf(lines, "Atlas Business Analysis");
    response.type("application/pdf")
      .set("Content-Disposition", `attachment; filename=\"analysis-${analysis.id}.pdf\"`)
      .send(pdf);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
