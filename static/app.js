import * as pdfjs from "./vendor/pdfjs/build/pdf.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/build/pdf.worker.mjs", import.meta.url).href;
const pdfjsAssets = new URL("./vendor/pdfjs/", import.meta.url);

const pdfInput = document.querySelector("#pdf-input");
const documentName = document.querySelector("#document-name");
const documentStatus = document.querySelector("#document-status");
const sourcePage = document.querySelector("#source-page");
const pdfPlaceholder = document.querySelector("#pdf-placeholder");
const pageNumberInput = document.querySelector("#page-number");
const pageCount = document.querySelector("#page-count");
const previousPageButton = document.querySelector("#previous-page");
const nextPageButton = document.querySelector("#next-page");
const pdfViewer = document.querySelector("#pdf-viewer");
const pageFit = document.querySelector("#page-fit");
const zoomOutButton = document.querySelector("#zoom-out");
const zoomInButton = document.querySelector("#zoom-in");
const zoomLevelOutput = document.querySelector("#zoom-level");
const translationContent = document.querySelector("#translation-content");
const wordWrapToggle = document.querySelector("#word-wrap-toggle");
const translationModeInputs = [...document.querySelectorAll('input[name="translation-mode"]')];
const translationPlaceholder = document.querySelector("#translation-placeholder");
const translationPageStage = document.querySelector("#translation-page-stage");
const translationPageContent = document.querySelector("#translation-page-content");
const translationPageLabel = document.querySelector("#translation-page-label");
const translationState = document.querySelector("#translation-state");
const enableLocalTranslatorButton = document.querySelector("#enable-local-translator");
const retryButton = document.querySelector("#retry-translation");
const translatorBrowser = /\bEdg\//.test(navigator.userAgent)
  ? "Edge"
  : /\bChrome\//.test(navigator.userAgent) ? "Chrome" : "";
const translatorApiName = translatorBrowser ? `${translatorBrowser} Translator API` : "Browser Translator API";
const translatorModelName = translatorBrowser
  ? `${translatorBrowser}'s local translation model`
  : "the local translation model";
enableLocalTranslatorButton.textContent = translatorBrowser
  ? `Enable ${translatorBrowser} translation`
  : "Enable local translation";
function updateTranslationWrap() {
  translationContent.classList.toggle("word-wrap-disabled", !wordWrapToggle.checked);
  const translatedText = translationPageContent.querySelector(".translated-page-text");
  if (!translatedText) return;
  if (wordWrapToggle.checked) {
    translatedText.style.width = `${translationContent.clientWidth}px`;
  } else {
    translatedText.style.removeProperty("width");
  }
}

updateTranslationWrap();
wordWrapToggle.addEventListener("change", updateTranslationWrap);

let activeDocument = null;
let pdfDocument = null;
let pageRequestId = 0;
let pageImageUrl = null;
let renderTask = null;
let currentPage = 1;
let zoomLevel = 1;
let translationRequestId = 0;
let localTranslator = null;
let localTranslatorPromise = null;
let localTranslatorError = null;
const translationCache = new Map();
const pageTextCache = new Map();
const synchronizedScrollPositions = new WeakMap();

function translatorAvailable() {
  return typeof self.Translator?.create === "function";
}

function synchronizePanelScroll(origin, target) {
  if (sourcePage.hidden || translationPageStage.hidden) return;
  const verticalRange = origin.scrollHeight - origin.clientHeight;
  const horizontalRange = origin.scrollWidth - origin.clientWidth;
  const top = verticalRange > 0 ? origin.scrollTop / verticalRange * (target.scrollHeight - target.clientHeight) : 0;
  const left = horizontalRange > 0 ? origin.scrollLeft / horizontalRange * (target.scrollWidth - target.clientWidth) : 0;
  if (Math.abs(target.scrollTop - top) < 1 && Math.abs(target.scrollLeft - left) < 1) return;
  target.scrollTo(left, top);
  synchronizedScrollPositions.set(target, { top: target.scrollTop, left: target.scrollLeft });
}

