// ENSv2 on Ethereum Sepolia.
// Source: https://docs.ens.domains/learn/deployments/ (table pinned to contracts-v2 commit 5026725d),
// read 2026-12-04. The ens-cli README says Sepolia targets the 2026-10-01 deployment (commit 07e55a05);
// confirm these have code on-chain before the first write (see scripts/ens-text.ts `check`).
//
// Reads never use these: viem's getEnsText goes through the Universal Resolver it already knows,
// as the ENS docs recommend (no hard-coded UR address).
export const ENSV2_SEPOLIA = {
  rootRegistry: '0xb458d6a3a77919449d03e7a6903c26827c1ec43f',
  ethRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  ethRegistrar: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
  verifiableFactory: '0xda70306c98e97ece36f997a21368e53298572991',
  permissionedResolverImpl: '0x115eb53f0c60696633855f90b138178fb40b2b2c',
  userRegistryImpl: '0x0822d199699f0a9d378617817a1439663234a126',
  mockUsdc: '0x240b0316df57887dbbe58b586508b19e633a14aa',
} as const

// Parent name for the agent fleet (TRD 7.1). Overridable so we can switch names without code changes.
export const NOCAP_PARENT = process.env.NOCAP_ENS_PARENT ?? 'nocap.eth'
