import type { Env } from './result';

const gpuName = (): string | null => {
  try {
    const gl = document.createElement('canvas').getContext('webgl2') ?? document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl ? String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : null;
  } catch { return null; }
};

/** Names of rasterisers that run on the CPU. */
export const isSoftwareGpu = (name: string | null): boolean => !!name && /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);

/** Machine facts that change how PAR performs; nothing that names a person or a file. */
export const collectEnv = (): Env => {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const gpu = gpuName();
  return { userAgent: nav.userAgent, cores: nav.hardwareConcurrency || null, memoryGB: nav.deviceMemory ?? null, dpr: Math.round((devicePixelRatio || 1) * 100) / 100, gpu, softwareGpu: isSoftwareGpu(gpu) };
};
