import { poseidon } from '@iden3/js-crypto'
import { CurveFnWithCreate } from '@noble/curves/_shortw_utils'
import { ProjPointType } from '@noble/curves/abstract/weierstrass'
import { ECParameters } from '@peculiar/asn1-ecc'
import { getBytes, sha256, toBigInt } from 'ethers'

import {
  namedCurveFromOID,
  namedCurveFromSpecified,
  UnsupportedCurveError,
} from '@/utils/curves'

/**
 * CertificatesSMT leaf key for an RSA slave (DS) certificate.
 *
 * Mirrors `CRSADispatcher.getCertificateKey()` in rarimo/passport-contracts
 * since the 2026-09-05 certificate-tree migration:
 *
 *     uint256(sha256(certificatePublicKey_)) >> 8
 *
 * i.e. the high 248 bits of SHA-256 over the canonical-length modulus
 * (256 bytes for RSA-2048, *without* the DER INTEGER 0x00 pad byte). The
 * previous formula — Poseidon over the low 960 bits (`hashPacked`) — was
 * retired together with every register verifier; proofs built against it
 * are rejected on-chain.
 */
export function rsaCertificateLeafKey(modulus: Uint8Array): Uint8Array {
  const digest = getBytes(sha256(modulus))
  const leaf = new Uint8Array(32)
  // Shift right by one byte: drop the lowest byte, left-pad with 0x00.
  leaf.set(digest.subarray(0, 31), 1)
  return leaf
}

export function hash512P512(key: Uint8Array): bigint {
  if (key.length !== 128) {
    throw new Error(`key is not 128 bytes long, got ${key.length}`)
  }

  const modulus = 2n ** 248n

  // Convert byte arrays to bigint (big-endian)
  const X = toBigInt(key.slice(0, 64))
  const Y = toBigInt(key.slice(64, 128))

  const lowerX = X % modulus
  const upperX = (X >> 256n) % modulus

  const lowerY = Y % modulus
  const upperY = (Y >> 256n) % modulus

  const decomposed = [lowerX, upperX, lowerY, upperY]

  // Note: You'll need to implement or import a Poseidon hash function
  const keyHash = poseidon.hash(decomposed)

  return keyHash
}

export function hash512(key: Uint8Array): bigint {
  if (key.length !== 64) {
    throw new Error('key is not 64 bytes long')
  }

  const modulus = 2n ** 248n
  const decomposed: bigint[] = []

  for (let i = 0; i < 2; i++) {
    const element = toBigInt(key.slice(i * 32, (i + 1) * 32))
    decomposed[i] = element % modulus
  }

  // Note: You'll need to implement or import a Poseidon hash function
  const keyHash = poseidon.hash(decomposed)

  return keyHash
}

export function namedCurveFromParameters(parameters: ECParameters, _subjectPublicKey: Uint8Array) {
  // Named-curve form: cert references the curve by OID. Common for FR, US,
  // and most named-curve issuers.
  if (parameters.namedCurve) {
    const byOid = namedCurveFromOID(parameters.namedCurve)
    if (byOid) return byOid
    throw new UnsupportedCurveError(`OID ${parameters.namedCurve}`)
  }

  // specifiedCurve form: cert embeds the full domain parameters inline.
  // ~149 / 857 CSCAs in our master list ship this way (CH, DE, LT, LV, CY,
  // BE, HU, NZ, JP, GB, …). Fingerprint by the field prime.
  if (parameters.specifiedCurve) {
    const bySpec = namedCurveFromSpecified(parameters)
    if (bySpec) return bySpec
    const fieldType = parameters.specifiedCurve.fieldID?.fieldType ?? 'unknown'
    throw new UnsupportedCurveError(`fieldType ${fieldType}, unrecognized prime`)
  }

  throw new TypeError(
    'namedCurveFromParameters: ECDSA parameters missing both namedCurve and specifiedCurve',
  )
}

export function getPublicKeyFromEcParameters(
  parameters: ECParameters,
  subjectPublicKey: Uint8Array,
): [ProjPointType<bigint>, CurveFnWithCreate, string] {
  const [name, curve] = namedCurveFromParameters(parameters, subjectPublicKey)

  if (!curve) throw new TypeError('Named curve not found in ECParameters')

  const publicKey = curve.Point.fromBytes(rightAlign(subjectPublicKey, subjectPublicKey.length * 8))

  if (!publicKey) throw new TypeError('Public key not found in TBS Certificate')

  return [publicKey, curve, name]
}

/**
 * RightAlign returns a slice where the padding bits are at the beginning.
 */
function rightAlign(bytes: Uint8Array, bitLength: number): Uint8Array {
  const shift = 8 - (bitLength % 8)
  if (shift === 8 || bytes.length === 0) {
    return bytes
  }

  const a = new Uint8Array(bytes.length)
  a[0] = bytes[0] >> shift
  for (let i = 1; i < bytes.length; i++) {
    a[i] = (bytes[i - 1] << (8 - shift)) & 0xff
    a[i] |= bytes[i] >> shift
  }

  return a
}
