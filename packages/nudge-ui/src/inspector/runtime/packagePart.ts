/** An element that a package's component draws. The user's code has only the component's tag at its position. */
export interface PackagePart {
  readonly component: string;
  /** Null for the outermost element, which stands for the component itself. */
  readonly part: string | null;
}

/** The angle brackets keep it apart from a component of the user's own, whose name is on the elements in its code. */
export function packagePartCid({ component, part }: PackagePart): string {
  const tag = `<${component.replace(/[<>]/g, "")}>`;
  return part ? `${tag} › ${part}` : tag;
}

export function packagePartOf(cid: string): PackagePart | null {
  const [, component, part] = /^<([^<>]+)>(?: › (.+))?$/.exec(cid) ?? [];
  return component ? { component, part: part ?? null } : null;
}
