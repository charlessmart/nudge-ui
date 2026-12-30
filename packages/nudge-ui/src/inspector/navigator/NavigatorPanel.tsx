import { useId, useSyncExternalStore, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { IconChevronDown } from "@tabler/icons-react";
import { getActiveCanvasDocument } from "../canvas/activeCanvasDocument.ts";
import { isPageSurface } from "../canvas/pageSurface.ts";
import { getLivePage } from "../livePage/livePage.ts";
import { getFrameRegistryVersion, subscribeFrameRegistry } from "../canvas/projection.ts";
import { FlowFramesStyle } from "../flows/FlowFrames.tsx";
import { LayerTree } from "../layers/LayerTree.tsx";
import { LAYER_INDENT } from "../layers/LayerRow.tsx";
import { FramesList } from "./FramesSection.tsx";
import { toggleCollapsed, useCollapsed } from "./collapseStore.ts";

interface CollapsibleSectionProps {
  readonly id: "frames" | "layers";
  readonly title: string;
  readonly className: string;
  readonly children: ReactNode;
}

function CollapsibleSection({ id, title, className, children }: CollapsibleSectionProps): ReactElement {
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
      </header>
      <div id={bodyId} className="navigator__section-body" hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

export function FramesView(): ReactElement {
  useSyncExternalStore(subscribeFrameRegistry, getFrameRegistryVersion);
  const hasCanvas = !isPageSurface() || getLivePage() !== null;

  return (
    <div className="navigator__frames-view" style={{ "--tree-indent": `${LAYER_INDENT}px` } as CSSProperties}>
      {hasCanvas ? (
        <CollapsibleSection id="frames" title="Frames" className="navigator__section--frames">
          <FlowFramesStyle />
          <FramesList />
        </CollapsibleSection>
      ) : null}
      <CollapsibleSection id="layers" title="Layers" className="navigator__section--layers">
        <LayerTree doc={getActiveCanvasDocument()} />
      </CollapsibleSection>
    </div>
  );
}
