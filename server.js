import express from "express";
import cors from "cors";
import helmet from "helmet";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import sharp from "sharp";
import { Document, Packer, Paragraph } from "docx";

const app = express();
const PORT = Number(process.env.PORT || 3001);
const DATA = path.resolve(process.env.DATA_DIR || "./data");
const TEMP = path.join(DATA, "temp");
const OUTPUT = path.join(DATA, "output");
const TTL = Number(process.env.TEMP_TTL_HOURS || 12) * 3600_000;
const CHUNK_SIZE = Number(process.env.CHUNK_SIZE_MB || 20) * 1024 * 1024;
const execFile = promisify((file, args, opts, cb) => {
  const child = spawn(file, args, { ...opts });
  let stdout = "", stderr = "";
  child.stdout?.on("data", d => stdout += d);
  child.stderr?.on("data", d => stderr += d);
  child.on("error", cb);
  child.on("close", code => code === 0 ? cb(null, { stdout, stderr }) : cb(new Error(`${file} exited ${code}: ${stderr}`)));
});
await Promise.all([fsp.mkdir(TEMP, { recursive: true }), fsp.mkdir(OUTPUT, { recursive: true })]);

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: process.env.FRONTEND_ORIGIN || true }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

const jobs = new Map();
const queue = [];
let active = 0;
const concurrency = Math.max(1, Number(process.env.MAX_CONCURRENT_CONVERSIONS || 1));
const sessions = new Map();
const safeName = n => path.basename(String(n || "upload").replace(/[^\w.\- ()]/g, "_")).slice(0, 180);
const LIBREOFFICE = process.platform === "win32" ? "soffice" : "libreoffice";
const run = (cmd, args) => execFile(cmd, args, { windowsHide: true });

app.get("/api/config", (_req, res) => res.json({ chunkSize: CHUNK_SIZE, maxFileSize: null, note: "No application-level file-size cap; available disk space and infrastructure limits still apply." }));

app.post("/api/uploads", async (req, res) => {
  const { filename, size, mime } = req.body || {};
  if (!filename || !Number.isFinite(Number(size)) || Number(size) <= 0) return res.status(400).json({ error: "filename and positive size are required" });
  const id = randomUUID();
  const dir = path.join(TEMP, id);
  await fsp.mkdir(dir, { recursive: true });
  const totalChunks = Math.ceil(Number(size) / CHUNK_SIZE);
  const session = { id, filename: safeName(filename), size: Number(size), mime: String(mime || "application/octet-stream"), totalChunks, dir, createdAt: Date.now(), received: new Set(), status: "uploading" };
  sessions.set(id, session);
  res.json({ uploadId: id, chunkSize: CHUNK_SIZE, totalChunks });
});

const chunkUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: CHUNK_SIZE + 1024 } });
app.put("/api/uploads/:id/chunks/:index", chunkUpload.single("chunk"), async (req, res) => {
  const s = sessions.get(req.params.id), index = Number(req.params.index);
  if (!s || s.status !== "uploading") return res.status(404).json({ error: "Upload session not found" });
  if (!Number.isInteger(index) || index < 0 || index >= s.totalChunks || !req.file) return res.status(400).json({ error: "Invalid chunk" });
  const expected = index === s.totalChunks - 1 ? s.size - index * CHUNK_SIZE : CHUNK_SIZE;
  if (req.file.size !== expected) return res.status(400).json({ error: `Chunk size mismatch; expected ${expected} bytes` });
  const target = path.join(s.dir, `${index}.part`);
  await fsp.writeFile(target, req.file.buffer);
  s.received.add(index);
  res.json({ received: index, receivedCount: s.received.size, totalChunks: s.totalChunks });
});

app.get("/api/uploads/:id", async (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: "Upload not found" });
  res.json({ uploadId: s.id, received: [...s.received], totalChunks: s.totalChunks, status: s.status });
});

