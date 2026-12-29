import { describe, expect, test } from 'vitest';
import { DownloadInput, groupFiles, guessFolder, ModelFolder, modelName, RemoteFile, splitPart } from '../src/index.ts';

test('split files are recognised', () => {
  expect(splitPart('text/Big-Q4-00002-of-00003.gguf')).toEqual({ whole: 'text/Big-Q4.gguf', part: 2, of: 3 });
  expect(splitPart('text/tiny.gguf')).toEqual({ whole: 'text/tiny.gguf', part: 1, of: 1 });
  expect(modelName('text/Big-Q4-00001-of-00003.gguf')).toBe('Big-Q4');
});

test('parts belong together, and an incomplete set is no model', () => {
  const files = ['b-00002-of-00002.gguf', 'a.gguf', 'b-00001-of-00002.gguf', 'c-00001-of-00003.gguf'];
  expect(groupFiles(files.map((path) => ({ path }))).map((g) => [g.path, g.files.length])).toEqual([
    ['b-00001-of-00002.gguf', 2],
    ['a.gguf', 1],
  ]);
});

test.each([
  ['Llama-3-8B-Q4_K_M.gguf', 'text'],
  ['mmproj-model-f16.gguf', 'mmproj'],
  ['flux1-dev-Q8_0.gguf', 'diffusion_models'],
  ['ae.safetensors', 'vae'],
  ['split_files/vae/wan_2.1_vae.safetensors', 'vae'],
  ['t5xxl_fp16.safetensors', 'text_encoders'],
  ['umt5_xxl_fp8.safetensors', 'text_encoders'],
  ['my-style-lora.safetensors', 'loras'],
  ['4x-UltraSharp_esrgan.pth', 'upscale_models'],
  ['sd_xl_base_1.0.safetensors', 'checkpoints'],
])('%s goes to %s', (path, folder) => expect(guessFolder(path)).toBe(folder));

describe('names never leave the folder or a command line', () => {
  test.each(['..', '../x', 'a/../b', '/etc', 'a//b', '.hidden', 'a\\b', "it's", 'a\nb', 'end.', ''])('folder %j', (f) =>
    expect(ModelFolder.safeParse(f).success).toBe(false),
  );
  test.each(['../x.gguf', 'a/b.gguf', '.x.gguf', "a'b.gguf", 'a$(x).gguf', 'a.exe', '-rf.gguf'])('file %j', (name) =>
    expect(RemoteFile.safeParse({ url: 'https://x.test/a', name }).success).toBe(false),
  );
  test('ordinary names pass', () => {
    const files = [{ url: 'https://x.test/a', name: 'Größe 7B (Q4).gguf' }];
    expect(DownloadInput.safeParse({ folder: 'loras/my style', files }).success).toBe(true);
    expect(RemoteFile.safeParse({ url: 'file:///etc/passwd', name: 'a.gguf' }).success).toBe(false);
  });
});
