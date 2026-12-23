// PLUNDER (§15.1).
import { defineTrait } from '../traits';

/** Golden Hoard: more of everything that comes in (crafting is a conversion, refunds are no income: sim/traits.ts). */
defineTrait('golden_hoard', { income: (_world, _p, q, amount) => (amount * (q.incomePct as number)) / 100 });
