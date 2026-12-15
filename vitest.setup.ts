// fast-check runs from a pinned seed so every test run is reproducible, like everything else
// in Skybay. Explore with FC_SEED=random (or a number); failures print the seed to replay.
import fc from 'fast-check';

const env = process.env.FC_SEED;
const seed = env === 'random' ? Date.now() ^ (Math.random() * 0x100000000) : env ? Number(env) : 20261215;
if (env) console.log(`fast-check seed ${seed}`);
fc.configureGlobal({ seed });
