require("dotenv").config();

const cors = require("cors");
const cookieParser = require("cookie-parser");
const express = require("express");
const { initializeDatabase } = require("./db/init");
const authRoutes = require("./routes/auth");
const analysisRoutes = require("./routes/analysis");
const onboardingRoutes = require("./routes/onboarding");
const fileRoutes = require("./routes/files");
const workspaceRoutes = require("./routes/workspaces");
const decisionRoutes = require("./routes/decisions");
const dashboardRoutes = require("./routes/dashboard");
const { AppError } = require("./utils/appError");

const app = express();

app.disable("x-powered-by");
app.use(cors({
  origin: true,
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Workspace-Id"],
}));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

app.get("/health", async (_request, response) => {
  try {
    const { prisma } = require("./db/pool");
    await prisma.$queryRaw`SELECT 1`;
    response.json({ status: "ok", database: "connected" });
  } catch (error) {
    console.error("Health check database query failed:", error);
    response.status(503).json({ status: "degraded", database: "unavailable" });
  }
});
app.use("/api/auth", authRoutes);
app.use("/api/onboarding", onboardingRoutes);
app.use("/api/analysis", analysisRoutes);
app.use("/api/files", fileRoutes);
app.use("/api/workspaces", workspaceRoutes);
app.use("/api/decisions", decisionRoutes);
app.use("/api/dashboard", dashboardRoutes);

app.use((_request, _response, next) => next(new AppError(404, "Route not found.")));
app.use((error, _request, response, _next) => {
  if (error.name === "MulterError") {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return response.status(status).json({
      error: status === 413 ? "The file exceeds the 10 MB size limit." : error.message,
    });
  }
  if (error instanceof SyntaxError && "body" in error) {
    return response.status(400).json({ error: "Request body must contain valid JSON." });
  }

  // Prisma surfaces dropped PostgreSQL connections with a small set of known
  // codes. Return an actionable availability error instead of hiding it as an
  // indistinguishable generic 500.
  if (["P1001", "P1002", "P1017", "P2024"].includes(error.code)) {
    console.error("PostgreSQL request failed:", error);
    return response.status(503).json({ error: "The database is temporarily unavailable. Check the PostgreSQL connection and retry." });
  }

  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status >= 500) console.error("API request failed:", error);
  return response.status(status).json({
    error: status >= 500 ? "The server could not complete the request." : error.message,
  });
});

const port = Number(process.env.PORT || 4000);
if (require.main === module) {
  // Keep HTTP available even when PostgreSQL is temporarily unreachable so
  // /health and API callers receive a clear degraded/503 response instead of
  // a browser-level "Failed to fetch" error.
  const server = app.listen(port, () => {
    console.log(`Spiritwolf API listening on port ${port}`);
    initializeDatabase()
      .then(() => console.log("PostgreSQL initialization completed."))
      .catch((error) => console.error("Database initialization failed; API is running in degraded mode:", error.code || error.message));
  });
  server.on("error", (error) => console.error("API listener failed:", error.message));
}

module.exports = app;