app.post("/api/uploads/:id/complete", async (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: "Upload not found" });
  if (s.received.size !== s.totalChunks) return res.status(409).json({ error: "Some chunks are missing", received: [...s.received] });
  s.status = "assembling";
  const assembled = path.join(s.dir, s.filename);
  const out = createWriteStream(assembled);
  try {
    for (let i = 0; i < s.totalChunks; i++) {
      for await (const part of fs.createReadStream(path.join(s.dir, `${i}.part`))) {
        if (!out.write(part)) await once(out, "drain");
      }
    }
    out.end();
    await new Promise((resolve, reject) => { out.once("finish", resolve); out.once("error", reject); });
    const jobId = randomUUID();
    const job = { id: jobId, uploadId: s.id, input: assembled, originalName: s.filename, size: s.size, status: "queued", progress: 0, stage: "В очереди", target: null, createdAt: Date.now(), error: null, result: null };
    jobs.set(jobId, job);
    s.status = "complete";
    res.json({ jobId, status: job.status });
  } catch (e) {
    s.status = "uploading";
    res.status(500).json({ error: `Could not assemble upload: ${e.message}` });
  }
});

app.post("/api/jobs", (req, res) => {
  const { uploadId, target } = req.body || {};
  const s = sessions.get(uploadId);
  if (!s || s.status !== "complete") return res.status(404).json({ error: "Completed upload not found" });
  if (!["pdf", "docx", "jpg", "pptx"].includes(target)) return res.status(400).json({ error: "Unsupported output format" });
  const job = [...jobs.values()].find(j => j.uploadId === uploadId);
  if (!job) return res.status(404).json({ error: "Job not found" });
  if (job.status !== "queued") return res.status(409).json({ error: "Job already started" });
  job.target = target;
  queue.push(job.id);
  processQueue();
  res.json({ jobId: job.id, status: job.status });
});

app.get("/api/jobs/:id", (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j) return res.status(404).json({ error: "Job not found" });
  res.json({ id: j.id, status: j.status, progress: j.progress, stage: j.stage, error: j.error, result: j.result ? `/api/jobs/${j.id}/download` : null });
});
app.get("/api/jobs/:id/download", async (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j?.result || j.status !== "ready") return res.status(409).json({ error: "Result is not ready" });
  res.download(j.result, path.basename(j.result));
});

