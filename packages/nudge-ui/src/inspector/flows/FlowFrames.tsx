import { useState, type ReactElement } from "react";
import type { FlowDefinition } from "../../transport/flows.ts";
import { openFlowCards } from "../canvas/canvasStore.ts";
import { copyToClipboard } from "../prompt/copyToClipboard.ts";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { InspectorStyle } from "../ui/InspectorStyle.tsx";
import { showToast } from "../ui/Toast.tsx";
import { AddMenuIntro } from "../navigator/AddPageMenu.tsx";
import { flowAgentInstructions } from "./agentInstructions.ts";
import { flowNotes } from "./flowNotes.ts";
import { flowStatusFor, useFlows } from "./flowsStore.ts";
import flowsStyles from "./FlowFrames.css?inline";

async function copyFlowPrompt(): Promise<boolean> {
  try {
    await copyToClipboard(flowAgentInstructions(window.location.origin));
    showToast({ title: "Prompt copied", description: "Paste it into your coding agent." });
    return true;
  } catch {
    return false;
  }
}

const FLOW_INTRO_TEXT = "Ask your agent to map screen states as flows.";

/** For the page menu, once the list itself no longer shows how to start. */
export function AddFlowIntro({ onCopied }: { readonly onCopied: () => void }): ReactElement | null {
  const { load, flows, errors } = useFlows();
  if (load !== "ready" || flows.length + errors.length === 0) return null;
  async function copy(): Promise<void> {
    if (await copyFlowPrompt()) onCopied();
    else showToast({ tone: "error", title: "Could not copy the prompt", description: "Allow clipboard access for this page, then try again." });
  }
  return <AddMenuIntro text={FLOW_INTRO_TEXT} copyTestId="flows-copy-prompt" onCopy={() => void copy()} />;
}

export function FlowFramesStyle(): ReactElement {
  return <InspectorStyle testId="flows-panel-styles" css={flowsStyles} />;
}

/** How to start, shown above the pages until there is a flow. */
export function FlowsIntro(): ReactElement | null {
  const { load, flows, errors } = useFlows();
  const [copyFailed, setCopyFailed] = useState(false);
  if (load !== "ready" || flows.length + errors.length > 0) return null;
  return (
    <section className="navigator__section" data-test="flows-empty">
      <AddMenuIntro
        text={FLOW_INTRO_TEXT}
        copyTestId="flows-copy-prompt"
        onCopy={() => void copyFlowPrompt().then((copied) => setCopyFailed(!copied))}
      />
      {copyFailed ? <p className="flows-panel__problem flows-panel__copy-problem" role="alert">Could not copy the prompt.</p> : null}
    </section>
  );
}

export function FlowProblems(): ReactElement | null {
  const { load, errors } = useFlows();
  if (load === "unavailable") {
    return <p className="flows-panel__empty">Update Nudge and restart the dev server to use flows.</p>;
  }
  if (errors.length === 0) return null;
  return (
    <div className="flows-panel__errors">
      {errors.map((error) => (
        <p key={error.file} className="flows-panel__problem" role="alert" data-test="flows-file-error">
          <code>{error.file}</code> {error.message}
        </p>
      ))}
    </div>
  );
}

/** The states of a flow, listed under its page. */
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
