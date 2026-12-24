import { Component, Fragment, type ElementType, type ReactNode } from "react";
import * as react from "react/jsx-runtime";

export { Fragment };

type Props = Readonly<Record<string, unknown>>;

interface EditableState {
  readonly edited: Props;
  readonly from: Props | null;
}

/**
 * Nudge edits the props of a component through React's development build, and this page ships the production one.
 * So in the demo's frames each component is drawn by one of these, which can do the same.
 */
class Editable extends Component<{ readonly type: ElementType; readonly props: Props }, EditableState> {
  override state: EditableState = { edited: {}, from: null };

  override render(): ReactNode {
    const { type, props } = this.props;
    // As with React's own, an edit lasts until the parent draws the component again.
    return react.jsx(type, this.state.from === props ? this.state.edited : props);
  }
}

type Jsx = typeof react.jsx;

const inFrame = window.self !== window.top;

function editable(jsx: Jsx): Jsx {
  return (type, props, key) => !inFrame || typeof type === "string" || type === Fragment
    ? jsx(type, props, key)
    : jsx(Editable, { type, props }, key);
}

export const jsx = editable(react.jsx);
export const jsxs = editable(react.jsxs);

interface DrawnComponent {
  readonly return: { readonly stateNode: Editable; readonly memoizedProps: { readonly props: Props } };
}

interface ReactHook {
  readonly renderers: Map<number, { overrideProps: ((component: DrawnComponent, path: [], edited: Props) => void) | null }>;
}

/** Adds to React, once it has loaded, what its production build leaves out. */
export function allowPropEdits(): void {
  // SAFETY: React registers its renderers with this hook, which Nudge's script in the page's head puts there.
  const hook = (window as Window & { __REACT_DEVTOOLS_GLOBAL_HOOK__?: ReactHook }).__REACT_DEVTOOLS_GLOBAL_HOOK__;
  for (const renderer of hook?.renderers.values() ?? []) {
    renderer.overrideProps = ({ return: { stateNode, memoizedProps } }, _path, edited) => {
      stateNode.setState({ edited, from: memoizedProps.props });
    };
  }
}
