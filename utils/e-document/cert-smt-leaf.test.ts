import { AsnConvert } from '@peculiar/asn1-schema';
import { Certificate } from '@peculiar/asn1-x509';
import { Hex } from '@iden3/js-crypto';

import { ExtendedCertificate } from './extended-cert';
import { rsaCertificateLeafKey } from './helpers/crypto';

// Self-signed RSA-2048 certificate generated with openssl for this test.
// Its 256-byte modulus starts with 0xC6, so the DER INTEGER carries a
// leading 0x00 pad byte that the leaf computation must strip.
const RSA_2048_CERT_B64 =
  'MIIDJzCCAg+gAwIBAgIUNkHLOW7eKvciSt9FW3HWwTCClS8wDQYJKoZIhvcNAQELBQAwIzEhMB8GA1UEAwwYUmVmZXJlbmR1bSBMaWJyZSB0ZXN0IERTMB4XDTI2MDkxMDE1NDEzMVoXDTM2MDkwNzE1NDEzMVowIzEhMB8GA1UEAwwYUmVmZXJlbmR1bSBMaWJyZSB0ZXN0IERTMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxqFnbntWl3k51nGHTXYUot3icv00mz4C39RyX+8eFp7B2hJPEuLDrtUZxZyK1exk2TxIKC8kIliDOYORuAbn7w8v5cfq7HkbUnkASmwhvg0iV27Rhummlscof1mn5d1Bast3Yop+6UreNNjHhNqZFmBxti9aDvBQ0UweYzYMxBXwtiNX26w/Pu66ic7iVjw1ttY/hzralghmm1sQ89QTMlOMV4i+OLeKd+YXPzpPSCtArmEsqQw3GlTQLw3V/YvhB6EpVAJsS74eBfwq2W3UMBcgQvDlrAdJtAu6GUA12KPUUeDOmm6+0s9PtDAh0h6Y3Okbm+qOoMIBI17iVW2ohwIDAQABo1MwUTAdBgNVHQ4EFgQUskd6uheeTz6SscDa6GSL7oF1hTAwHwYDVR0jBBgwFoAUskd6uheeTz6SscDa6GSL7oF1hTAwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAn7lX6NyiD/fnXwUAEvTifUyUix48RfKqKkwNtoa4inAbl0xRfdhzBJfMXjzkQHbMJuZSce6OlUtjigrY9LQp270gt2kjXjHEuVaSP2UjiJC34t75Y79A5L2PbCoCy1Ljq8928wBtbuoB8SPzPpcClQJsw9U7M6FXdD2NKibWk8JlSrIrIIdPv6UCzFWOznr+M7vcqGn9P7d4vQ8WqcO9/nI4T45mUZYP5k6P7P1VcTK9n8PIv7KKyl+ohnqkKrR60T44nmEKLGzmYkGoDodquUtlW5VePvilMtwmoe8dawkPgr0cPAz0ncWI+qm6Ud8+lEe5eVjPEBaQHrOkc1EPBQ==';

// Expected leaf for this modulus: high 248 bits of SHA-256 over the 256
// canonical modulus bytes (sha256(m) >> 8), as the on-chain CRSADispatcher
// computes it since the 2026-09-05 certificate-tree migration.
const RSA_2048_EXPECTED_LEAF = '001018cc3d27133e5d93bf917a24bdb93c1e2ba6483d048bb511777dc7ff4ca7'; // nosec: test vector

describe('rsaCertificateLeafKey', () => {
  it('matches the Mainnet C_RSA_2048 dispatcher getCertificateKey() for a 256×0xab modulus', () => {
    // Oracle: eth_call to the dispatcher registered on Registration2
    // 0x11BB4B14AA… under keccak256("C_RSA_2048") on 2026-09-10 returned
    // this value for getCertificateKey(bytes(256 × 0xab)).
    const modulus = new Uint8Array(256).fill(0xab);
    const leaf = rsaCertificateLeafKey(modulus);
    expect(leaf.length).toBe(32);
    expect(Hex.encodeString(leaf)).toBe(
      '001080e279b51b8594a78556e2fdb4dfe9ca82ac2fbab5007de2bac4213c2e1f' // nosec: on-chain oracle value
    );
  });
});

describe('ExtendedCertificate.slaveCertificateIndex (RSA)', () => {
  it('is sha256(modulus) >> 8 over the canonical 256-byte modulus, without the DER pad byte', () => {
    const der = Uint8Array.from(Buffer.from(RSA_2048_CERT_B64, 'base64'));
    const cert = new ExtendedCertificate(AsnConvert.parse(der, Certificate));
    expect(Hex.encodeString(cert.slaveCertificateIndex)).toBe(RSA_2048_EXPECTED_LEAF);
  });
});
