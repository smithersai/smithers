export type Gateway = { charge: (id: string) => Promise<void> };

/** Charges every order in turn, then resolves. */
export async function settle(ids: string[], gateway: Gateway) { for (const id of ids) { await gateway.charge(id); } }