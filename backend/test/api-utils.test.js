const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ExcelJS = require("exceljs");
const { once } = require("node:events");
const app = require("../app");
const { prisma } = require("../db/pool");
const { readUploadedFile } = require("../services/fileReader");
const {
  buildVerificationEmail,
} = require("../services/verificationEmailTemplate");
const { validateReport } = require("../utils/validateReport");
const { requestAnalysis } = require("../services/aiProvider");
const { getSessionToken } = require("../middleware/requireUser");
const { validateOnboarding, validateStep } = require("../utils/onboarding");
const {
  generateVerificationCode,
  hashVerificationCode,
  isVerificationCodeFormat,
  verifyCodeHash,
} = require("../utils/verificationCode");

function upload(name, content) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return { originalname: name, buffer, size: buffer.length };
}

test("extracts supported text formats and trims NUL bytes", async () => {
  const file = upload("notes.md", "  Decision notes\u0000\n");
  assert.equal(await readUploadedFile(file), "Decision notes");
});

test("rejects unsupported, empty, and over-limit extracted files", async () => {
  await assert.rejects(
    readUploadedFile(upload("data.exe", "x")),
    /Supported files/,
  );
  await assert.rejects(readUploadedFile(upload("blank.txt", "")), /empty/);
  await assert.rejects(
    readUploadedFile(upload("large.txt", "x".repeat(50_001))),
    /50,000/,
  );
});

test("extracts spreadsheet rows", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Plan");
  sheet.addRow(["Metric", "Value"]);
  sheet.addRow(["Revenue", 42000]);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const text = await readUploadedFile(upload("plan.xlsx", buffer));
  assert.match(text, /Sheet: Plan/);
  assert.match(text, /Revenue\t42000/);
});

test("validates a complete AI report and rejects incomplete content", () => {
  const report = {
    executiveSummary: "A measured review.",
    recommendation: "Run a small test before a full rollout.",
    confidence: "medium",
    keyConsiderations: ["The sample size is small."],
    nextSteps: ["Gather customer feedback."],
    assumptions: ["The current margin is accurate."],
    risks: ["Demand may be lower than forecast."],
  };
  assert.deepEqual(validateReport(report), { ...report, confidence: "medium" });
  assert.throws(
    () => validateReport({ ...report, risks: [] }),
    /incomplete report/,
  );
});

test("generates six-digit verification codes and stores them as one-way hashes", async () => {
  const code = generateVerificationCode();
  assert.match(code, /^\d{6}$/);
  assert.equal(isVerificationCodeFormat(code), true);
  assert.equal(isVerificationCodeFormat("12345"), false);
  assert.equal(isVerificationCodeFormat("12a456"), false);

  const codeHash = await hashVerificationCode(code);
  assert.notEqual(codeHash, code);
  assert.equal(await verifyCodeHash(code, codeHash), true);
  const differentCode = code === "999999" ? "888888" : "999999";
  assert.equal(await verifyCodeHash(differentCode, codeHash), false);
});

test("accepts Bearer session tokens and retains cookie session support", () => {
  const bearerRequest = {
    get: () => "Bearer api-token",
    cookies: { spiritwolf_session: "cookie-token" },
  };
  assert.equal(getSessionToken(bearerRequest), "api-token");

  const cookieRequest = {
    get: () => undefined,
    cookies: { spiritwolf_session: "cookie-token" },
  };
  assert.equal(getSessionToken(cookieRequest), "cookie-token");
});

