import { TemplateSpec } from '@podkiln/shared';

export type Builtin = { key: string; name: string; tested: boolean; spec: TemplateSpec };

/**
 * Settings, own nodes, their Python packages and results live in /data and
 * survive a new image. The extra environment sees the packages of the image,
 * so nodes add to its PyTorch instead of replacing it.
 */
const COMFYUI_START = `set -e
mkdir -p /data/custom_nodes /data/input /data/output /data/user
cp -rn /opt/ComfyUI/custom_nodes/. /data/custom_nodes/ || true
version=$(python -c 'import sys; print("%d.%d" % sys.version_info[:2])')
packages=$(python -c 'import sysconfig; print(sysconfig.get_path("purelib"))')
own=/data/python/$version
[ -x "$own/bin/python" ] || python -m venv "$own"
echo "$packages" > "$own/lib/python$version/site-packages/image.pth"
. "$own/bin/activate"
cd /opt/ComfyUI
exec python main.py --listen 0.0.0.0 --port 8188 --base-directory /data $COMFYUI_ARGS`;

/** `tested` becomes true only after a run on real hardware. */
export const builtins: Builtin[] = [
  {
    key: 'koboldcpp-vulkan',
    name: 'KoboldCpp (Vulkan)',
    tested: false,
    spec: TemplateSpec.parse({
      image: 'koboldai/koboldcpp:latest@sha256:ab92177b93b1f83029e1dac0a6991cd9eb4453ebc621fd6e47518b14229a4eb9',
      icon: 'message',
      description:
        'Text and images over the KoboldCpp API. Pick models, or put a download address into KCPP_MODEL and set the memory by hand.',
      gpu: 'amd-vulkan',
      adapter: 'koboldcpp',
      modelRoles: ['text', 'image', 'vae', 'mmproj'],
      ports: [{ container: 5001, web: true }],
      env: [
        // Without this the image opens a public tunnel to the internet.
        { name: 'KCPP_DONT_TUNNEL', kind: 'plain', value: 'true' },
        // Keeps the downloaded program instead of fetching it on every start.
        { name: 'KCPP_DONT_UPDATE', kind: 'plain', value: 'true' },
        { name: 'KCPP_MODEL', kind: 'plain', value: '' },
        { name: 'KCPP_IMGMODEL', kind: 'plain', value: '' },
        {
          name: 'KCPP_ARGS',
          kind: 'placeholder',
          value: [
            '--usevulkan --gpulayers 999 --contextsize 8192',
            "{{#model.text}} --model '{{model.text.path}}'{{/model.text}}",
            "{{#model.image}} --sdmodel '{{model.image.path}}'{{/model.image}}",
            "{{#model.vae}} --sdvae '{{model.vae.path}}'{{/model.vae}}",
            "{{#model.mmproj}} --mmproj '{{model.mmproj.path}}'{{/model.mmproj}}",
          ].join(''),
        },
      ],
      volumes: [
        { host: 'models', container: '/models', readOnly: true },
        { host: 'koboldcpp', container: '/workspace' },
      ],
      memoryMB: 4096,
      startTimeoutSec: 1800,
    }),
  },
  {
    key: 'comfyui-rocm',
    name: 'ComfyUI (ROCm)',
    tested: false,
    spec: TemplateSpec.parse({
      image:
        'example/comfyui-rocm:latest@sha256:384aa1fecef6a841832e0d5552949977330308d8c25e212a94f5e8dfcc061cae',
      icon: 'image',
      description: 'ComfyUI with PyTorch for AMD APU. Own nodes and their Python packages are kept.',
      gpu: 'amd-rocm',
      adapter: 'comfyui',
      ports: [{ container: 8188, web: true }],
      command: ['bash', '-lc', COMFYUI_START],
      env: [
        {
          name: 'COMFYUI_ARGS',
          kind: 'plain',
          value: '--disable-mmap --gpu-only --disable-smart-memory --cache-none --bf16-vae',
        },
      ],
      volumes: [
        { host: 'comfyui', container: '/data' },
        { host: 'models', container: '/data/models' },
      ],
      memoryMB: 40_000,
      startTimeoutSec: 900,
    }),
  },
  {
    key: 'blank',
    name: 'Blank',
    tested: false,
    spec: TemplateSpec.parse({
      image: 'nginx:stable-alpine',
      icon: 'box',
      description: 'A starting point for your own template. Replace the image and the port.',
      ports: [{ container: 80, web: true }],
      memoryMB: 64,
      startTimeoutSec: 120,
    }),
  },
];
