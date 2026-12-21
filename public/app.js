
const API = "";
const $ = id => document.getElementById(id);

let file = null;
let uploadId = null;
let chunkSize = 20 * 1024 * 1024;
let totalChunks = 0;
let nextChunk = 0;
let paused = false;
let uploading = false;
let selected = "pdf";
let jobId = null;
let startedAt = 0;
let conversionStartedAt = 0;
let conversionTimer = null;

const human = n => n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + " ГБ" : (n / 1024 ** 2).toFixed(2) + " МБ";
const ext = name => name.split(".").pop().toUpperCase();
const drop = $("drop");
const picker = $("file");

async function init() {
  try {
    const c = await fetch(API + "/api/config").then(r => r.json());
    chunkSize = c.chunkSize || chunkSize;
  } catch {}
}
init();

picker.addEventListener("change", e => choose(e.target.files[0]));
["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("drag"); }));
["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("drag"); }));
drop.addEventListener("drop", e => choose(e.dataTransfer.files[0]));

function choose(f) {
  if (!f) return;
  file = f;
  uploadId = null;
  nextChunk = 0;
  jobId = null;
  paused = false;
  $("warning").classList.add("hidden");
  $("download").classList.add("hidden");
  $("filename").textContent = f.name;
  $("filedetails").textContent = `${ext(f.name)} · ${human(f.size)}`;
  $("fileInfo").classList.remove("hidden");
  $("uploadBox").classList.remove("hidden");
  $("formatBox").classList.add("hidden");
  $("jobBox").classList.add("hidden");
  $("uploadStatus").textContent = "Готовим загрузку";
  $("uploadBar").style.width = "0%";
  $("uploadPercent").textContent = "0%";
  $("convert").disabled = true;
  startUpload();
}

$("remove").onclick = () => {
  if (uploading) return;
  file = null;
  uploadId = null;
  picker.value = "";
  $("fileInfo").classList.add("hidden");
  $("uploadBox").classList.add("hidden");
  $("formatBox").classList.add("hidden");
  $("jobBox").classList.add("hidden");
};

$("pause").onclick = () => {
  paused = true;
  $("pause").classList.add("hidden");
  $("resume").classList.remove("hidden");
  $("uploadStatus").textContent = "Загрузка приостановлена";
};

$("resume").onclick = () => {
  paused = false;
  $("resume").classList.add("hidden");
  $("pause").classList.remove("hidden");
  if (!uploading) {
    uploading = true;
    sendChunks()
      .catch(e => {
        $("uploadStatus").textContent = "Ошибка: " + e.message;
        $("uploadDetail").textContent = "Нажмите «Продолжить» или выберите файл заново.";
      })
      .finally(() => { uploading = false; });
  }
};

async function startUpload() {
  if (uploading) return;
  uploading = true;
  paused = false;
  startedAt = Date.now();
  try {
    const s = await fetch(API + "/api/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, size: file.size, mime: file.type })
    }).then(check);
    uploadId = s.uploadId;
    chunkSize = s.chunkSize;
    totalChunks = s.totalChunks;
    nextChunk = 0;
    await sendChunks();
  } catch (e) {
    $("uploadStatus").textContent = "Ошибка: " + e.message;
    $("uploadDetail").textContent = "Проверьте соединение и попробуйте выбрать файл снова.";
  } finally {
    uploading = false;
  }
}

async function sendChunks() {
  if (!uploadId || !file) return;
  const status = await fetch(`${API}/api/uploads/${uploadId}`).then(check);
  const done = new Set(status.received);
  nextChunk = 0;
  while (done.has(nextChunk)) nextChunk++;

  while (nextChunk < totalChunks && !paused) {
    const index = nextChunk;
    const blob = file.slice(index * chunkSize, Math.min(file.size, (index + 1) * chunkSize));
    let success = false;
    let lastError;
    for (let attempt = 0; attempt < 4 && !success; attempt++) {
      try {
        const fd = new FormData();
        fd.append("chunk", blob, "chunk.bin");
        await fetch(`${API}/api/uploads/${uploadId}/chunks/${index}`, { method: "PUT", body: fd }).then(check);
        success = true;
      } catch (e) {
        lastError = e;
        await new Promise(r => setTimeout(r, Math.min(1000 * 2 ** attempt, 8000)));
      }
    }
    if (!success) throw lastError || new Error("Не удалось отправить часть файла");
    nextChunk++;
    const pct = Math.round(nextChunk / totalChunks * 100);
    const elapsed = (Date.now() - startedAt) / 1000;
    const rate = (nextChunk * chunkSize) / Math.max(elapsed, 1);
    const remaining = (file.size - Math.min(file.size, nextChunk * chunkSize)) / Math.max(rate, 1);
    $("uploadBar").style.width = pct + "%";
    $("uploadPercent").textContent = pct + "%";
    $("uploadStatus").textContent = "Загрузка файла";
    $("uploadDetail").textContent = `Часть ${nextChunk} из ${totalChunks} · ${human(Math.min(file.size, nextChunk * chunkSize))} из ${human(file.size)}`;
    $("uploadEta").textContent = remaining > 0 ? `Осталось ~${Math.ceil(remaining)} сек.` : "";
  }
  if (paused) return;

  $("uploadStatus").textContent = "Сборка файла на сервере";
  $("uploadDetail").textContent = "Проверка полученных частей…";
  const completed = await fetch(`${API}/api/uploads/${uploadId}/complete`, { method: "POST" }).then(check);
  jobId = completed.jobId;
  $("uploadStatus").textContent = "Загрузка завершена";
  $("uploadDetail").textContent = "Файл готов к конвертации";
  $("formatBox").classList.remove("hidden");
  $("convert").disabled = false;
  updateCompat();
}

function formatElapsed(ms) {
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function updateConversionTimer() {
  if (conversionStartedAt) $("jobTimer").textContent = formatElapsed(Date.now() - conversionStartedAt);
}

function stopConversionTimer() {
  updateConversionTimer();
  conversionStartedAt = 0;
  if (conversionTimer) {
    clearInterval(conversionTimer);
    conversionTimer = null;
  }
}

async function check(r) {
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data.error || r.statusText);
  }
  return r.json();
}

