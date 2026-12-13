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

  it('ships the ID-card (TD1) register circuit supplied by Rarimo on 2026-09-10', () => {
    // Not part of any passport-zk-circuits-noir release: the file was handed
    // over directly and is carried here byte for byte. The pin catches an
    // accidental swap; the zkType it proves for is checked in
    // utils/heavy-circuits.test.ts.
    const file = path.join(CIRCUITS_DIR, 'registerIdentity_1_256_1_6_960_248_NA.json');
    const raw = readFileSync(file);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    expect(sha256).toBe('8c59f2a6412b7ec24d8df9a5d547d7a59ee3086788084e545a02aca6b1a19860'); // nosec: public circuit-file digest
    const abi = JSON.parse(raw.toString()).abi.parameters as { name: string; type: { length?: number } }[];
    const len = (n: string) => abi.find((x) => x.name === n)?.type.length;
    expect([len('dg1'), len('ec'), len('sa')]).toEqual([95, 313, 152]);
  });

  it('ships the passport (TD3) vote circuit from passport-zk-circuits-noir v0.2.6', () => {
    // Release asset `query_identity.json`. Its verification key matches the
    // verifier held by BioPassportVoting on Gnosis (checked 2026-12-13).
    // https://github.com/rarimo/passport-zk-circuits-noir/releases/tag/v0.2.6
    const file = path.join(CIRCUITS_DIR, 'query_identity_td3.json');
    const raw = readFileSync(file);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    expect(sha256).toBe('ca873630c6b8ab0f4b6fd413ca25b3d5ffa85696a13b1f60c77e9a4a2e273391'); // nosec: public release-asset digest
    const abi = JSON.parse(raw.toString()).abi;
    expect(abi.parameters.find((x: { name: string }) => x.name === 'dg1').type.length).toBe(93);
    // 23 public signals: the SDK reads the nullifier at 0, citizenship at 6,
    // the registration root at 11 and the current date at 13.
    expect(abi.return_type.abi_type.fields).toHaveLength(23);
  });
});
