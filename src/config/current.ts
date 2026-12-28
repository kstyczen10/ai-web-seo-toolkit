import { resolveBuildSettings } from './build-settings.ts';

export const settings = resolveBuildSettings(process.env);
