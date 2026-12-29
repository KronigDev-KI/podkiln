import { z } from 'zod';

/** Folders ComfyUI looks into, plus two for KoboldCpp. */
export const MODEL_FOLDERS = [
  'text',
  'mmproj',
  'checkpoints',
  'diffusion_models',
  'text_encoders',
  'vae',
  'loras',
  'controlnet',
  'clip_vision',
  'upscale_models',
  'embeddings',
] as const;

const FILE = /\.(gguf|safetensors|sft|ckpt|pt|pth|bin|onnx)$/i;
export const isModelFile = (path: string) => FILE.test(path);

const PART = /-(\d{5})-of-(\d{5})(\.\w+)$/;
/** Name of all parts together, the number of this part and how many there are. */
export function splitPart(path: string): { whole: string; part: number; of: number } {
  const [found, part, of, ext] = PART.exec(path) ?? [];
  if (!found) return { whole: path, part: 1, of: 1 };
  return { whole: path.slice(0, -found.length) + ext, part: Number(part), of: Number(of) };
}

/** Puts split files together. Sets with a missing part are left out: they cannot be loaded. */
export function groupFiles<T extends { path: string }>(files: T[]): { path: string; files: T[] }[] {
  const sets = new Map<string, { of: number; files: T[] }>();
  for (const file of files) {
    const { whole, of } = splitPart(file.path);
    const key = `${of} ${whole}`;
    const set = sets.get(key) ?? { of, files: [] };
    set.files.push(file);
    sets.set(key, set);
  }
  return [...sets.values()]
    .filter((s) => s.files.length === s.of)
    .map((s) => {
      const sorted = s.files.sort((a, b) => a.path.localeCompare(b.path));
      return { path: sorted[0]?.path ?? '', files: sorted };
    });
}

/** `folder/Tiny-Q4-00001-of-00002.gguf` is called `Tiny-Q4`. */
export const modelName = (path: string) =>
  (splitPart(path).whole.split('/').at(-1) ?? path).replace(/\.[^.]+$/, '').slice(0, 200);

/** A first guess from the file name. The person can always choose another folder. */
export function guessFolder(path: string): (typeof MODEL_FOLDERS)[number] {
  const text = path.toLowerCase();
  const has = (words: RegExp) => words.test(text);
  if (has(/mmproj/)) return 'mmproj';
  if (has(/clip.?vision/)) return 'clip_vision';
  if (has(/lora|lycoris/)) return 'loras';
  if (has(/control.?net/)) return 'controlnet';
  if (has(/upscal|esrgan/)) return 'upscale_models';
  if (has(/(^|[/_.-])(vae|ae)([/_.-]|$)/)) return 'vae';
  if (has(/text.?encoder|(^|[/_.-])(u?mt5|t5|t5xxl|clip)([/_.-]|$)/)) return 'text_encoders';
  if (has(/diffusion.?model|transformer|unet|(^|[/_.-])(flux|wan|qwen.?image|z.?image|hunyuan|ltx|chroma)/))
    return 'diffusion_models';
  return text.endsWith('.gguf') ? 'text' : 'checkpoints';
}

/** Letters of any language, digits and a few signs. No quotes: names end up in command lines. */
const PIECE = /^[\p{L}\p{N}_][\p{L}\p{N} ._+()=@-]*$/u;
export const isSafePiece = (piece: string) => PIECE.test(piece) && !/[. ]$/.test(piece) && piece.length <= 200;

export const ModelFolder = z
  .string()
  .max(300)
  .refine((path) => path.split('/').every(isSafePiece), 'is not a folder below the models folder');

export const RemoteFile = z.strictObject({
  url: z
    .url({ protocol: /^https?$/ })
    .max(4000)
    .describe('Direct address of the file')
    .meta({ examples: ['https://example.com/Ember-24B-Q5_K_M.gguf'] }),
  name: z
    .string()
    .refine((name) => isSafePiece(name) && isModelFile(name), 'is not the name of a model file')
    .describe('File name on the server')
    .meta({ examples: ['Ember-24B-Q5_K_M.gguf'] }),
  sizeBytes: z.number().int().min(0).nullable().default(null).describe('Size, if known'),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
    .default(null)
    .describe('Checksum to verify, if known'),
});
export type RemoteFile = z.infer<typeof RemoteFile>;

/** One model at the other end, with everything needed to order it. */
export type RemoteModel = { name: string; folder: string; sizeBytes: number | null; files: RemoteFile[] };

export const DownloadInput = z.strictObject({
  folder: ModelFolder.describe('Folder below the models folder').meta({ examples: ['text'] }),
  files: z.array(RemoteFile).min(1).max(200).describe('One model with all its parts'),
});
export type DownloadInput = z.infer<typeof DownloadInput>;

export type DownloadState = 'queued' | 'running' | 'checking' | 'failed';
