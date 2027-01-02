import { registerMap } from '../registry';
import { SANDBOX } from './sandbox';
import { SCRAPYARD_BOWL } from './scrapyard_bowl';

export const MAPS = [SCRAPYARD_BOWL];
export const ALL_MAPS = [SCRAPYARD_BOWL, SANDBOX];
for (const m of ALL_MAPS) registerMap(m);
