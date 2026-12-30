import type { CSSProperties, ReactNode } from "react";
import { IconBoltFilled, IconCopy, IconUnlink } from "@tabler/icons-react";
import { useRevealOnce } from "./FeatureBento";
import "./CanvasStories.css";

type Screen = "plans" | "columns" | "feature" | "rows" | "cart" | "form" | "payment" | "success" | "error";

const blockCounts: Record<Screen, number> = { plans: 2, columns: 3, feature: 3, rows: 3, cart: 2, form: 3, payment: 2, success: 1, error: 2 };

function Frame({ label, screen, live = false, selected = false }: { label: string; screen: Screen; live?: boolean; selected?: boolean }): ReactNode {
  return (
    <div className="cs-frame" data-selected={selected}>
      <span className="cs-frame-label">
        {live ? <IconBoltFilled className="cs-frame-live" size={9} /> : null}
        <span>{label}</span>
      </span>
      <div className={`cs-screen cs-screen--${screen}`}>
        <span className="cs-line" style={{ width: "60%" }} />
        <span className="cs-line" style={{ width: "36%" }} />
        <span className="cs-blocks">
          {Array.from({ length: blockCounts[screen] }, (_, index) => <span className="cs-block" key={index} />)}
        </span>
        <span className="cs-action" />
      </div>
    </div>
  );
}

function IterationsArt(): ReactNode {
  return (
    <div className="cs-art cs-art--iterations" aria-hidden="true">
      <Frame label="/pricing" screen="plans" live />
      <span className="cs-unlink">
        <span className="cs-unlink-button"><IconUnlink size={12} stroke={1.75} />Unlink</span>
        <span className="cs-arrow" />
      </span>
      <Frame label="Pricing" screen="columns" />
      <Frame label="Pricing 2" screen="rows" />
      <Frame label="Pricing 3" screen="feature" selected />
      <span className="cs-copy"><IconCopy size={12} stroke={1.75} />Copy prompt for live app</span>
    </div>
  );
}

function FlowsArt(): ReactNode {
  return (
    <div className="cs-art cs-art--flows" aria-hidden="true">
      <Frame label="Cart" screen="cart" />
      <span className="cs-step"><span className="cs-arrow" /></span>
      <Frame label="Details" screen="form" />
      <span className="cs-step"><span className="cs-arrow" /></span>
      <Frame label="Payment" screen="payment" />
      <span className="cs-step"><span className="cs-arrow" /></span>
      <Frame label="Order placed" screen="success" />
      <span className="cs-ask">Map the checkout flow, and include when the card is declined</span>
      <span className="cs-branch" />
      <Frame label="Card declined" screen="error" />
    </div>
  );
}

const stories: ReadonlyArray<{ id: string; title: string; description: string; art: ReactNode }> = [
  {
    id: "iterations",
    title: "HTML artifacts for iteration",
    description: "For more exploratory UI work, unlink your app to edit the static HTML. Easier for more major changes.",
    art: <IterationsArt />,
  },
  {
    id: "flows",
    title: "Map your flows",
    description: "Ask your agent to map your flows. Nudge opens them as live pages on the canvas.",
    art: <FlowsArt />,
  },
];

export function CanvasStories(): ReactNode {
  const { ref, isVisible } = useRevealOnce();

  return (
    <div className="cs" ref={ref} data-visible={isVisible}>
      {stories.map(({ id, title, description, art }, index) => (
        <article
          className="cs-story"
          key={id}
          // SAFETY: Custom property keys are absent from React's CSSProperties, so object literals carrying them require a cast.
          style={{ "--cs-index": index } as CSSProperties}
        >
          <div className="cs-copy-column">
            <h3 className="cs-title">{title}</h3>
            <p className="cs-description">{description}</p>
          </div>
          {art}
        </article>
      ))}
    </div>
  );
}