function handlePanelScroll(origin, target) {
  const expected = synchronizedScrollPositions.get(origin);
  synchronizedScrollPositions.delete(origin);
  if (expected && Math.abs(origin.scrollTop - expected.top) < 1 && Math.abs(origin.scrollLeft - expected.left) < 1) return;
  synchronizePanelScroll(origin, target);
}

function setTranslationState(state, text) {
  translationState.textContent = state;
  translationState.dataset.state = state.toLowerCase();
  translationPageLabel.textContent = text;
}

function setPageControlsEnabled(enabled) {
  pageNumberInput.disabled = !enabled;
  pageNumberInput.max = String(activeDocument?.page_count ?? 1);
  previousPageButton.disabled = !enabled || currentPage <= 1;
  nextPageButton.disabled = !enabled || currentPage >= (activeDocument?.page_count ?? 0);
}

function updatePageZoom() {
  const ready = Boolean(activeDocument && sourcePage.complete && sourcePage.naturalWidth && !sourcePage.hidden);
  pageFit.disabled = !ready;
  zoomOutButton.disabled = !ready || zoomLevel <= 0.25;
  zoomInButton.disabled = !ready || zoomLevel >= 4;
  if (!ready) return;

  sourcePage.style.width = "100%";
  const availableWidth = pdfViewer.clientWidth;
  if (pageFit.value === "width") zoomLevel = 1;
  if (pageFit.value === "page") {
    zoomLevel = Math.min(1, pdfViewer.clientHeight / (availableWidth * sourcePage.naturalHeight / sourcePage.naturalWidth));
  }
  sourcePage.style.width = `${availableWidth * zoomLevel}px`;
  if (!translationPageStage.hidden) {
    translationPageStage.style.width = "100%";
    const translationWidth = translationContent.clientWidth;
    const translationScale = pageFit.value === "page"
      ? Math.min(1, translationContent.clientHeight / (translationWidth * sourcePage.naturalHeight / sourcePage.naturalWidth))
      : zoomLevel;
    translationPageStage.style.width = `${translationWidth * translationScale}px`;
    updateTranslationWrap();
    synchronizePanelScroll(pdfViewer, translationContent);
  }
  zoomLevelOutput.value = `${Math.round(zoomLevel * 100)}%`;
  zoomOutButton.disabled = zoomLevel <= 0.25;
  zoomInButton.disabled = zoomLevel >= 4;
}

function changeZoom(direction) {
  pageFit.value = "custom";
  zoomLevel = Math.max(0.25, Math.min(4, Math.round((zoomLevel + direction * 0.25) * 100) / 100));
  updatePageZoom();
}

async function showPdfPage(pageNumber, requestId, pdf) {
  const page = await pdf.getPage(pageNumber);
  if (requestId !== pageRequestId) return;
  const size = page.getViewport({ scale: 1 });
  const scale = Math.min(
    2, 8192 / size.width, 8192 / size.height,
    Math.sqrt(16_000_000 / (size.width * size.height)),
  );
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const task = page.render({ canvasContext: canvas.getContext("2d"), viewport });
  renderTask = task;
  try {
    await task.promise;
  } finally {
    if (renderTask === task) renderTask = null;
  }
  if (requestId !== pageRequestId) return;
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  if (requestId !== pageRequestId) return;
  if (!blob) throw new Error("Could not display this PDF page.");
  const previousUrl = pageImageUrl;
  pageImageUrl = URL.createObjectURL(blob);
  sourcePage.src = pageImageUrl;
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  sourcePage.alt = `PDF page ${pageNumber}`;
  sourcePage.hidden = false;
  pdfPlaceholder.hidden = true;
  pdfViewer.scrollTo(0, 0);
  translationContent.scrollTo(0, 0);
  documentStatus.textContent = "";
}

