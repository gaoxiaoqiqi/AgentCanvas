// Turns files from the computer into nodes. Everything stays in the browser.
import type { Image as Picture, StoredFile } from "./types.ts";

export type Content = { type: "image"; title: string; data: Picture } | { type: "file"; title: string; data: StoredFile };

const WIDEST = 640;
const LARGEST = 200 * 1024;
const TEXT = /\.(txt|md|csv|tsv|log|json|ya?ml|xml|html?|css|[jt]sx?|py|sql)$/i;

/** A picture becomes a small picture; what the browser cannot show as one is a file. */
export async function contentOf(file: File): Promise<Content> {
  if (file.type.startsWith("image/")) {
    const data = await shrink(file).catch(() => undefined);
    if (data) return { type: "image", title: file.name.replace(/\.[^.]+$/, "") || "图片", data };
  }
  return { type: "file", title: "文件", data: await stored(file) };
}

/** The content comes along if it is small enough; otherwise only name and size. */
export async function stored(file: File): Promise<StoredFile> {
  const kind = TEXT.test(file.name) && !file.type.startsWith("text/") ? "text/plain" : file.type;
  const about = { name: file.name, size: file.size, kind };
  return file.size > LARGEST ? about : { ...about, content: await dataUrl(new Blob([file], { type: kind || "application/octet-stream" })) };
}

export async function shrink(file: File): Promise<Picture> {
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const [wide, high] = [image.naturalWidth || WIDEST, image.naturalHeight || WIDEST];
    const scale = Math.min(1, WIDEST / Math.max(wide, high));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(wide * scale));
    canvas.height = Math.max(1, Math.round(high * scale));
    const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
    pen.fillStyle = "#fff"; // JPEG has no transparency
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { src: canvas.toDataURL("image/jpeg", 0.85), ratio: Math.round((canvas.height / canvas.width) * 1000) / 1000 };
  } finally {
    URL.revokeObjectURL(address);
  }
}

const dataUrl = (blob: Blob) => new Promise<string>((done, failed) => {
  const reader = new FileReader();
  reader.onload = () => done(reader.result as string);
  reader.onerror = () => failed(reader.error);
  reader.readAsDataURL(blob);
});
