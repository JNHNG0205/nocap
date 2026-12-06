// Explorer links for the chains NoCap audits (TRD 2.1, 6.8: every amount and label links to a transaction).
const BASES: Record<number, string> = {
  11155111: 'https://sepolia.etherscan.io',
  1413695561: 'https://signet.tachibtcscan.com',
}

export const txUrl = (chainId: number, hash: string) => (BASES[chainId] ? `${BASES[chainId]}/tx/${hash}` : null)
export const addressUrl = (chainId: number, a: string) => (BASES[chainId] ? `${BASES[chainId]}/address/${a}` : null)
