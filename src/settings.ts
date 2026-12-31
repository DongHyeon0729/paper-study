// What the reader set up: who they are and where their PDFs are.
import { mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readJson, writeJson } from "./json-file.ts";
import { mergeSettings, READER_LIMIT, type Reader, type Settings, type SettingsChange } from "./model.ts";

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";
const isText = (value: unknown): value is string => typeof value === "string" && value.length <= READER_LIMIT;
const isFolder = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && isAbsolute(value));
const nobody: Reader = { field: "", knows: "", learning: "" };

/** Any part of the settings, and nothing else. */
export function isSettingsChange(value: unknown): value is SettingsChange {
  return isObject(value) && Object.entries(value).every(([key, part]) =>
    key === "folder" ? isFolder(part)
    : key === "reader" && isObject(part) && Object.entries(part).every(([name, text]) => Object.hasOwn(nobody, name) && isText(text)));
}

export function createSettings(dataDir: string) {
  const file = join(dataDir, "settings.json");

  /** A part that is missing or cannot be understood reads as empty and does not spoil the others. */
  function read(): Settings {
    let stored: unknown;
    try {
      stored = readJson<unknown>(file);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const { reader, folder } = isObject(stored) ? stored : {};
    const text = (name: keyof Reader) => isObject(reader) && isText(reader[name]) ? reader[name] : "";
    return {
      reader: { field: text("field"), knows: text("knows"), learning: text("learning") },
      folder: isFolder(folder) ? folder : null,
    };
  }

  function save(change: SettingsChange): Settings {
    const { reader, folder } = mergeSettings(read(), change);
    const next = {
      reader: { field: reader.field.trim(), knows: reader.knows.trim(), learning: reader.learning.trim() },
      folder,
    };
    mkdirSync(dataDir, { recursive: true });
    writeJson(file, next);
    return next;
  }

  return { read, save };
}
