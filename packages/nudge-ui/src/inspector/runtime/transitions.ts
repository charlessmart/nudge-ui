export function isTransition(animation: Animation): animation is CSSTransition {
  return "transitionProperty" in animation;
}

/** The longhands of an element that are on their way to another value. At first they still have the one they come from. */
export function easingProperties(element: Element): string[] {
  return (element.getAnimations?.() ?? []).filter(isTransition).map((transition) => transition.transitionProperty);
}
