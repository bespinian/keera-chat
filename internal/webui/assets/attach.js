// Attachments: reading files into the composer's tray, packing them into a
// message, and showing them.
//
// The tray holds images as { name, url }, PDFs as { name, pdf, text, pages }
// and text files as { name, text }. A PDF has pages only if the chosen model
// or agent read images when it was attached. A sent message keeps PDF pages
// among its images, plus { name, at, pages } in pdfs, where at is the first
// page's index. A PDF sent as text is one of its files.

import { imageTypes, maxImages, maxFiles, maxFileBytes } from "./store.js";
import { h, icon, icons, imageButton, toast, count } from "./ui.js";

// Providers scale larger images down anyway, and each image is resent with
// every later message.
const maxImageSide = 2048;

/** attachFiles reads files into attached for model, the chosen model or
 *  agent's { name, vision }. What it cannot take, it says why. */
export async function attachFiles(attached, files, model) {
  for (const file of files) {
    try {
      attached.push(await attachment(file, attached, model));
    } catch (err) {
      toast(err.message, "bad");
    }
  }
}

async function attachment(file, attached, model) {
  const room = maxImages - attached.flatMap(imagesOf).length;
  if (imageTypes.includes(file.type)) return imageFile(file, model, room);
  // PDFs count as files too, since each keeps its text.
  if (attached.filter((a) => a.text != null).length >= maxFiles) {
    throw new Error(`A message can carry at most ${maxFiles} files.`);
  }
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return pdfFile(file, model, room);
  return textFile(file);
}

async function imageFile(file, model, room) {
  if (!model.vision) throw new Error(`${model.name} reads text only, so it cannot see ${file.name}.`);
  if (!room) throw new Error(`A message can carry at most ${maxImages} images.`);
  try {
    return { name: file.name, url: await readImage(file) };
  } catch {
    throw new Error(`${file.name} could not be read as an image.`);
  }
}

/** pdfFile sends a model that reads images the pages, which keep tables,
 *  figures and scans. Any other gets the text. */
async function pdfFile(file, model, room) {
  if (model.vision && !room) {
    throw new Error(`A message can carry at most ${maxImages} images, and each page of a PDF is one.`);
  }
  let doc;
  try {
    doc = await readPDF(file, model.vision ? room : 0);
  } catch (err) {
    throw new Error(
      err?.name === "PasswordException"
        ? `${file.name} is protected by a password. Remove it and attach the PDF again.`
        : `${file.name} could not be read as a PDF.`,
    );
  }
  if (!model.vision && !doc.text.trim()) {
    throw new Error(`${file.name} has no text, perhaps because it is scanned. It needs a model that reads images.`);
  }
  const fit = model.vision ? doc.pages.length : doc.read;
  if (doc.total > fit) {
    const first = fit === 1 ? "first page" : `first ${fit} pages`;
    toast(`Only the ${first} of ${file.name} fit in this message.`, "bad");
  }
  return { name: file.name, pdf: true, text: doc.text, pages: model.vision ? doc.pages : null };
}

async function textFile(file) {
  if (file.size > maxFileBytes) throw new Error(`${file.name} is larger than ${maxFileBytes >> 10} KB.`);
  try {
    return { name: file.name, text: await readText(file) };
  } catch {
    throw new Error(`${file.name} is not an image, a PDF or a text file.`);
  }
}

/** pack turns the tray into a message's { images, pdfs, files } for model.
 *  It throws if model cannot read what is attached, since the model may
 *  have changed since. */
export function pack(attached, model) {
  if (!model.vision && attached.some((a) => a.url)) {
    throw new Error(`${model.name} reads text only. Remove the images to send.`);
  }
  const blank = attached.find((a) => a.pdf && !(model.vision && a.pages) && !a.text.trim());
  if (blank) {
    throw new Error(`${blank.name} has no text, perhaps because it is scanned. Attach it again to send its pages.`);
  }
  const images = [];
  const pdfs = [];
  const files = [];
  for (const a of attached) {
    if (a.pdf && model.vision && a.pages) {
      pdfs.push({ name: a.name, at: images.length, pages: a.pages.length });
      images.push(...a.pages);
    } else if (a.url) {
      images.push(a.url);
    } else {
      files.push({ name: a.name, text: a.text });
    }
  }
  return { images, pdfs, files };
}

