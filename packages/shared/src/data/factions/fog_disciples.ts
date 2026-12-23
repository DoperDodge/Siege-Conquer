// FOG DISCIPLES (§15.2): "What you cannot see, you cannot fight."

import type { FactionContent } from './content';

export const FOG_DISCIPLES: FactionContent = {
  faction: 'fog_disciples',
  patch: {
    traits: [
      {
        id: 'lost_in_the_mist',
        name: 'Lost in the Mist',
        desc: 'Enemy Locators find you with twice the error.',
        params: {},
        mods: [{ of: ['role:core'], pct: { locatorErrorPct: 200 } }],
      },
    ],
  },
};