async function extractPage(pdf, pageNumber) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const lines = [];
  let line = null;
  let textLength = 0;
  let endOfLine = false;

  for (const item of content.items) {
    if (!("str" in item)) continue;
    textLength += item.str.length;
    if (textLength > 50_000) throw new Error("This page contains too much text to process at once.");
    const matrix = pdfjs.Util.transform(viewport.transform, item.transform);
    const fontSize = Math.hypot(matrix[2], matrix[3]) || 10;
    const x = matrix[4];
    const y = matrix[5] - fontSize;
    const right = x + Math.abs(item.width * viewport.scale);
    if (endOfLine || !line || Math.abs(line.bbox[1] - y) > Math.max(2, fontSize * 0.5)) {
      line = { text: "", bbox: [x, y, right, y + fontSize], font_size: fontSize };
      lines.push(line);
    }
    line.text += item.str;
    line.bbox[0] = Math.min(line.bbox[0], x);
    line.bbox[1] = Math.min(line.bbox[1], y);
    line.bbox[2] = Math.max(line.bbox[2], right);
    line.bbox[3] = Math.max(line.bbox[3], y + fontSize);
    line.font_size = Math.max(line.font_size, fontSize);
    endOfLine = item.hasEOL;
  }

  const segments = lines.filter(item => item.text.trim());
  if (!segments.length) {
    throw new Error("This page has no embedded text. Scanned or image-only pages cannot be translated.");
  }
  let paragraph = 0;
  segments.forEach((segment, index) => {
    const previous = segments[index - 1];
    if (previous && (
      segment.bbox[1] - previous.bbox[3] > previous.font_size * 0.8
      || Math.abs(segment.bbox[0] - previous.bbox[0]) > previous.font_size * 2
      || segment.bbox[1] < previous.bbox[1]
    )) paragraph += 1;
    segment.paragraph_id = `paragraph:${paragraph}`;
  });
  return { segments, page_width: viewport.width, page_height: viewport.height };
}

function showTranslation(text) {
  translationPlaceholder.hidden = true;
  translationPageStage.hidden = true;
  translationContent.setAttribute("aria-busy", "false");
  let output = translationContent.querySelector(".translation-message");
  if (!output) {
    output = document.createElement("p");
    output.className = "translation-message";
    translationContent.append(output);
  }
  output.textContent = text;
}

function groupSegmentsIntoParagraphs(segments) {
  const groups = new Map();
  segments.forEach((segment, index) => {
    const paragraphId = segment.paragraph_id || `segment:${index}`;
    if (!groups.has(paragraphId)) groups.set(paragraphId, []);
    groups.get(paragraphId).push(segment);
  });

  return [...groups.values()].map(lines => {
    lines.sort((left, right) => left.bbox[1] - right.bbox[1] || left.bbox[0] - right.bbox[0]);
    const fontSizes = lines.map(line => line.font_size || 10).sort((left, right) => left - right);
    return {
      text: lines.map(line => line.text.trim()).filter(Boolean).join(" "),
      bbox: [
        Math.min(...lines.map(line => line.bbox[0])),
        Math.min(...lines.map(line => line.bbox[1])),
        Math.max(...lines.map(line => line.bbox[2])),
        Math.max(...lines.map(line => line.bbox[3])),
      ],
      font_size: fontSizes[Math.floor(fontSizes.length / 2)] || 10,
    };
  }).filter(paragraph => paragraph.text).sort((left, right) => {
    const verticalDifference = left.bbox[1] - right.bbox[1];
    return verticalDifference || left.bbox[0] - right.bbox[0];
  });
}

function getTranslationUnits(segments) {
  if (document.querySelector('input[name="translation-mode"]:checked')?.value === "line") {
    return [...segments]
      .sort((left, right) => left.bbox[1] - right.bbox[1] || left.bbox[0] - right.bbox[0])
      .map(segment => ({ ...segment, text: segment.text.trim() }))
      .filter(segment => segment.text);
  }
  return groupSegmentsIntoParagraphs(segments);
}

