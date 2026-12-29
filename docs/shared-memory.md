# Preparing a machine with shared memory

For machines with a AMD APUprocessor. CPU and GPU share one memory here. The steps follow the documentation of AMD.

## 1. BIOS

Set the fixed graphics memory (called UMA frame buffer or dedicated VRAM) to its smallest value, such as 0.5 GB. The GPU takes what it needs from the shared memory. A large fixed part would be lost to everything else.

## 2. System

Install Ubuntu Server 26.04 LTS. During the installation:

- select the OpenSSH server
- do not select the Docker snap
- check that the main volume uses the whole disk, because Ubuntu often leaves a part unused with LVM

Then update it and install Docker from [Docker's own repository](https://docs.docker.com/engine/install/ubuntu/).

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y pipx curl git
sudo reboot
```

## 3. Shared memory for the GPU

Linux lets the GPU use about half of the memory by default. On a machine with 128 GB, 110 GB leave enough for the system.

```bash
pipx ensurepath && exec $SHELL -l
pipx install amd-debug-tools
amd-ttm              # shows the current value
amd-ttm --set 110
sudo reboot
```

Check the result:

```bash
amd-ttm
ls -l /dev/dri /dev/kfd
grep . /sys/class/drm/card*/device/mem_info_gtt_total
```

## 4. Podkiln

Continue with the [installation](install.md). The overview shows the memory that pods can use, minus the reserve from the settings.

The included templates start KoboldCpp with Vulkan and ComfyUI with ROCm. If ComfyUI does not find the GPU, open the log of the pod. 
