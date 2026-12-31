import type { AdapterName } from '@podkiln/shared';
import { comfyui } from './comfyui.ts';
import { generic } from './generic.ts';
import { koboldcpp } from './koboldcpp.ts';
import type { Adapter } from './types.ts';

export { type Adapter, answers } from './types.ts';
export const adapters: Record<AdapterName, Adapter> & { koboldcpp: Adapter; comfyui: Adapter; generic: Adapter } = {
  generic,
  koboldcpp,
  comfyui,
};