document.querySelectorAll(".format").forEach(b => {
  b.onclick = () => {
    document.querySelectorAll(".format").forEach(x => x.classList.remove("selected"));
    b.classList.add("selected");
    selected = b.dataset.format;
    updateCompat();
  };
});

function updateCompat() {
  const e = file?.name.split(".").pop().toLowerCase();
  let t = selected === "pdf"
    ? "Документ, текст или изображение → PDF."
    : selected === "docx"
      ? "Документы и PDF → Microsoft Word (.docx)."
      : selected === "jpg"
        ? "Изображение → JPG; для PDF и документов создаётся JPG первой страницы."
        : "PDF, DOCX, TXT, изображения и PPT/PPTX → презентация PPTX.";
  if (selected === "docx" && ["png", "jpg", "jpeg", "webp"].includes(e)) t = "Прямое преобразование изображения в DOCX не поддерживается: нужен OCR.";
  if (selected === "docx" && ["ppt", "pptx"].includes(e)) t = "Текст презентации будет перенесён в DOCX; дизайн слайдов не сохраняется.";
  if (selected === "docx" && e === "pdf") t = "PDF → DOCX: расположение таблиц и колонок может измениться.";
  if (selected === "jpg" && e === "pdf") t = "В JPG будет преобразована только первая страница PDF.";
  if (selected === "pdf" && e === "pdf") t = "Файл PDF будет скопирован без повторного кодирования.";
  if (selected === "pptx" && e === "pdf") t = "Каждая страница PDF станет отдельным слайдом-картинкой.";
  $("compat").textContent = t;
}

$("convert").onclick = async () => {
  if (!uploadId) return;
  stopConversionTimer();
  $("warning").classList.add("hidden");
  $("download").classList.add("hidden");
  $("jobTimer").textContent = "00:00";
  conversionStartedAt = Date.now();
  conversionTimer = setInterval(updateConversionTimer, 250);
  $("formatBox").classList.add("hidden");
  $("jobBox").classList.remove("hidden");
  $("jobTitle").textContent = "Файл добавлен в очередь";
  $("jobStage").textContent = "Ожидание запуска";
  $("jobIcon").textContent = "◌";
  try {
    const j = await fetch(API + "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uploadId, target: selected })
    }).then(check);
    jobId = j.jobId;
    poll();
  } catch (e) {
    stopConversionTimer();
    $("jobTitle").textContent = "Не удалось запустить";
    $("jobStage").textContent = e.message;
  }
};

async function poll() {
  if (!jobId) return;
  try {
    const j = await fetch(`${API}/api/jobs/${jobId}`).then(check);
    $("jobTitle").textContent =
      j.status === "ready" ? "Конвертация завершена" :
      j.status === "error" ? "Ошибка конвертации" :
      j.status === "queued" ? "Файл в очереди" : "Идёт конвертация";
    $("jobStage").textContent = j.stage;
    $("jobPercent").textContent = j.progress + "%";
    $("jobBar").style.width = j.progress + "%";
    if (j.status === "ready") {
      stopConversionTimer();
      $("jobIcon").textContent = "✓";
      $("download").href = j.result;
      $("download").classList.remove("hidden");
      return;
    }
    if (j.status === "error") {
      stopConversionTimer();
      $("jobIcon").textContent = "!";
      $("warning").textContent = j.error;
      $("warning").classList.remove("hidden");
      return;
    }
    setTimeout(poll, 1200);
  } catch {
    $("jobStage").textContent = "Потеряна связь с сервером";
    setTimeout(poll, 3000);
  }
}