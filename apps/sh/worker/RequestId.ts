const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const requestIdOf = (request: Request): string => {
  const id = request.headers.get("x-smithers-request-id")
  return id !== null && uuid.test(id) ? id : crypto.randomUUID()
}
