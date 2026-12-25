import type { Fiber, FiberProps } from "./fibers.ts";

interface ElementLike {
  readonly $$typeof: symbol;
  readonly type: unknown;
  readonly key: string | null;
  readonly props: FiberProps;
}

const FRAGMENT = Symbol.for("react.fragment");

function isElementLike(node: unknown): node is ElementLike {
  const props = (node as Partial<ElementLike> | null | undefined)?.props;
  return typeof props === "object" && props !== null;
}

/** React freezes its elements. A copy keeps the hidden fields its development build checks. */
function withProps(element: ElementLike, props: FiberProps): ElementLike {
  // SAFETY: the copy has every field of the element.
  return Object.create(Object.getPrototypeOf(element) as object | null, {
    ...Object.getOwnPropertyDescriptors(element),
    props: { value: props, enumerable: true },
  }) as ElementLike;
}

/** The children with other props for the one that `fiber` renders, or null if it cannot be found among them. */
function replaceChild(children: unknown, fiber: Fiber, props: FiberProps): unknown {
  if (Array.isArray(children)) {
    const index = fiber.index ?? 0;
    const child: unknown = children[index];
    return isElementLike(child) ? children.map((node: unknown, at) => at === index ? withProps(child, props) : node) : null;
  }
  if (!isElementLike(children)) return null;
  if (children.type !== FRAGMENT || children.key !== null) return withProps(children, props);
  // React sees through a lone fragment without a key.
  const inner = replaceChild(children.props["children"], fiber, props);
  return inner === null ? null : withProps(children, { ...children.props, children: inner });
}

/** The boundary's props with other props for its direct child `fiber`. Starts from an edit that is still to be rendered. */
export function propsWithChild(boundary: Fiber, fiber: Fiber, props: FiberProps): FiberProps | null {
  const current = boundary.pendingProps ?? boundary.memoizedProps ?? {};
  const children = replaceChild(current["children"], fiber, props);
  return children === null ? null : { ...current, children };
}