function showPositionedTranslation(units, pageWidth, pageHeight) {
  translationPlaceholder.hidden = true;
  translationContent.querySelector(".translation-message")?.remove();
  translationContent.setAttribute("aria-busy", "false");
  translationPageStage.style.aspectRatio = `${pageWidth} / ${pageHeight}`;
  translationPageContent.replaceChildren();

  const fontSizes = units.map(unit => unit.font_size || 10).sort((left, right) => left - right);
  const fontSize = fontSizes[Math.floor(fontSizes.length / 2)] || 10;
  const lineHeight = fontSize * 1.25;
  const spaceWidth = fontSize * 0.25;
  const outputLines = [];
  let previousBottom = 0;
  const lineMode = document.querySelector('input[name="translation-mode"]:checked')?.value === "line";

  for (const [index, unit] of units.entries()) {
    const [x0, y0, , y1] = unit.bbox;
    const column = Math.max(0, Math.round((x0 - 50) / spaceWidth));
    const blankLines = index === 0
      ? Math.round(y0 / lineHeight)
      : lineMode
        ? Math.max(0, Math.round((y0 - previousBottom) / lineHeight) - 1)
        : Math.max(1, Math.round((y0 - previousBottom) / lineHeight));
    outputLines.push(...Array(blankLines).fill(""));
    outputLines.push(" ".repeat(column) + String(unit.translated_text || "").replace(/\s+/g, " ").trim());
    previousBottom = y1;
  }

  const translatedText = document.createElement("pre");
  translatedText.className = "translated-page-text";
  translatedText.textContent = outputLines.join("\n");
  translatedText.style.setProperty("--font-ratio", `${fontSize / pageWidth}`);
  translationPageContent.append(translatedText);
  updateTranslationWrap();
  translationPageStage.hidden = false;
  updatePageZoom();
}

async function translateCurrentPage() {
  if (!activeDocument) return;
  const page = currentPage;
  const requestId = ++translationRequestId;
  retryButton.hidden = true;

  if (!localTranslator) {
    if (translatorAvailable()) {
      if (localTranslatorPromise) {
        showTranslation(`The browser is preparing ${translatorModelName}. Translation will start when it is ready.`);
        setTranslationState("PREPARING", "Loading Hindi → English model");
      } else if (localTranslatorError) {
        showTranslation(localTranslatorError);
        setTranslationState("UNAVAILABLE", "Local translator could not start");
      } else {
        showTranslation("Enable local translation to translate this page.");
        setTranslationState("NOT ENABLED", `Page ${page} · Hindi → English`);
      }
    } else {
      showTranslation("Use a supported desktop browser to translate locally.");
      setTranslationState("UNAVAILABLE", `${translatorApiName} is unavailable`);
    }
    return;
  }

  const mode = document.querySelector('input[name="translation-mode"]:checked')?.value || "paragraph";
  const cacheKey = `${activeDocument.id}:${page}:${mode}`;
  const cached = translationCache.get(cacheKey);
  if (cached) {
    showPositionedTranslation(cached.units, cached.page_width, cached.page_height);
    setTranslationState("CACHED", `Page ${page} · English`);
    return;
  }

  let translationTimeoutId;
  let timedOut = false;
  translationContent.setAttribute("aria-busy", "true");
  setTranslationState("TRANSLATING", `Page ${page} · English`);
  showTranslation("Translating this page…");
  translationContent.setAttribute("aria-busy", "true");

  try {
    const pdf = pdfDocument;
    let payload = pageTextCache.get(page);
    if (!payload) {
      payload = await extractPage(pdf, page);
      if (requestId !== translationRequestId || pdf !== pdfDocument) return;
      pageTextCache.set(page, payload);
      if (pageTextCache.size > 64) pageTextCache.delete(pageTextCache.keys().next().value);
    }
    if (requestId !== translationRequestId || page !== currentPage) return;
    if (!payload.segments?.length || !payload.page_width || !payload.page_height) {
      throw new Error("Text positions are unavailable for this page.");
    }
    setTranslationState("TRANSLATING", `Page ${page} · Hindi → English`);
    const translatedUnits = await Promise.race([
      (async () => {
        const results = [];
        for (const unit of getTranslationUnits(payload.segments)) {
          if (requestId !== translationRequestId || timedOut) return results;
          const translatedText = await localTranslator.translate(unit.text);
          results.push({ ...unit, translated_text: translatedText });
        }
        return results;
      })(),
      new Promise((_, reject) => {
        translationTimeoutId = window.setTimeout(() => {
          timedOut = true;
          const timeoutError = new Error("Page translation timed out. Retry this page.");
          timeoutError.name = "TimeoutError";
          reject(timeoutError);
        }, 45_000);
      }),
    ]);
    if (requestId !== translationRequestId || page !== currentPage) return;
    const result = {
      units: translatedUnits,
      page_width: payload.page_width,
      page_height: payload.page_height,
    };
    translationCache.set(cacheKey, result);
    if (translationCache.size > 64) translationCache.delete(translationCache.keys().next().value);
    showPositionedTranslation(result.units, result.page_width, result.page_height);
    setTranslationState("TRANSLATED", `Page ${page} · English`);
  } catch (error) {
    if (requestId !== translationRequestId || page !== currentPage) return;
    const message = error.message || "Translation failed. Retry this page.";
    showTranslation(message);
    setTranslationState("NEEDS ATTENTION", `Page ${page} · English`);
    retryButton.hidden = false;
  } finally {
    window.clearTimeout(translationTimeoutId);
    if (requestId === translationRequestId) {
      translationContent.setAttribute("aria-busy", "false");
    }
  }
}

