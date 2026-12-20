const API = "";
const $ = id => document.getElementById(id);
let file = null, uploadId = null, chunkSize = 20*1024*1024, totalChunks = 0, nextChunk = 0;
let paused = false, uploading = false, selected = "pdf", jobId = null, startedAt = 0;
let conversionStartedAt = 0, conversionTimer = null;
const human = n => n >= 1024**3 ? (n/1024**3).toFixed(2)+" ГБ" : (n/1024**2).toFixed(2)+" МБ";
const ext = name => name.split(".").pop().toUpperCase();
const drop = $("drop"), picker = $("file");
async function init(){try{const c=await fetch(API+"/api/config").then(r=>r.json());chunkSize=c.chunkSize||chunkSize;}catch{}}
init();
picker.addEventListener("change", e => choose(e.target.files[0]));
["dragenter","dragover"].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.add("drag")}));
["dragleave","drop"].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.remove("drag")}));
drop.addEventListener("drop",e=>choose(e.dataTransfer.files[0]));
function choose(f){if(!f)return;file=f;uploadId=null;nextChunk=0;jobId=null;$("filename").textContent=f.name;$("filedetails").textContent=`${ext(f.name)} · ${human(f.size)}`;$("fileInfo").classList.remove("hidden");$("uploadBox").classList.remove("hidden");$("formatBox").classList.add("hidden");$("jobBox").classList.add("hidden");$("uploadStatus").textContent="Готовим загрузку";$("uploadBar").style.width="0%";$("uploadPercent").textContent="0%";$("convert").disabled=true;startUpload();}
$("remove").onclick=()=>{if(uploading)return;file=null;picker.value="";$("fileInfo").classList.add("hidden");$("uploadBox").classList.add("hidden");$("formatBox").classList.add("hidden");$("jobBox").classList.add("hidden");};
$("pause").onclick=()=>{paused=true;$("pause").classList.add("hidden");$("resume").classList.remove("hidden");$("uploadStatus").textContent="Загрузка приостановлена";};
$("resume").onclick=()=>{paused=false;$("resume").classList.add("hidden");$("pause").classList.remove("hidden");if(!uploading)sendChunks();};
async function startUpload(){
 if(uploading)return;uploading=true;paused=false;startedAt=Date.now();
 try{
  const s=await fetch(API+"/api/uploads",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({filename:file.name,size:file.size,mime:file.type})}).then(check);
  uploadId=s.uploadId;chunkSize=s.chunkSize;totalChunks=s.totalChunks;nextChunk=0;await sendChunks();
 }catch(e){$("uploadStatus").textContent="Ошибка: "+e.message;$("uploadDetail").textContent="Проверьте соединение и попробуйте выбрать файл снова.";}
 finally{uploading=false;}
}
async function sendChunks(){
 if(!uploadId||!file)return;
 const status=await fetch(`${API}/api/uploads/${uploadId}`).then(check);
 const done=new Set(status.received);nextChunk=0;while(done.has(nextChunk))nextChunk++;
 while(nextChunk<totalChunks&&!paused){
  const index=nextChunk, blob=file.slice(index*chunkSize,Math.min(file.size,(index+1)*chunkSize));
  let success=false,lastError;
  for(let attempt=0;attempt<4&&!success;attempt++){
   try{const fd=new FormData();fd.append("chunk",blob,"chunk.bin");await fetch(`${API}/api/uploads/${uploadId}/chunks/${index}`,{method:"PUT",body:fd}).then(check);success=true;}
   catch(e){lastError=e;await new Promise(r=>setTimeout(r,Math.min(1000*2**attempt,8000)));}
  }
  if(!success)throw lastError||new Error("Не удалось отправить часть файла");
  nextChunk++;const pct=Math.round(nextChunk/totalChunks*100),elapsed=(Date.now()-startedAt)/1000,rate=(nextChunk*chunkSize)/Math.max(elapsed,1),remaining=(file.size-Math.min(file.size,nextChunk*chunkSize))/Math.max(rate,1);
  $("uploadBar").style.width=pct+"%";$("uploadPercent").textContent=pct+"%";$("uploadStatus").textContent="Загрузка файла";$("uploadDetail").textContent=`Часть ${nextChunk} из ${totalChunks} · ${human(Math.min(file.size,nextChunk*chunkSize))} из ${human(file.size)}`;$("uploadEta").textContent=remaining>0?`Осталось ~${Math.ceil(remaining)} сек.`:"";
 }
 if(paused)return;
 $("uploadStatus").textContent="Сборка файла на сервере";$("uploadDetail").textContent="Проверка полученных частей…";
 await fetch(`${API}/api/uploads/${uploadId}/complete`,{method:"POST"}).then(check);
 $("uploadStatus").textContent="Загрузка завершена";$("uploadDetail").textContent="Файл готов к конвертации";$("formatBox").classList.remove("hidden");$("convert").disabled=false;updateCompat();
}
function formatElapsed(ms){
 const total=Math.floor(ms/1000), minutes=Math.floor(total/60), seconds=total%60;
 return `${String(minutes).padStart(2,"0")}:${String(seconds).padStart(2,"0")}`;
}
function updateConversionTimer(){
 if(conversionStartedAt)$("jobTimer").textContent=formatElapsed(Date.now()-conversionStartedAt);
}
function stopConversionTimer(){
 updateConversionTimer();conversionStartedAt=0;
 if(conversionTimer){clearInterval(conversionTimer);conversionTimer=null;}
}
function check(r){if(!r.ok)return r.json().then(x=>{throw new Error(x.error||r.statusText)});return r.json();}
document.querySelectorAll(".format").forEach(b=>b.onclick=()=>{document.querySelectorAll(".format").forEach(x=>x.classList.remove("selected"));b.classList.add("selected");selected=b.dataset.format;updateCompat();});
function updateCompat(){const e=file?.name.split(".").pop().toLowerCase();let t=selected==="pdf"?"Документ, текст или изображение → PDF.":selected==="docx"?"Документы и PDF → Microsoft Word (.docx). Поддерживаются DOC/DOCX/ODT/RTF/TXT и PDF с извлекаемым текстом.":selected==="jpg"?"Изображение → JPG; для PDF и документов создаётся JPG первой страницы.":"PDF, DOCX, TXT, изображения и PPT/PPTX → презентация PPTX.";if(selected==="docx"&&["png","jpg","jpeg","webp"].includes(e))t="Прямое преобразование изображения в редактируемый DOCX не поддерживается: нужен OCR.";if(selected==="docx"&&["ppt","pptx"].includes(e))t="Из презентации текст и таблицы будут перенесены в документ Microsoft Word (.docx); дизайн слайдов не сохраняется.";if(selected==="docx"&&e==="pdf")t="PDF → DOCX: расположение таблиц, колонок и изображений может измениться.";if(selected==="jpg"&&e==="pdf")t="В JPG будет преобразована только первая страница PDF.";if(selected==="pdf"&&e==="pdf")t="Файл PDF будет скопирован без повторного кодирования.";if(selected==="pptx"&&e==="pdf")t="Каждая страница PDF станет отдельным слайдом-картинкой (текст не будет редактируемым).";if(selected==="pptx"&&["png","jpg","jpeg","webp","bmp","tif","tiff"].includes(e))t="Изображение будет размещено на отдельном слайде.";if(selected==="pptx"&&["docx","txt","rtf"].includes(e))t="Текст документа будет распределён по простым слайдам; исходное оформление может измениться.";if(selected==="pptx"&&["ppt","pptx"].includes(e))t="PPTX будет подготовлен для скачивания; для PPT выполняется конвертация.";$("compat").textContent=t;}
$("convert").onclick=async()=>{if(!uploadId)return;stopConversionTimer();$("jobTimer").textContent="00:00";conversionStartedAt=Date.now();conversionTimer=setInterval(updateConversionTimer,250);$("formatBox").classList.add("hidden");$("jobBox").classList.remove("hidden");$("jobTitle").textContent="Файл добавлен в очередь";$("jobStage").textContent="Ожидание запуска";$("jobIcon").textContent="◌";try{const j=await fetch(API+"/api/jobs",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({uploadId,target:selected})}).then(check);jobId=j.jobId;poll();}catch(e){stopConversionTimer();$("jobTitle").textContent="Не удалось запустить";$("jobStage").textContent=e.message;}};
async function poll(){if(!jobId)return;try{const j=await fetch(`${API}/api/jobs/${jobId}`).then(check);$("jobTitle").textContent=j.status==="ready"?"Конвертация завершена":j.status==="error"?"Ошибка конвертации":j.status==="queued"?"Файл в очереди":"Идёт конвертация";$("jobStage").textContent=j.stage;$("jobPercent").textContent=j.progress+"%";$("jobBar").style.width=j.progress+"%";if(j.status==="ready"){stopConversionTimer();$("jobIcon").textContent="✓";$("download").href=j.result;$("download").classList.remove("hidden");return;}if(j.status==="error"){stopConversionTimer();$("jobIcon").textContent="!";$("warning").textContent=j.error;$("warning").classList.remove("hidden");return;}setTimeout(poll,1200);}catch(e){$("jobStage").textContent="Потеряна связь с сервером";setTimeout(poll,3000);}}
