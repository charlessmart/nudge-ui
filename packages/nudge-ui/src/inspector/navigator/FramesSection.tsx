import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { IconBolt, IconChevronRight, IconCopy, IconEye, IconEyeOff, IconFolder, IconRefresh, IconRoute, IconTrash, IconUnlink } from "@tabler/icons-react";
import { NUDGE_ARTIFACTS_DIRECTORY, type HtmlArtifactMetadata } from "../../transport/artifacts.ts";
import { NUDGE_FLOWS_DIRECTORY, type FlowDefinition } from "../../transport/flows.ts";
import { isAppCard } from "../canvas/canvasPages.ts";
import {
  focusCard,
  getCanvasCardLabel,
  openFlowCards,
  placeDesigns,
  revealCanvasCard,
  UNTITLED_DESIGN,
  useCanvasCards,
  useFocusedCardId,
  useSelectedCardId,
  type CanvasCard,
} from "../canvas/canvasStore.ts";
import { flowStateOf, iterationId } from "../canvas/frameContent.ts";
import { getCanvasPresentation } from "../canvas/viewStore.ts";
import { flowAgentInstructions } from "../flows/agentInstructions.ts";
import { FlowProblems, FlowStates } from "../flows/FlowFrames.tsx";
import { refreshFlowSnapshots } from "../flows/flowCapture.ts";
import { useFlows } from "../flows/flowsStore.ts";
import { artifactAgentInstructions } from "../iterations/agentInstructions.ts";
import { useDesignsOnDisk } from "../iterations/arrivals.ts";
import { isDemoRuntime } from "../runtime/runtimeConfig.ts";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { showToast } from "../ui/Toast.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { deleteDesign, removeFrame } from "../workspace/commands.ts";
import { AgentIntro, copyAgentPrompt } from "./AgentIntro.tsx";
import { toggleCollapsed, useCollapsed } from "./collapseStore.ts";

const ICON = { size: 14, stroke: 1.8, "aria-hidden": true, className: "navigator__item-icon" } as const;
const ACTION_ICON = { size: "var(--icon-size-small)", stroke: "var(--icon-stroke-width)", "aria-hidden": true } as const;

function Expander({ label, collapsed, onToggle }: { readonly label: string; readonly collapsed: boolean; readonly onToggle: () => void }): ReactElement {
  return (
    <button type="button" className="navigator__expander" data-test="navigator-file-expander" aria-label={label} aria-expanded={!collapsed} onClick={onToggle}>
      <IconChevronRight size={12} stroke={2} aria-hidden="true" />
    </button>
  );
}

interface FolderProps {
  readonly id: "live" | "unlinked" | "flows";
  readonly title: string;
  readonly icon?: ReactElement;
  /** Beside the title: where the folder is in the project, or how much is in it. */
  readonly meta: string;
  readonly collapsedByDefault?: boolean;
  /** For a folder that an agent can add to. */
  readonly agent?: {
    readonly prompt: () => string;
    /** What it says while there is nothing in it. */
    readonly intro: ReactNode;
    readonly empty: boolean;
  };
  readonly children: ReactNode;
}

function Folder({ id, title, icon = <IconFolder {...ICON} />, meta, collapsedByDefault = false, agent, children }: FolderProps): ReactElement {
  const collapsed = useCollapsed(`folder:${id}`, collapsedByDefault);
  const showsIntro = !collapsed && agent?.empty === true;
  return (
    <li data-test={`navigator-folder-${id}`}>
      <div className="navigator__row">
        <button
          type="button"
          className="navigator__item"
          data-test={`navigator-folder-toggle-${id}`}
          aria-expanded={!collapsed}
          onClick={() => toggleCollapsed(`folder:${id}`, collapsedByDefault)}
        >
          <span className="navigator__expander" aria-hidden="true"><IconChevronRight size={12} stroke={2} /></span>
          {icon}
          <span className="navigator__item-label">{title}</span>
          <span className="navigator__item-meta">{meta}</span>
        </button>
        {!agent || showsIntro ? null : (
          <span className="navigator__row-actions">
            <Tooltip content="Copy prompt for agent">
              <IconButton variant="quiet" size="compact" label={`Copy prompt for ${title.toLowerCase()}`} data-test={`${id}-copy-prompt`} onClick={() => void copyAgentPrompt(agent.prompt())}>
                <IconCopy {...ACTION_ICON} />
              </IconButton>
            </Tooltip>
          </span>
        )}
      </div>
      {collapsed ? null : <ul className="navigator__children">{children}</ul>}
      {agent && showsIntro ? <AgentIntro prompt={agent.prompt} copyTestId={`${id}-copy-prompt`}>{agent.intro}</AgentIntro> : null}
    </li>
  );
}

