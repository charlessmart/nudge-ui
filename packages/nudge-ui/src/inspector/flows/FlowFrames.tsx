import type { ReactElement } from "react";
import type { FlowDefinition } from "../../transport/flows.ts";
import { openFlowCards } from "../canvas/canvasStore.ts";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { InspectorStyle } from "../ui/InspectorStyle.tsx";
import { flowNotes } from "./flowNotes.ts";
import { flowStatusFor, useFlows } from "./flowsStore.ts";
import flowsStyles from "./FlowFrames.css?inline";

export function FlowFramesStyle(): ReactElement {
  return <InspectorStyle testId="flows-panel-styles" css={flowsStyles} />;
}

export function FlowProblems(): ReactElement | null {
  const { load, errors } = useFlows();
  if (load === "unavailable") {
    return <li className="flows-panel__empty">Update Nudge and restart the dev server to use flows.</li>;
  }
  if (errors.length === 0) return null;
  return (
    <>
      {errors.map((error) => (
        <li key={error.file} className="flows-panel__problem" role="alert" data-test="flows-file-error">
          <code>{error.file}</code> {error.message}
        </li>
      ))}
    </>
  );
}

/** The states of a flow, listed under its file. */
export function FlowStates({ flow, activeStateId }: { readonly flow: FlowDefinition; readonly activeStateId: string | null }): ReactElement {
  const { status, replaying } = useFlows();
  return (
    <>
      {flow.states.map((state) => {
        const result = flowStatusFor(status, flow.id, state.id);
        const running = replaying.has(`${flow.id}/${state.id}`);
        const tone = running ? "running" : !result ? undefined : result.ok ? "ok" : "error";
        return (
          <li key={state.id}>
            <button
              type="button"
              className="flows-panel__state"
              data-test="flows-state"
              data-state-id={state.id}
              data-active={activeStateId === state.id ? "true" : undefined}
              onClick={() => {
                setSelectedElement(null);
                openFlowCards(flow, state.id);
              }}
            >
              <span className="flows-panel__dot" data-tone={tone} />
              <span className="flows-panel__label" title={state.label}>{state.label}</span>
              {state.tag ? <span className="flows-panel__tag">{state.tag}</span> : null}
            </button>
            {result && !result.ok && !running ? <p className="flows-panel__problem" role="alert">{result.message}</p> : null}
            {result?.blocked.length ? (
              <p className="flows-panel__blocked" data-test="flows-blocked" title={result.blocked.join("\n")}>
                {result.blocked.length === 1 ? "Blocked 1 write" : `Blocked ${result.blocked.length} writes`}
              </p>
            ) : null}
            {result && !running ? flowNotes(result).map((note) => (
              <p key={note.test} className="flows-panel__blocked" data-test={note.test} data-tone={note.tone} title={note.items.join("\n")}>
                {note.text}
              </p>
            )) : null}
          </li>
        );
      })}
    </>
  );
}
