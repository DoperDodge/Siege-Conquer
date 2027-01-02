// THE BROOD (§15.4).
import { defineTrait } from '../traits';

/** Feeding Frenzy: the swarm feeds on what it kills. */
defineTrait('feeding_frenzy', { income: (_world, _p, q, amount, source) => (source === 'bounty' ? (amount * (q.bountyPct as number)) / 100 : amount) });
