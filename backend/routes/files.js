const express = require("express");
const multer = require("multer");
const { requireUser } = require("../middleware/requireUser");
const { readUploadedFile } = require("../services/fileReader");
const { prisma } = require("../db/pool");
const { requireWorkspace, requireModule } = require("../middleware/workspaceAccess");
const { AppError } = require("../utils/appError");

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

router.post("/read", requireUser, upload.single("file"), async (request, response, next) => {
  try {
    const text = await readUploadedFile(request.file);
    response.json({
      fileName: request.file.originalname,
      text,
      characters: text.length,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/documents", requireUser, requireWorkspace, requireModule("knowledge-base"), upload.single("file"), async (request, response, next) => {
  try {
    const text = await readUploadedFile(request.file);
    const document = await prisma.knowledgeDocument.create({ data: {
      workspaceId: request.workspace.id,
      uploadedBy: request.user.id,
      fileName: request.file.originalname.slice(0, 255),
      mimeType: request.file.mimetype || "application/octet-stream",
      extractedText: text,
    } });
    await prisma.activityEvent.create({ data: { workspaceId: request.workspace.id, actorId: request.user.id, action: "document.uploaded", entityType: "document", entityId: document.id, metadata: { fileName: document.fileName } } });
    response.status(201).json({ document: { id: document.id, fileName: document.fileName, characters: text.length, createdAt: document.createdAt } });
  } catch (error) { next(error); }
});

router.get("/documents", requireUser, requireWorkspace, requireModule("knowledge-base"), async (request, response) => {
    const documents = await prisma.knowledgeDocument.findMany({ where: { workspaceId: request.workspace.id }, select: { id: true, fileName: true, mimeType: true, createdAt: true }, orderBy: { createdAt: "desc" } });
  response.json({ documents });
});

router.get("/documents/search", requireUser, requireWorkspace, requireModule("knowledge-base"), async (request, response) => {
  const query = typeof request.query.q === "string" ? request.query.q.trim() : "";
  if (query.length < 2 || query.length > 200) throw new AppError(400, "Search query must be 2–200 characters.");
  const documents = await prisma.knowledgeDocument.findMany({ where: { workspaceId: request.workspace.id, extractedText: { contains: query, mode: "insensitive" } }, select: { id: true, fileName: true, createdAt: true, extractedText: true }, take: 20 });
  response.json({ results: documents.map((document) => {
    const index = document.extractedText.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
    return { id: document.id, fileName: document.fileName, createdAt: document.createdAt, excerpt: document.extractedText.slice(Math.max(0, index - 180), index + query.length + 320) };
  }) });
});

router.delete("/documents/:id", requireUser, requireWorkspace, requireModule("knowledge-base"), async (request, response) => {
  const result = await prisma.knowledgeDocument.deleteMany({ where: { id: request.params.id, workspaceId: request.workspace.id } });
  if (!result.count) throw new AppError(404, "Document not found in this workspace.");
  response.status(204).end();
});

module.exports = router;
