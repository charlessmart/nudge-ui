/** What the editor and a component sheet agree on, which is a page of its own in a frame of the canvas. */

export const SHEET_GROUP_PARAMETER = "group";
export const SHEET_BLOCK_ATTRIBUTE = "data-nudge-ui-sheet-block";
/** Asks a sheet to draw one component now, though it is not in view. The detail is the component's id. */
export const SHEET_DRAW_EVENT = "nudge-ui:draw-component";

export interface SheetGroup {
  readonly name: string;
  readonly members: readonly string[];
}

export function sheetHash(group: SheetGroup): string {
  return `#${encodeURIComponent(JSON.stringify({ name: group.name, members: group.members }))}`;
}

export function readSheetHash(hash: string): SheetGroup {
  try {
    const value = JSON.parse(decodeURIComponent(hash.replace(/^#/, ""))) as Partial<SheetGroup> | null;
    if (typeof value?.name === "string" && Array.isArray(value.members)) {
      return { name: value.name, members: value.members.filter((member) => typeof member === "string") };
    }
  } catch {
  }
  return { name: "Components", members: [] };
}
