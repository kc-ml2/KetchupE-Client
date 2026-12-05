export const SUPPORTED_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".hwp",
  ".hwpx",
  ".hml",
  ".pdf",
  ".docx",
  ".xlsx",
  ".xls",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);
/** Indexes the app keeps for itself (MARU downloads, files uploaded as one draft's reference); never listed as the person's collections. */
export const isHiddenCollection = (name: string): boolean => name.startsWith("maru_") || name.startsWith("upload_");
export const SKIP_NAMES = new Set([".git", "node_modules", "__pycache__", ".DS_Store", "Thumbs.db", "desktop.ini", ".Trash", "$RECYCLE.BIN"]);