interface FileRowProps {
  readonly file: string;
  readonly title: string;
  /** Tells files with the same title apart. */
  readonly detail?: string | undefined;
  readonly icon: ReactElement;
  readonly shown: boolean;
  readonly active: boolean;
  /** Goes to it on the canvas, where it is put first if it is hidden. */
  readonly onOpen: () => void;
  readonly onHide: () => void;
  readonly actions?: ReactNode;
  readonly expander?: ReactNode;
  readonly children?: ReactNode;
}

function FileRow({ file, title, detail, icon, shown, active, onOpen, onHide, actions, expander, children }: FileRowProps): ReactElement {
  const toggleLabel = shown ? `Hide ${title}` : `Show ${title}`;
  return (
    <li data-test="navigator-file" data-file={file} data-hidden={shown ? undefined : "true"}>
      <div className="navigator__row">
        {expander}
        <button
          type="button"
          className="navigator__item"
          data-test="navigator-file-open"
          data-active={active ? "true" : undefined}
          aria-current={active ? "true" : undefined}
          onClick={onOpen}
        >
          {icon}
          <span className="navigator__item-label" title={`${title}\n${file}`}>{title}</span>
          {detail ? <span className="navigator__item-meta">{detail}</span> : null}
        </button>
        <span className="navigator__row-actions">
          {actions}
          <Tooltip content={shown ? "Hide on canvas" : "Show on canvas"}>
            <IconButton
              variant="quiet"
              size="compact"
              className="navigator__eye"
              label={toggleLabel}
              data-test="navigator-file-eye"
              aria-pressed={shown}
              onClick={shown ? onHide : onOpen}
            >
              {shown ? <IconEye {...ACTION_ICON} /> : <IconEyeOff {...ACTION_ICON} />}
            </IconButton>
          </Tooltip>
        </span>
      </div>
      {children}
    </li>
  );
}

/** Asks once more in place, since a file that is deleted does not come back. */
function DeleteButton({ label, onDelete }: { readonly label: string; readonly onDelete: () => void }): ReactElement {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setAsking(false), 4000);
    return () => window.clearTimeout(timer);
  }, [asking]);
  if (asking) {
    return (
      <button type="button" className="navigator__confirm" data-test="navigator-file-delete-confirm" autoFocus onBlur={() => setAsking(false)} onClick={onDelete}>
        Delete for good?
      </button>
    );
  }
  return (
    <Tooltip content="Delete the file">
      <IconButton variant="quiet" size="compact" label={label} data-test="navigator-file-delete" onClick={() => setAsking(true)}>
        <IconTrash {...ACTION_ICON} />
      </IconButton>
    </Tooltip>
  );
}

function goTo(card: CanvasCard, activeCardId: string | null): void {
  if (card.id !== activeCardId) setSelectedElement(null);
  focusCard(card.id);
  if (getCanvasPresentation() === "canvas") revealCanvasCard(card.id);
}

export function FramesList(): ReactElement {
  const cards = useCanvasCards();
  const selectedCardId = useSelectedCardId();
  const focusedCardId = useFocusedCardId();
  const activeCardId = selectedCardId ?? focusedCardId;
  const live = cards.filter(isAppCard);
  return (
    <ul className="navigator__list" data-test="navigator-frames">
      {live.length > 0 ? <LiveFolder cards={live} activeCardId={activeCardId} /> : null}
      <UnlinkedFolder cards={cards} activeCardId={activeCardId} />
      {isDemoRuntime() ? null : <FlowsFolder cards={cards} activeCardId={activeCardId} />}
    </ul>
  );
}

interface FolderListProps {
  readonly cards: readonly CanvasCard[];
  readonly activeCardId: string | null;
}

function LiveFolder({ cards, activeCardId }: FolderListProps): ReactElement {
  return (
    <Folder id="live" title="Live" icon={<IconBolt {...ICON} />} meta={String(cards.length)} collapsedByDefault>
      {cards.map((card) => (
        <li key={card.id} className="navigator__row">
          <button
            type="button"
            className="navigator__item"
            data-test="navigator-frame"
            data-frame-id={card.id}
            data-active={card.id === activeCardId ? "true" : undefined}
            aria-current={card.id === activeCardId ? "true" : undefined}
            onClick={() => goTo(card, activeCardId)}
          >
            <IconBolt {...ICON} />
            <span className="navigator__item-label">{getCanvasCardLabel(card)}</span>
          </button>
        </li>
      ))}
    </Folder>
  );
}

interface Design {
  readonly id: string;
  readonly title: string;
  readonly capturedAt: number;
  readonly card: CanvasCard | undefined;
  /** Missing until the listing has one that was only just made. */
  readonly artifact: HtmlArtifactMetadata | undefined;
}