/** imagesOf returns an attachment's images. A PDF sends its pages. */
function imagesOf(a) {
  return a.pages || (a.url ? [a.url] : []);
}

/* -------------------------------------------------------------- reading */

async function readImage(file) {
  // Also checks that the file is an image.
  const bitmap = await createImageBitmap(file);
  const scale = maxImageSide / Math.max(bitmap.width, bitmap.height);
  // Keep GIFs as they are. Redrawing drops the animation.
  if (scale >= 1 || file.type === "image/gif") {
    bitmap.close();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  const canvas = h("canvas", {
    width: Math.round(bitmap.width * scale),
    height: Math.round(bitmap.height * scale),
  });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL(file.type, 0.9);
}

/** readPDF reads a PDF's text, and renders its first pages as images, as
 *  many as room. Models here read images or text, not PDFs. read counts the
 *  pages whose text fits in maxFileBytes. pdf.js is large, so it loads only
 *  when needed. */
async function readPDF(file, room) {
  const pdfjs = await import("./vendor/pdfjs/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdfjs/pdf.worker.min.mjs";
  const task = pdfjs.getDocument({ data: await file.arrayBuffer() });
  try {
    const doc = await task.promise;
    const { text, read } = await pdfText(doc);
    const pages = [];
    for (let n = 1; n <= Math.min(doc.numPages, room); n++) {
      const page = await doc.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: maxImageSide / Math.max(size.width, size.height) });
      const canvas = h("canvas", { width: Math.floor(viewport.width), height: Math.floor(viewport.height) });
      await page.render({ canvas, viewport }).promise;
      // JPEG, since PNG is several times larger and each image is resent with
      // every later message.
      pages.push(canvas.toDataURL("image/jpeg", 0.85));
      page.cleanup();
    }
    return { text, pages, read, total: doc.numPages };
  } finally {
    task.destroy();
  }
}

/** pdfText joins a PDF's pages' text, each under its page number, while it
 *  fits in maxFileBytes. A scan has none. */
async function pdfText(doc) {
  const encoder = new TextEncoder();
  let text = "";
  let any = false;
  let read = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    page.cleanup();
    const body = content.items
      .map((item) => (item.str || "") + (item.hasEOL ? "\n" : ""))
      .join("")
      .trim();
    const next = `${text}${text ? "\n\n" : ""}[Page ${n}]\n${body}`;
    if (encoder.encode(next).length > maxFileBytes) break;
    text = next;
    any ||= !!body;
    read = n;
  }
  return { text: any ? text : "", read };
}

/** readText reads a UTF-8 text file and rejects anything else. */
async function readText(file) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  if (text.includes("\0")) throw new Error("binary");
  return text;
}

/* -------------------------------------------------------------- showing */

/** bubbleImages shows each PDF as a stack. Other images share one viewer. */
export function bubbleImages(m) {
  const parts = regroup(m.images, m.pdfs);
  const plain = parts.filter((a) => !a.pages).map((a) => a.url);
  let n = 0;
  return h(
    "div",
    { class: "bubble-images" },
    parts.map((a) => (a.pages ? pdfThumb(a.name, a.pages) : imageButton(a.url, "", { gallery: plain, at: n++ }))),
  );
}

/** regroup splits a message's images: PDFs as { name, pages }, other
 *  images as { name, url }. */
function regroup(images = [], pdfs = []) {
  const out = [];
  for (let n = 0; n < images.length;) {
    const pdf = pdfs.find((p) => p.at === n && p.pages > 0);
    const pages = pdf ? images.slice(n, n + pdf.pages) : null;
    out.push(pdf ? { name: pdf.name, pages } : { name: `image ${n + 1}`, url: images[n] });
    n += pages ? pages.length : 1;
  }
  return out;
}

/** pdfThumb shows a PDF's first page, stacked with a page count. */
export function pdfThumb(name, pages) {
  const many = pages.length > 1;
  return h(
    "span",
    { class: "pdf-stack" + (many ? " is-stack" : ""), title: `${name}, ${count(pages.length, "page")}` },
    imageButton(pages[0], name, { gallery: pages }),
    many ? h("span", { class: "pdf-count", "aria-hidden": "true" }, `${pages.length} pages`) : null,
  );
}

export function fileChip(name) {
  return h("span", { class: "file-chip" }, icon(icons.file), h("span", { class: "file-chip-name" }, name));
}
