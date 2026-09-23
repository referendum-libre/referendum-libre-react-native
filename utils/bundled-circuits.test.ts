import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';

const CIRCUITS_DIR = path.join(__dirname, '..', 'assets', 'circuits');

describe('bundled Noir register circuit', () => {
  it('is the passport-zk-circuits-noir v0.2.7 (sha2 cert-tree leaf) build', () => {
    // Rarimo migrated Mainnet certificate-tree leaves to sha256(modulus)>>8
    // on 2026-09-05 and redeployed every register verifier. Older bytecode
    // proves the Poseidon leaf and is rejected on-chain. Release asset:
    // https://github.com/rarimo/passport-zk-circuits-noir/releases/tag/v0.2.7
    const file = path.join(CIRCUITS_DIR, 'registerIdentity_1_256_3_5_576_248_NA.json');
    const raw = readFileSync(file);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    expect(sha256).toBe('de7e7eb94692f57901f73c5fdee6b3af7d25ec3aaffc57317f66eab03afff704'); // nosec: public release-asset digest
    expect(JSON.parse(raw.toString()).hash).toBe(9768353999766654159);
  });
});
