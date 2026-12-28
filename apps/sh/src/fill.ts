/** Replaces each `{{field}}` in a static page. A field without a value fails the build instead of shipping. */
export const fill = (html: string, values: Readonly<Record<string, string | number>>): string =>
  html.replace(/\{\{(\w+)\}\}/g, (_, field: string) => {
    if (!Object.hasOwn(values, field)) throw new Error("Unknown page field " + field)
    return String(values[field])
  })
