import { idsForNetwork, type ProposalIndex } from './proposal-index';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const index = (mainnet: ProposalIndex['mainnet']): ProposalIndex => ({
  version: 1,
  mainnet,
  testnet: { active: ['3'], devOnly: ['4'] },
});

describe('idsForNetwork', () => {
  it('lists Mainnet IDs only from a block written for Gnosis (chain 100)', () => {
    const idx = index({ chainId: 100, active: ['80'], devOnly: ['81'] });
    expect(idsForNetwork(idx, 'mainnet', false)).toEqual(['80']);
    expect(idsForNetwork(idx, 'mainnet', true)).toEqual(['80', '81']);
  });

  it('ignores a Mainnet block from before the Gnosis migration', () => {
    // The index published for the Rarimo L2 states no chain; its IDs name
    // unrelated proposals on Gnosis.
    expect(idsForNetwork(index({ active: ['57'], devOnly: ['50'] }), 'mainnet', true)).toEqual([]);
    expect(idsForNetwork(index({ chainId: 7368, active: ['57'], devOnly: [] }), 'mainnet', false)).toEqual([]);
  });

  it('does not apply the chain check to testnet', () => {
    expect(idsForNetwork(index({ active: [], devOnly: [] }), 'testnet', true)).toEqual(['3', '4']);
  });
});
