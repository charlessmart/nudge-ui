import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import { IconRefresh } from "@tabler/icons-react";
import type { FlowStateBinding } from "../canvas/frameContent.ts";
import { Button } from "../ui/Button.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { refreshFlowSnapshots, snapshotStaleness, useFlowCapture } from "./flowCapture.ts";
import { editFlowFrameLive, flowStatusFor, leaveLiveFlowFrame, useFlows, type FlowFrameSource } from "./flowsStore.ts";

interface FlowFrameStatusProps {
  readonly cardId: string;
  readonly binding: FlowStateBinding;
  readonly source: FlowFrameSource;
}

/**
 * Says what a flow frame shows: a snapshot, how current it is, or the live application, with the actions that switch
 * between them. A failure is said on the frame itself, because the page below it would look plausible anyway.
 */
export function FlowFrameStatus({ cardId, binding, source }: FlowFrameStatusProps): ReactElement | null {
  const flows = useFlows();
  useFlowCapture();
  const key = `${binding.flowId}/${binding.stateId}`;
  const result = flowStatusFor(flows.status, binding.flowId, binding.stateId);
  const running = flows.replaying.has(key);
  const live = source.mode === "live";
  const stale = source.mode === "snapshot" ? snapshotStaleness(binding, source.snapshot, flows.sourceRevision) : null;
  const label = live ? "Live" : running ? "Updating…" : stale ? "Out of date" : source.mode === "pending" ? "No snapshot yet" : "Snapshot";
  const snapshotsOn = flows.snapshotsSupported;
  // The chip sits on the frame; pressing it must not start a frame drag or element selection.
  const stop = (event: ReactPointerEvent): void => event.stopPropagation();
  return (
    <>
      {source.mode === "pending" ? (
        <div className="flow-frame-placeholder" data-test="flow-frame-pending">
          {running ? "Capturing this state…" : result && !result.ok ? "This state could not be captured." : "Waiting to capture this state…"}
        </div>
      ) : null}
      {snapshotsOn ? (
        <div className="flow-frame-mode" data-test="flow-frame-mode" data-mode={source.mode} data-stale={stale ?? undefined} onPointerDown={stop}>
          <span className="flow-frame-mode__label" data-tone={live ? "live" : stale ? "stale" : undefined}>{label}</span>
          {live ? (
            <Button size="compact" variant="secondary" data-test="flow-frame-done" onClick={leaveLiveFlowFrame}>Done</Button>
          ) : (
            <>
              <Tooltip content="Capture this state again">
                <IconButton
                  variant="quiet"
                  size="compact"
                  label="Capture this state again"
                  data-test="flow-frame-refresh"
                  disabled={running}
                  onClick={() => refreshFlowSnapshots(binding.flowId, binding.stateId)}
                >
                  <IconRefresh size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
                </IconButton>
              </Tooltip>
              <Button size="compact" variant="secondary" data-test="flow-frame-live" onClick={() => editFlowFrameLive(cardId)}>Edit live</Button>
            </>
          )}
        </div>
      ) : null}
      {live && running ? <div className="flow-frame-status" data-test="flow-frame-replaying">Reaching this state…</div> : null}
      {result && !result.ok && !running ? (
        <div className="flow-frame-status" data-tone="error" role="alert" data-test="flow-frame-error">{result.message ?? "This state could not be reached."}</div>
      ) : null}
    </>
  );
}
