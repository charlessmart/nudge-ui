export const PAN_WHEEL_SPEED = 1.5;

export function wheelPanDelta(
  event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "shiftKey">,
  viewport: { width: number; height: number },
): { x: number; y: number } {
  const xUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.width : 1;
  const yUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1;
  const x = event.deltaX * xUnit * PAN_WHEEL_SPEED;
  const y = event.deltaY * yUnit * PAN_WHEEL_SPEED;
  return event.shiftKey && x === 0 ? { x: y, y: 0 } : { x, y };
}