async function enableLocalTranslator() {
  if (!translatorAvailable()) {
    setTranslationState("UNAVAILABLE", `${translatorApiName} is unavailable`);
    showTranslation("Use a supported desktop browser to translate locally.");
    enableLocalTranslatorButton.disabled = true;
    return;
  }

  if (localTranslator) {
    await translateCurrentPage();
    return;
  }

  enableLocalTranslatorButton.disabled = true;
  localTranslatorError = null;
  setTranslationState("PREPARING", "Loading Hindi → English model");
  showTranslation(`The browser may need to download ${translatorModelName}. This can take a little while…`);
  let timeoutId;
  try {
    if (!localTranslatorPromise) {
      localTranslatorPromise = Translator.create({
        sourceLanguage: "hi",
        targetLanguage: "en",
        monitor(monitor) {
          monitor.addEventListener("downloadprogress", (event) => {
            setTranslationState(
              "DOWNLOADING",
              `Hindi → English model · ${Math.round(event.loaded * 100)}%`,
            );
          });
        },
      });
    }
    timeoutId = window.setTimeout(() => {
      setTranslationState("PREPARING", "Browser is still preparing the model");
      showTranslation(`The browser is still preparing ${translatorModelName}. Translation will start when it is ready.`);
    }, 60_000);
    localTranslator = await localTranslatorPromise;
    window.clearTimeout(timeoutId);
    enableLocalTranslatorButton.hidden = true;
    setTranslationState("READY", `${translatorBrowser || "Local"} translation enabled`);
    await translateCurrentPage();
  } catch (error) {
    localTranslatorPromise = null;
    localTranslatorError = error.message || "The browser could not prepare the local translation model.";
    enableLocalTranslatorButton.disabled = false;
    setTranslationState("UNAVAILABLE", "Local translator could not start");
    showTranslation(localTranslatorError);
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function goToPage(page) {
  if (!activeDocument || !pdfDocument) return;
  const requestId = ++pageRequestId;
  renderTask?.cancel();
  currentPage = Math.max(1, Math.min(activeDocument.page_count, page));
  pageNumberInput.value = String(currentPage);
  setPageControlsEnabled(true);
  sourcePage.hidden = true;
  pdfPlaceholder.hidden = false;
  documentStatus.textContent = "Rendering PDF page…";
  const render = showPdfPage(currentPage, requestId, pdfDocument).catch(error => {
    if (requestId !== pageRequestId || error.name === "RenderingCancelledException") return;
    documentStatus.textContent = error.message || "Could not display this PDF page.";
  });
  await Promise.all([render, translateCurrentPage()]);
}

async function openPdf(file) {
  if (!file) return;
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    documentStatus.textContent = "Choose a PDF file.";
    return;
  }
  if (file.size > 25 * 1024 * 1024) {
    documentStatus.textContent = "PDFs may not exceed 25 MB.";
    return;
  }

  pdfInput.disabled = true;
  documentStatus.textContent = "Opening PDF…";
  try {
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      cMapUrl: new URL("cmaps/", pdfjsAssets).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("standard_fonts/", pdfjsAssets).href,
      wasmUrl: new URL("wasm/", pdfjsAssets).href,
      iccUrl: new URL("iccs/", pdfjsAssets).href,
    });
    const newPdf = await loadingTask.promise;
    if (newPdf.numPages < 1 || newPdf.numPages > 1000) {
      await newPdf.destroy();
      throw new Error("PDFs must contain between 1 and 1,000 pages.");
    }
    pageRequestId += 1;
    translationRequestId += 1;
    renderTask?.cancel();
    const previousPdf = pdfDocument;
    pdfDocument = newPdf;
    if (previousPdf) previousPdf.destroy().catch(error => console.error("Could not close the previous PDF:", error));
    translationCache.clear();
    pageTextCache.clear();
    activeDocument = { id: crypto.randomUUID(), name: file.name, page_count: newPdf.numPages };
    currentPage = 1;
    pageFit.value = "width";
    documentName.textContent = activeDocument.name;
    documentName.title = activeDocument.name;
    pageCount.textContent = String(activeDocument.page_count);
    setPageControlsEnabled(true);
    await goToPage(1);
  } catch (error) {
    documentStatus.textContent = error.name === "PasswordException"
      ? "Password-protected PDFs are not supported."
      : error.message || "Could not open this PDF.";
  } finally {
    pdfInput.disabled = false;
    pdfInput.value = "";
  }
}

