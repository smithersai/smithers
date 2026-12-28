export type MailTransport = { send: (to: string, body: string) => Promise<void> };

export async function sendReceipt(transport: MailTransport, to: string, total: number): Promise<string> {
  const body = `Your total is ${total}.`;
  await transport.send(to, body);
  return body;
}
