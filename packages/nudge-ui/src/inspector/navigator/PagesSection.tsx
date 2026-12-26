import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { IconArtboard, IconBolt, IconChevronRight, IconComponents, IconFile, IconRefresh, IconRoute, IconTrash, IconX } from "@tabler/icons-react";
import { cardPage, COMPONENTS_PAGE, flowPage, isDesignPage, isFlowPage, MAIN_PAGE, type PageId } from "../canvas/canvasPages.ts";
import {
  clearMissingCard,
  focusCard,
  getCanvasCardLabel,
  isFileMissing,
  openFlowCards,
  openPage,
  revealCanvasCard,
  useActivePage,
  useCanvasCards,
  useFocusedCardId,
  useSelectedCardId,
  type CanvasCard,
} from "../canvas/canvasStore.ts";
import { flowStateOf, iterationId } from "../canvas/frameContent.ts";
import { COMPONENTS_PAGE_TITLE, MAIN_PAGE_TITLE, pageTitle } from "../canvas/pageTitle.ts";
import { getCanvasPresentation } from "../canvas/viewStore.ts";
import { FlowStates } from "../flows/FlowFrames.tsx";
import { refreshFlowSnapshots } from "../flows/flowCapture.ts";
import { useFlows } from "../flows/flowsStore.ts";
import { openComponentsPage } from "../library/componentsPage.ts";
import { isDemoRuntime } from "../runtime/runtimeConfig.ts";
import { useNudgeUiRuntimeConfig } from "../runtime/useRuntimeConfig.ts";
import { setSelectedElement } from "../selection/selectionStore.ts";
import { setInspectorTab } from "../shell/inspectorTabStore.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { showToast } from "../ui/Toast.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { deleteDesign, removeFrame } from "../workspace/commands.ts";
import { toggleCollapsed, useCollapsed } from "./collapseStore.ts";

const ICON = { size: 14, stroke: 1.8, "aria-hidden": true, className: "navigator__item-icon" } as const;

interface PageRowProps {
  readonly page: PageId;
  readonly title: string;
  readonly icon: ReactElement;
  readonly active: boolean;
  readonly onOpen: () => void;
  readonly actions?: ReactNode;
  /** What is on the page, listed below it. */
  readonly children?: ReactNode;
}

