/** Expand numeric shorthand only; leave canonical IDs and other values for the caller's validation. */
export function expandStoryId(id: string): string;
export function expandStoryId(id: undefined): undefined;
export function expandStoryId(id: string | undefined): string | undefined;
export function expandStoryId(id: string | undefined): string | undefined {
  return id !== undefined && /^\d+$/.test(id)
    ? `STORY-${id.replace(/^0+(?=\d)/, "").padStart(4, "0")}`
    : id;
}