pdfInput.addEventListener("click", () => {
  if (!localTranslator && !enableLocalTranslatorButton.disabled) enableLocalTranslator();
});
pdfInput.addEventListener("change", () => openPdf(pdfInput.files?.[0]));
previousPageButton.addEventListener("click", () => goToPage(currentPage - 1));
nextPageButton.addEventListener("click", () => goToPage(currentPage + 1));
document.addEventListener("keydown", (event) => {
  if (
    !activeDocument
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.target instanceof HTMLInputElement
    || event.target instanceof HTMLTextAreaElement
    || event.target instanceof HTMLSelectElement
    || (event.target instanceof HTMLElement && event.target.isContentEditable)
  ) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    goToPage(currentPage - 1);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    goToPage(currentPage + 1);
  }
});
pageNumberInput.addEventListener("change", () => goToPage(Number(pageNumberInput.value) || 1));
pageFit.addEventListener("change", () => {
  pdfViewer.scrollTo(0, 0);
  translationContent.scrollTo(0, 0);
  updatePageZoom();
});
zoomOutButton.addEventListener("click", () => changeZoom(-1));
zoomInButton.addEventListener("click", () => changeZoom(1));
sourcePage.addEventListener("load", updatePageZoom);
sourcePage.addEventListener("error", () => {
  pageFit.disabled = true;
  zoomOutButton.disabled = true;
  zoomInButton.disabled = true;
  documentStatus.textContent = "Could not display this PDF page. Try selecting the page again.";
});
pdfViewer.addEventListener("scroll", () => handlePanelScroll(pdfViewer, translationContent), { passive: true });
translationContent.addEventListener("scroll", () => handlePanelScroll(translationContent, pdfViewer), { passive: true });
const viewerResizeObserver = new ResizeObserver(updatePageZoom);
viewerResizeObserver.observe(pdfViewer);
viewerResizeObserver.observe(translationContent);
retryButton.addEventListener("click", translateCurrentPage);
enableLocalTranslatorButton.addEventListener("click", enableLocalTranslator);
translationModeInputs.forEach(input => {
  input.addEventListener("change", () => {
    if (input.checked && activeDocument) translateCurrentPage();
  });
});

setPageControlsEnabled(false);
if (!translatorAvailable()) {
  enableLocalTranslatorButton.disabled = true;
  setTranslationState("UNAVAILABLE", `${translatorApiName} is unavailable`);
}