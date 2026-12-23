// PLUNDER (§15.1): "Everything's for sale. Especially yours."

import type { FactionContent } from './content';

export const PLUNDER: FactionContent = {
  faction: 'plunder',
  patch: {
    traits: [
      {
        id: 'golden_hoard',
        name: 'Golden Hoard',
        desc: 'Cash and materials from every source ×1.75.',
        params: { incomePct: 175 },
      },
    ],
  },
};
