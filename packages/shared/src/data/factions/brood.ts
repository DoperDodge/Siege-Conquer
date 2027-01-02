// THE BROOD (§15.4). Its roster, creep and hives come with M5.

import type { FactionContent } from './content';

export const BROOD: FactionContent = {
  faction: 'brood',
  patch: {
    traits: [
      {
        id: 'feeding_frenzy',
        name: 'Feeding Frenzy',
        desc: 'Bounties for kills ×1.5.',
        params: { bountyPct: 150 },
      },
    ],
  },
};