function UnlinkedFolder({ cards, activeCardId }: FolderListProps): ReactElement | null {
  const { load, designs } = useDesignsOnDisk();
  const shown = new Map(cards.flatMap((card) => {
    const id = iterationId(card.content);
    return id ? [[id, card] as const] : [];
  }));
  const listed: Design[] = designs.map((artifact) => ({
    id: artifact.id, title: artifact.title || UNTITLED_DESIGN, capturedAt: artifact.capturedAt, card: shown.get(artifact.id), artifact,
  }));
  const ids = new Set(designs.map((artifact) => artifact.id));
  for (const [id, card] of shown) {
    if (!ids.has(id)) listed.push({ id, title: getCanvasCardLabel(card), capturedAt: Infinity, card, artifact: undefined });
  }
  // As a folder is listed, since the files are named after their title.
  listed.sort((left, right) => left.title.localeCompare(right.title, undefined, { numeric: true }) || left.capturedAt - right.capturedAt);
  const titles = listed.map((design) => design.title);
  if (isDemoRuntime() && listed.length === 0) return null;

  function open({ card, artifact }: Design): void {
    const target = card ?? (artifact ? placeDesigns([artifact])[0] : undefined);
    if (target) goTo(target, activeCardId);
  }

  async function deleteFile(id: string): Promise<void> {
    setSelectedElement(null);
    try {
      await deleteDesign(id);
    } catch (error) {
      showToast({ tone: "error", title: "Could not delete the file", description: error instanceof Error ? error.message : undefined });
    }
  }

  return (
    <Folder
      id="unlinked"
      title="Unlinked"
      meta={NUDGE_ARTIFACTS_DIRECTORY}
      agent={{
        prompt: artifactAgentInstructions,
        empty: load !== "loading" && listed.length === 0,
        intro: "Page copies for trying out ideas. Unlink a frame, or ask your agent for one.",
      }}
    >
      {load === "failed" ? <li className="navigator__note" role="alert">Could not read {NUDGE_ARTIFACTS_DIRECTORY}.</li> : null}
      {listed.map((design) => (
        <FileRow
          key={design.id}
          file={`${NUDGE_ARTIFACTS_DIRECTORY}/${design.id}`}
          title={design.title}
          detail={titles.indexOf(design.title) === titles.lastIndexOf(design.title) ? undefined : design.id.split("-").at(-1)}
          icon={<IconUnlink {...ICON} />}
          shown={design.card !== undefined}
          active={design.card !== undefined && design.card.id === activeCardId}
          onOpen={() => open(design)}
          onHide={() => {
            if (!design.card) return;
            setSelectedElement(null);
            removeFrame(design.card.id);
          }}
          actions={<DeleteButton label={`Delete the file of ${design.title}`} onDelete={() => void deleteFile(design.id)} />}
        />
      ))}
    </Folder>
  );
}

function FlowsFolder({ cards, activeCardId }: FolderListProps): ReactElement {
  const { load, flows, errors, snapshotsSupported } = useFlows();
  return (
    <Folder
      id="flows"
      title="Flows"
      meta={NUDGE_FLOWS_DIRECTORY}
      agent={{
        prompt: () => flowAgentInstructions(window.location.origin),
        empty: (load === "ready" || load === "failed") && flows.length + errors.length === 0,
        intro: "Your app flows. Ask your agent to map them.",
      }}
    >
      {flows.map((flow) => (
        <FlowRow key={flow.id} flow={flow} cards={cards} activeCardId={activeCardId} refreshes={snapshotsSupported} />
      ))}
      <FlowProblems />
    </Folder>
  );
}

function FlowRow({ flow, cards, activeCardId, refreshes }: FolderListProps & {
  readonly flow: FlowDefinition;
  readonly refreshes: boolean;
}): ReactElement {
  const shown = cards.filter((card) => flowStateOf(card.content)?.flowId === flow.id);
  const activeState = flowStateOf(shown.find((card) => card.id === activeCardId)?.content)?.stateId ?? null;
  const active = activeState !== null;
  // The one that is worked on shows its states.
  const collapsed = useCollapsed(`flow:${flow.id}`, !active);
  return (
    <FileRow
      file={flow.file ?? `${NUDGE_FLOWS_DIRECTORY}/${flow.id}.json`}
      title={flow.title}
      icon={<IconRoute {...ICON} />}
      shown={shown.length > 0}
      active={false}
      onOpen={() => {
        setSelectedElement(null);
        openFlowCards(flow);
      }}
      onHide={() => {
        setSelectedElement(null);
        if (shown[0]) removeFrame(shown[0].id);
      }}
      expander={<Expander label={`States of ${flow.title}`} collapsed={collapsed} onToggle={() => toggleCollapsed(`flow:${flow.id}`, !active)} />}
      actions={refreshes && shown.length > 0 ? (
        <Tooltip content="Capture every state again">
          <IconButton variant="quiet" size="compact" label={`Refresh ${flow.title}`} data-test="flows-refresh" onClick={() => refreshFlowSnapshots(flow.id)}>
            <IconRefresh {...ACTION_ICON} />
          </IconButton>
        </Tooltip>
      ) : undefined}
    >
      {collapsed ? null : <ul className="navigator__children"><FlowStates flow={flow} activeStateId={activeState} /></ul>}
    </FileRow>
  );
}