async function processQueue() {
  while (active < concurrency && queue.length) {
    const job = jobs.get(queue.shift());
    if (!job || job.status !== "queued") continue;
    active++;
    convert(job).catch(err => { job.status = "error"; job.error = err.message; job.stage = "Ошибка конвертации"; })
      .finally(() => { active--; processQueue(); });
  }
}
async function convert(j) {
  j.status = "converting"; j.progress = 5; j.stage = "Проверка исходного файла";
  const ext = path.extname(j.originalName).toLowerCase();
  const base = path.join(OUTPUT, `${j.id}`);
  let result;
  const isImage = [".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".bmp"].includes(ext);
  const isDoc = [".doc", ".docx", ".odt", ".rtf", ".txt"].includes(ext);
  const isPdf = ext === ".pdf";
  const isPresentation = [".ppt", ".pptx"].includes(ext);
  if (!isImage && !isDoc && !isPdf && !isPresentation) throw new Error("Этот формат пока не поддерживается. Поддерживаются PDF, DOC/DOCX/ODT/RTF/TXT, PPT/PPTX и распространённые изображения.");
  j.progress = 20; j.stage = "Подготовка конвертации";
  if (j.target === "pdf") {
    result = `${base}.pdf`;
    if (isPdf) await fsp.copyFile(j.input, result);
    else if (isImage) await sharp(j.input).rotate().toFormat("png").toBuffer().then(async b => {
      const { PDFDocument } = await import("pdf-lib");
      const pdf = await PDFDocument.create();
      const img = await pdf.embedPng(b);
      const page = pdf.addPage([img.width, img.height]); page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
      await fsp.writeFile(result, await pdf.save());
    });
    else await run(LIBREOFFICE, ["--headless", "--convert-to", "pdf", "--outdir", OUTPUT, j.input]).then(async () => {
      const generated = path.join(OUTPUT, `${path.parse(j.originalName).name}.pdf`);
      await fsp.rename(generated, result);
    });
  } else if (j.target === "docx") {
    result = `${base}.docx`;
    if (ext === ".docx") await fsp.copyFile(j.input, result);
    else if (ext === ".txt" || ext === ".rtf") {
      const text = await fsp.readFile(j.input, "utf8");
      const doc = new Document({ sections: [{ children: text.split(/\r?\n/).map(line => new Paragraph(line)) }] });
      await fsp.writeFile(result, await Packer.toBuffer(doc));
    } else if (isPdf) {
      await run("python", [path.join(process.cwd(), "scripts", "pdf_to_docx.py"), j.input, result]);
    } else if (isPresentation) {
      let pptxPath = j.input;
      if (ext === ".ppt") {
        await run(LIBREOFFICE, ["--headless", "--convert-to", "pptx", "--outdir", OUTPUT, j.input]);
        pptxPath = path.join(OUTPUT, `${path.parse(j.originalName).name}.pptx`);
      }
      const textPath = `${base}-slides.txt`;
      await run("python", [path.join(process.cwd(), "scripts", "pptx_to_text.py"), pptxPath, textPath]);
      const slideText = await fsp.readFile(textPath, "utf8");
      const doc = new Document({ sections: [{ children: slideText.split(/\r?\n/).map(line => new Paragraph(line)) }] });
      await fsp.writeFile(result, await Packer.toBuffer(doc));
      await fsp.rm(textPath, { force: true });
      if (pptxPath !== j.input) await fsp.rm(pptxPath, { force: true });
    } else throw new Error("Изображение нельзя напрямую преобразовать в редактируемый DOCX без OCR. Сначала используйте PDF.");
  } else if (j.target === "pptx") {
    result = `${base}.pptx`;
    let inputForSlides = j.input;
    if (ext === ".ppt") {
      await run(LIBREOFFICE, ["--headless", "--convert-to", "pptx", "--outdir", OUTPUT, j.input]);
      inputForSlides = path.join(OUTPUT, `${path.parse(j.originalName).name}.pptx`);
    }
    await run("python", [path.join(process.cwd(), "scripts", "to_pptx.py"), inputForSlides, result]);
    if (inputForSlides !== j.input) await fsp.rm(inputForSlides, { force: true });
  } else {
    result = `${base}.jpg`;
    if (isImage) await sharp(j.input).rotate().jpeg({ quality: 90 }).toFile(result);
    else {
      let pdf = j.input;
      if (!isPdf) {
        await run(LIBREOFFICE, ["--headless", "--convert-to", "pdf", "--outdir", OUTPUT, j.input]);
        pdf = path.join(OUTPUT, `${path.parse(j.originalName).name}.pdf`);
      }
      const prefix = `${base}-page`;
      await run("pdftoppm", ["-f", "1", "-singlefile", "-jpeg", "-r", "160", pdf, prefix]);
      const rendered = `${prefix}.jpg`;
      await fsp.rename(rendered, result);
      if (pdf !== j.input) await fsp.rm(pdf, { force: true });
    }
  }
  j.progress = 95; j.stage = "Проверка результата";
  const st = await fsp.stat(result);
  if (!st.size) throw new Error("Получен пустой файл");
  j.result = result; j.progress = 100; j.stage = "Готово"; j.status = "ready";
}

async function cleanup() {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.createdAt > TTL) { await fsp.rm(s.dir, { recursive: true, force: true }); sessions.delete(id); }
  for (const [id, j] of jobs) if (now - j.createdAt > TTL) {
    if (j.result) await fsp.rm(j.result, { force: true });
    await fsp.rm(j.input, { force: true }).catch(() => {});
    jobs.delete(id);
  }
}
setInterval(() => cleanup().catch(console.error), 60 * 60_000).unref();

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.listen(PORT, () => console.log(`File converter API listening on http://localhost:${PORT}`));git add .
git commit -m "Use Python script for pdf2docx conversion"
git push