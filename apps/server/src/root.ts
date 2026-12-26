import path from 'node:path';

/**
 * The top folder of the project. The only place that depends on where a source file sits, so a
 * bundle works too as long as it is written to this same folder of its own copy.
 */
const ROOT = path.resolve(import.meta.dirname, '../../..');

export const fromRoot = (file: string): string => path.join(ROOT, file);