test("allows cross-origin preflight requests from any origin", async () => {
  const server = app.listen(0);
  await once(server, "listening");
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/auth/forgot-password`,
      {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:5173",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      },
    );

    assert.equal(response.status, 204);
    assert.equal(
      response.headers.get("access-control-allow-origin"),
      "http://localhost:5173",
    );
    assert.equal(
      response.headers.get("access-control-allow-credentials"),
      "true",
    );
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("validates onboarding steps and permits optional form fields to be blank", () => {
  assert.deepEqual(
    validateStep(1, {
      businessName: "  Spiritwolf Labs ",
      industry: "B2B SaaS",
      stage: "Growing",
    }),
    {
      businessName: "Spiritwolf Labs",
      industry: "B2B SaaS",
      stage: "Growing",
      description: "",
    },
  );
  assert.deepEqual(
    validateStep(3, {
      competitors: [],
      pricingModel: "Usage-based",
    }),
    {
      competitors: [],
      pricingModel: "Usage-based",
      competitiveMoats: [],
      pricingFriction: "",
    },
  );
  assert.throws(
    () =>
      validateStep(4, {
        quarterlyGoals: [],
        biggestObstacle: "Unclear ICP Definition",
        planningHorizon: "6 Months",
      }),
    /Quarterly goals/,
  );
  assert.throws(
    () =>
      validateStep(1, {
        businessName: "Spiritwolf Labs",
        industry: "B2B SaaS",
        stage: "Invalid",
      }),
    /Stage/,
  );
  assert.throws(
    () =>
      validateOnboarding({ steps: { 1: { businessName: "Spiritwolf Labs" } } }),
    /Business name/,
  );
});

test("onboarding validates and saves all four steps in one request before analysis", async () => {
  const originalFindSession = prisma.session.findFirst;
  const profileModel = prisma.onboardingProfile;
  const originals = {
    findUnique: profileModel.findUnique,
    create: profileModel.create,
    update: profileModel.update,
    createAnalysis: prisma.analysis.create,
  };
  const originalFetch = global.fetch;
  const originalAiApiKey = process.env.AI_API_KEY;
  let profile = null;
  let authenticated = true;
  prisma.session.findFirst = async () =>
    authenticated
      ? {
          user: {
            id: "onboarding-test-user",
            name: "Test User",
            email: "test@example.com",
          },
        }
      : null;
  profileModel.findUnique = async () => profile;
  let createCalls = 0;
  let updateCalls = 0;
  profileModel.create = async ({ data }) => {
    createCalls += 1;
    if (profile) {
      const error = new Error("Unique constraint failed.");
      error.code = "P2002";
      throw error;
    }
    profile = { ...data };
    return profile;
  };
  profileModel.update = async ({ where, data }) => {
    updateCalls += 1;
    if (!profile || profile.userId !== where.userId) {
      const error = new Error("Record not found.");
      error.code = "P2025";
      throw error;
    }
    profile = { ...profile, ...data };
    return profile;
  };

  const server = app.listen(0);
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const httpFetch = global.fetch;
  const headers = {
    Authorization: "Bearer onboarding-test-token",
    "Content-Type": "application/json",
  };
  async function send(path, method, body) {
    const response = await httpFetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { response, payload: await response.json() };
  }

  try {
    let result = await send("/api/onboarding", "GET");
    assert.equal(result.response.status, 200);
    assert.equal(result.payload.onboarding, null);
    assert.equal(result.payload.completed, false);

    authenticated = false;
    result = await send("/api/onboarding", "POST", { onboarding: {} });
    assert.equal(result.response.status, 401);
    authenticated = true;

    result = await send("/api/analysis", "POST", {
      decision: "Should we launch a new product?",
    });
    assert.equal(result.response.status, 409);

    const onboarding = {
      businessName: "Spiritwolf Labs",
      industry: "B2B SaaS",
      stage: "Growing",
      targetCustomerProfile: "Mid-market technology companies",
      customerTypes: ["B2B Mid-Market"],
      geographicMarkets: ["North America"],
      competitors: [],
      pricingModel: "Subscription / SaaS",
      quarterlyGoals: ["Reduce Churn"],
      biggestObstacle: "Resource Constraints",
      planningHorizon: "6 Months",
    };
    result = await send("/api/onboarding", "POST", {
      onboarding: { businessName: "Spiritwolf Labs" },
    });
    assert.equal(result.response.status, 400);
    assert.equal(createCalls, 0);

    result = await send("/api/onboarding", "PUT", { onboarding });
    assert.equal(result.response.status, 404);
    assert.equal(updateCalls, 1);

    result = await send("/api/onboarding", "POST", { onboarding });
    assert.equal(result.response.status, 200);
    assert.equal(result.payload.onboarding.businessName, "Spiritwolf Labs");
    assert.equal(result.payload.completed, true);
    assert.equal(result.payload.next, "analysis");
    assert.equal(createCalls, 1);

    result = await send("/api/onboarding", "POST", { onboarding });
    assert.equal(result.response.status, 409);

    const updatedOnboarding = {
      ...onboarding,
      industry: "B2B Cybersecurity SaaS",
    };
    result = await send("/api/onboarding", "PUT", {
      onboarding: updatedOnboarding,
    });
    assert.equal(result.response.status, 200);
    assert.equal(result.payload.onboarding.industry, "B2B Cybersecurity SaaS");
    assert.equal(result.payload.completed, true);
    assert.equal(updateCalls, 2);

    result = await send("/api/onboarding", "GET");
    assert.equal(
      result.payload.onboarding.targetCustomerProfile,
      "Mid-market technology companies",
    );

    process.env.AI_API_KEY = "test-analysis-key";
    let aiRequest;
    global.fetch = async (_url, options) => {
      aiRequest = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  executiveSummary: "A measured review of the launch decision.",
                  recommendation:
                    "Run a limited pilot before a broader launch.",
                  confidence: "medium",
                  keyConsiderations: ["The target segment is mid-market."],
                  nextSteps: ["Define pilot success criteria."],
                  assumptions: ["The supplied customer profile is accurate."],
                  risks: ["Pilot results may not generalize."],
                }),
              },
            },
          ],
        }),
      };
    };
    prisma.analysis.create = async () => ({});
    result = await send("/api/analysis", "POST", {
      decision: "Should we launch a new product?",
    });
    assert.equal(result.response.status, 201);
    assert.match(aiRequest.messages[1].content, /Spiritwolf Labs/);
    assert.match(
      aiRequest.messages[1].content,
      /Mid-market technology companies/,
    );
  } finally {
    prisma.session.findFirst = originalFindSession;
    profileModel.findUnique = originals.findUnique;
    profileModel.create = originals.create;
    profileModel.update = originals.update;
    prisma.analysis.create = originals.createAnalysis;
    global.fetch = originalFetch;
    if (originalAiApiKey === undefined) delete process.env.AI_API_KEY;
    else process.env.AI_API_KEY = originalAiApiKey;
    server.close();
    await once(server, "close");
  }
});

test("verification email contains the inline brand logo and escapes the recipient name", () => {
  const email = buildVerificationEmail("<Taylor & Co>", "123456");
  assert.match(email.html, /src="cid:spiritwolf-logo"/);
  assert.match(email.html, /alt="Spiritwolf Technologies"/);
  assert.match(email.html, /&lt;Taylor &amp; Co&gt;/);
  assert.doesNotMatch(email.html, /<Taylor & Co>/);
  assert.equal(email.attachments[0].cid, "spiritwolf-logo");
  assert.equal(fs.existsSync(email.attachments[0].path), true);
});

test("password login rejects users who have not completed registration", async () => {
  const originalFindUnique = prisma.user.findUnique;
  const originalCreate = prisma.user.create;
  let userCreated = false;
  prisma.user.findUnique = async () => null;
  prisma.user.create = async () => {
    userCreated = true;
    throw new Error("Login must not create an account.");
  };

  const server = app.listen(0);
  await once(server, "listening");
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/auth/login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "new@example.com",
          password: "ChangeMe123!",
        }),
      },
    );
    const payload = await response.json();

    assert.equal(response.status, 401);
    assert.match(
      payload.error,
      /Register and verify your email before logging in/,
    );
    assert.equal(userCreated, false);
  } finally {
    prisma.user.findUnique = originalFindUnique;
    prisma.user.create = originalCreate;
    server.close();
    await once(server, "close");
  }
});

// --------------------------------------------------
// AI PROVIDER TESTS
// These tests use a fake API response.
// They do not call Gemini or consume API credits.
// --------------------------------------------------

async function withAiProviderEnv(callback) {
  const envKeys = ["AI_API_KEY", "AI_BASE_URL", "AI_MODEL", "AI_TIMEOUT_MS"];

  const originalEnv = Object.fromEntries(
    envKeys.map((key) => [key, process.env[key]]),
  );
  const originalFetch = global.fetch;

  process.env.AI_API_KEY = "test-api-key";
  process.env.AI_BASE_URL =
    "https://generativelanguage.googleapis.com/v1beta/openai/";
  process.env.AI_MODEL = "gemini-test-model";
  process.env.AI_TIMEOUT_MS = "5000";

  try {
    await callback();
  } finally {
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }

    global.fetch = originalFetch;
  }
}

test("AI provider maps rate-limit errors to 503", async () => {
  await withAiProviderEnv(async () => {
    global.fetch = async () => ({
      ok: false,
      status: 429,
      text: async () => "Rate limit exceeded",
    });

    await assert.rejects(
      requestAnalysis({ decision: "Test decision" }),
      (error) => error.status === 503,
    );
  });
});

test("AI provider maps temporary server errors to 503", async () => {
  await withAiProviderEnv(async () => {
    global.fetch = async () => ({
      ok: false,
      status: 503,
      text: async () => "Service unavailable",
    });

    await assert.rejects(
      requestAnalysis({ decision: "Test decision" }),
      (error) => error.status === 503,
    );
  });
});

test("AI provider maps other HTTP errors to 502", async () => {
  await withAiProviderEnv(async () => {
    global.fetch = async () => ({
      ok: false,
      status: 401,
      text: async () => "Unauthorized",
    });

    await assert.rejects(
      requestAnalysis({ decision: "Test decision" }),
      (error) => error.status === 502,
    );
  });
});

test("AI provider rejects malformed JSON responses", async () => {
  await withAiProviderEnv(async () => {
    global.fetch = async () => ({
      ok: true,
      json: async () => {
        throw new Error("Invalid JSON");
      },
    });

    await assert.rejects(
      requestAnalysis({ decision: "Test decision" }),
      (error) => error.status === 502,
    );
  });
});

test("AI provider rejects requests when API key is missing", async () => {
  await withAiProviderEnv(async () => {
    delete process.env.AI_API_KEY;

    await assert.rejects(
      requestAnalysis({ decision: "Test decision" }),
      (error) => error.status === 503,
    );
  });
});
