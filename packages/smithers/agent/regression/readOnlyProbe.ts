// Both scenarios only read. The zero-based request index is therefore the
// number of consecutive read-only frames already completed. Earlier demands
// stay in the transcript even when the controller has granted a quiet frame.
export const readOnlyProbe = (justify: boolean) => (prompt: string, index: number): string => {
  const demanded = prompt.includes(`Read-only discipline — ${index} consecutive frames`)
  const probe = `await ctx.call("probe", { note: "${demanded ? "demanded" : "reading"}" })`
  return demanded && justify ? `${probe}\nctx.justify("the failing assertion is still unread")` : probe
}