function PageRow({ page, title, icon, active, onOpen, actions, children }: PageRowProps): ReactElement {
  // The page that is open shows what is on it.
  const collapsed = useCollapsed(`page:${page}`, !active);
  return (
    <li data-test="navigator-page" data-page={page}>
      <div className="navigator__page" data-active={active ? "true" : undefined}>
        {children ? (
          <button
            type="button"
            className="navigator__page-expander"
            data-test="navigator-page-expander"
            aria-label={`What is on ${title}`}
            aria-expanded={!collapsed}
            onClick={() => toggleCollapsed(`page:${page}`, !active)}
          >
            <IconChevronRight size={12} stroke={2} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="navigator__item"
          data-test="navigator-page-open"
          data-active={active ? "true" : undefined}
          aria-current={active ? "page" : undefined}
          onClick={onOpen}
        >
          {icon}
          <span className="navigator__item-label" title={title}>{title}</span>
        </button>
        {actions ? <span className="navigator__page-actions">{actions}</span> : null}
      </div>
      {children && !collapsed ? <ul className="navigator__page-frames">{children}</ul> : null}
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
      <button type="button" className="navigator__page-confirm" data-test="navigator-page-delete-confirm" autoFocus onBlur={() => setAsking(false)} onClick={onDelete}>
        Delete for good?
      </button>
    );
  }
  return (
    <Tooltip content={label}>
      <IconButton variant="quiet" size="compact" label={label} data-test="navigator-page-delete" onClick={() => setAsking(true)}>
        <IconTrash size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
      </IconButton>
    </Tooltip>
  );
}

/** All there is to do for a page whose files are gone. */
function ClearButton({ cards }: { readonly cards: readonly CanvasCard[] }): ReactElement {
  return (
    <Tooltip content="File deleted. Clear it from the canvas">
      <IconButton variant="quiet" size="compact" label="Clear" data-test="navigator-page-clear" onClick={() => cards.forEach((card) => clearMissingCard(card.id))}>
        <IconX size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
      </IconButton>
    </Tooltip>
  );
}

function DesignActions({ designs }: { readonly designs: readonly CanvasCard[] }): ReactElement {
  const present = designs.filter((design) => !isFileMissing(design));
  if (present.length === 0) return <ClearButton cards={designs} />;
  const files = present.length === 1 ? "file" : `${present.length} files`;
  function remove(): void {
    setSelectedElement(null);
    for (const design of designs) removeFrame(design.id);
  }
  async function deleteFiles(): Promise<void> {
    setSelectedElement(null);
    try {
      for (const design of present) await deleteDesign(iterationId(design.content)!);
      for (const design of designs) clearMissingCard(design.id);
    } catch (error) {
      showToast({ tone: "error", title: "Could not delete the design", description: error instanceof Error ? error.message : undefined });
    }
  }
  return (
    <>
      <Tooltip content={`Remove from canvas, keep the ${files}`}>
        <IconButton variant="quiet" size="compact" label="Remove from canvas" data-test="navigator-page-remove" onClick={remove}>
          <IconX size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
        </IconButton>
      </Tooltip>
      <DeleteButton label={`Delete the ${files}`} onDelete={() => void deleteFiles()} />
    </>
  );
}

/** Two designs made from one page have the same title. */
function numbered(titles: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return titles.map((title) => {
    const count = (seen.get(title) ?? 0) + 1;
    seen.set(title, count);
    return count === 1 ? title : `${title} ${count}`;
  });
}

export function PagesList(): ReactElement {
  const cards = useCanvasCards();
  const activePage = useActivePage();
  const selectedCardId = useSelectedCardId();
  const focusedCardId = useFocusedCardId();
  const config = useNudgeUiRuntimeConfig();
  const activeCardId = selectedCardId ?? focusedCardId;
  const onPage = (page: PageId): CanvasCard[] => cards.filter((card) => cardPage(card) === page);

  function open(page: PageId): void {
    if (page === activePage) return;
    setSelectedElement(null);
    openPage(page);
  }

  function openFrame(card: CanvasCard): void {
    if (card.id !== activeCardId) setSelectedElement(null);
    focusCard(card.id);
    if (getCanvasPresentation() === "canvas") revealCanvasCard(card.id);
  }

  function renderFrame(card: CanvasCard): ReactElement {
    const Icon = card.content.kind === "iteration" ? IconArtboard : IconFile;
    return (
      <li key={card.id}>
        <button
          type="button"
          className="navigator__item"
          data-test="navigator-frame"
          data-card-id={card.id}
          data-active={card.id === activeCardId ? "true" : undefined}
          aria-current={card.id === activeCardId ? "true" : undefined}
          onClick={() => openFrame(card)}
        >
          <Icon {...ICON} />
          <span className="navigator__item-label">{getCanvasCardLabel(card)}</span>
        </button>
      </li>
    );
  }

  const main = onPage(MAIN_PAGE);
  const designPages = [...new Set(cards.map(cardPage).filter(isDesignPage))];
  const designTitles = numbered(designPages.map(pageTitle));

  return (
    <ul className="navigator__list" data-test="navigator-pages">
      <PageRow page={MAIN_PAGE} title={MAIN_PAGE_TITLE} icon={<IconBolt {...ICON} />} active={activePage === MAIN_PAGE} onOpen={() => open(MAIN_PAGE)}>
        {main.map(renderFrame)}
      </PageRow>
      {designPages.map((page, index) => {
        const frames = onPage(page);
        return (
          <PageRow
            key={page}
            page={page}
            title={designTitles[index]!}
            icon={<IconArtboard {...ICON} />}
            active={activePage === page}
            onOpen={() => open(page)}
            actions={<DesignActions designs={frames.filter((card) => iterationId(card.content))} />}
          >
            {frames.map(renderFrame)}
          </PageRow>
        );
      })}
      {isDemoRuntime() ? null : <FlowPages cards={cards} activePage={activePage} activeCardId={activeCardId} />}
      {config.componentSheet === true ? (
        <PageRow
          page={COMPONENTS_PAGE}
          title={COMPONENTS_PAGE_TITLE}
          icon={<IconComponents {...ICON} />}
          active={activePage === COMPONENTS_PAGE}
          onOpen={() => {
            setSelectedElement(null);
            openComponentsPage(config.componentContracts);
            // Its list has a panel of its own.
            setInspectorTab("components");
          }}
        />
      ) : null}
    </ul>
  );
}

function FlowPages({ cards, activePage, activeCardId }: {
  readonly cards: readonly CanvasCard[];
  readonly activePage: PageId;
  readonly activeCardId: string | null;
}): ReactElement {
  const { flows, snapshotsSupported } = useFlows();
  const gone = [...new Set(cards.filter(isFileMissing).map(cardPage).filter(isFlowPage))];
  return (
    <>
      {flows.map((flow) => {
        const page = flowPage(flow.id);
        const active = activePage === page;
        const state = active ? flowStateOf(cards.find((card) => card.id === activeCardId)?.content) : undefined;
        return (
          <PageRow
            key={page}
            page={page}
            title={flow.title}
            icon={<IconRoute {...ICON} />}
            active={active}
            onOpen={() => {
              if (active) return;
              setSelectedElement(null);
              openFlowCards(flow);
            }}
            actions={active && snapshotsSupported ? (
              <Tooltip content={`Capture every state of ${flow.title} again`}>
                <IconButton variant="quiet" size="compact" label={`Refresh ${flow.title}`} data-test="flows-refresh" onClick={() => refreshFlowSnapshots(flow.id)}>
                  <IconRefresh size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
                </IconButton>
              </Tooltip>
            ) : undefined}
          >
            <FlowStates flow={flow} activeStateId={state?.stateId ?? null} />
          </PageRow>
        );
      })}
      {gone.map((page) => (
        <PageRow
          key={page}
          page={page}
          title={pageTitle(page)}
          icon={<IconRoute {...ICON} />}
          active={activePage === page}
          onOpen={() => {
            if (activePage === page) return;
            setSelectedElement(null);
            openPage(page);
          }}
          actions={<ClearButton cards={cards.filter((card) => cardPage(card) === page)} />}
        />
      ))}
    </>
  );
}
