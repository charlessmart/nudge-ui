import { useId, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { IconChevronDown } from "@tabler/icons-react";
import { getActiveCanvasDocument } from "../canvas/activeCanvasDocument.ts";
import { isPageSurface } from "../canvas/pageSurface.ts";
import { getLivePage } from "../livePage/livePage.ts";
import { getFrameRegistryVersion, subscribeFrameRegistry } from "../canvas/projection.ts";
import { AddFlowIntro, FlowFramesStyle, FlowProblems, FlowsIntro } from "../flows/FlowFrames.tsx";
import { LayerTree } from "../layers/LayerTree.tsx";
import { isDemoRuntime } from "../runtime/runtimeConfig.ts";
import { AddPageMenu } from "./AddPageMenu.tsx";
import { PagesList } from "./PagesSection.tsx";
import { toggleCollapsed, useCollapsed } from "./collapseStore.ts";

interface CollapsibleSectionProps {
  readonly id: "pages" | "layers";
  readonly title: string;
  readonly className: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

function CollapsibleSection({ id, title, className, actions, children }: CollapsibleSectionProps): ReactElement {
  const collapsed = useCollapsed(`section:${id}`);
  const bodyId = useId();
  return (
    <section className={`navigator__section ${className}`} data-collapsed={collapsed ? "true" : undefined}>
      <header className="navigator__section-header">
        <h3 className="navigator__section-title">
          <button
            type="button"
            className="navigator__section-toggle"
            data-test={`navigator-section-toggle-${id}`}
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            onClick={() => toggleCollapsed(`section:${id}`)}
          >
            <IconChevronDown className="navigator__section-chevron" size={10} stroke={2} aria-hidden="true" />
            {title}
          </button>
        </h3>
        {actions}
      </header>
      <div id={bodyId} className="navigator__section-body" hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

export function FramesView(): ReactElement {
  useSyncExternalStore(subscribeFrameRegistry, getFrameRegistryVersion);
  const flowsEnabled = !isDemoRuntime();
  const hasCanvas = !isPageSurface() || getLivePage() !== null;

  return (
    <div className="navigator__frames-view">
      {hasCanvas && flowsEnabled ? <FlowsIntro /> : null}
      {hasCanvas ? (
        <CollapsibleSection
          id="pages"
          title="Pages"
          className="navigator__section--pages"
          actions={<AddPageMenu>{flowsEnabled ? (close) => <AddFlowIntro onCopied={close} /> : undefined}</AddPageMenu>}
        >
          <FlowFramesStyle />
          <PagesList />
          {flowsEnabled ? <FlowProblems /> : null}
        </CollapsibleSection>
      ) : null}
      <CollapsibleSection id="layers" title="Layers" className="navigator__section--layers">
        <LayerTree doc={getActiveCanvasDocument()} />
      </CollapsibleSection>
    </div>
  );
}
