import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { IconArrowBackUp, IconChevronDown } from "@tabler/icons-react";
import {
  isComponentChange,
  isElementChange,
  isTextContentChange,
  isTokenChange,
  type ChangeRecord,
} from "../changes/types.ts";
import { useChanges, revertChange } from "../drafts/store.ts";
import { StaleChangeIndicator } from "../canvas/StaleChangeIndicator.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { portalContainer } from "../ui/portalContainer.ts";
import { Tooltip } from "../ui/Tooltip.tsx";
import { presentChange, type ChangePresentation } from "../changes/presentation.ts";
import {
  getStructuralChanges,
  getStructuralChangeDiagnostics,
  getStructuralDiagnosticRevision,
  revertStructuralChange,
  subscribeStructuralChanges,
  subscribeStructuralDiagnostics,
  type StructuralChange,
  type StructuralChangeDiagnostic,
} from "../projection/structuralProjection.ts";
import {
  getRenderedInstanceChangeDiagnostics,
  getRenderedInstanceDiagnosticRevision,
  subscribeRenderedInstanceDiagnostics,
} from "../projection/renderedInstance.ts";
import {
  getTextContentChangeDiagnostics,
  getTextProjectionDiagnosticRevision,
  subscribeTextProjectionDiagnostics,
} from "../projection/textProjection.ts";
import { countPromptChanges } from "../prompt/generatePrompt.ts";
import { isWrapperRef, WRAPPER_LABEL } from "../changes/wrapperIdentity.ts";

interface Group {
  key: string;
  label: string;
  changes: ChangeRecord[];
}

function groupChanges(changes: ChangeRecord[]): Group[] {
  const map = new Map<string, Group>();
  for (const change of changes) {
    const presentation = presentChange(change);
    const key = presentation.groupKey;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        label: presentation.groupLabel,
        changes: [],
      };
      map.set(key, group);
    }
    group.changes.push(change);
  }
  return Array.from(map.values());
}

function structuralParentLabel(change: Extract<StructuralChange, { kind: "move" }>, side: "source" | "destination"): string {
  const parent = side === "source" ? change.source.parent : change.destination.parent;
  const tag = side === "source" ? change.presentation.sourceParentTag : change.presentation.destinationParentTag;
  return isWrapperRef(parent) ? WRAPPER_LABEL : `${parent.sourceSite.cid} (${tag})`;
}

function structuralParentIdentityKey(ref: Extract<StructuralChange, { kind: "move" }>["source"]["parent"]): string {
  const { sourceSite, locator } = ref;
  return JSON.stringify([
    sourceSite.cid,
    sourceSite.src,
    locator.occurrence,
    locator.props,
    locator.ariaLabel ?? null,
  ]);
}

interface StructuralRowText {
  cid: string;
  target: string;
  action: string;
  operation: string;
  before: string;
  after: string;
}

function structuralRowText(change: StructuralChange): StructuralRowText {
  if (change.kind === "wrap") {
    const count = change.targets.length;
    return {
      cid: change.parent.sourceSite.cid,
      target: WRAPPER_LABEL,
      action: "Added",
      operation: "Wrap in DOM",
      before: `${count} ${count === 1 ? "element" : "elements"} in ${change.parentTag}`,
      after: "Wrapped",
    };
  }
  if (change.kind === "unwrap") {
    const cid = change.target.sourceSite.cid;
    const count = change.children.length;
    return {
      cid,
      target: cid,
      action: "Removed wrapper",
      operation: "Unwrap in DOM",
      before: `${count} ${count === 1 ? "element" : "elements"} in ${change.targetTag}`,
      after: `In ${change.parentTag}`,
    };
  }
  if (change.kind === "delete") {
    const cid = change.target.sourceSite.cid;
    return { cid, target: cid, action: "Deleted", operation: "Delete from DOM", before: "Visible", after: "Removed" };
  }
  const cid = change.target.sourceSite.cid;
  const sameParent = structuralParentIdentityKey(change.source.parent) === structuralParentIdentityKey(change.destination.parent);
  return {
    cid,
    target: cid,
    action: "Moved",
    operation: "Move in DOM",
    before: sameParent
      ? `${change.presentation.sourceParentTag} position ${change.presentation.fromIndex + 1}`
      : `${structuralParentLabel(change, "source")} position ${change.presentation.fromIndex + 1}`,
    after: sameParent
      ? `${change.presentation.destinationParentTag} position ${change.presentation.toIndex + 1}`
      : `${structuralParentLabel(change, "destination")} position ${change.presentation.toIndex + 1}`,
  };
}

function structuralReasonLabel(reason: NonNullable<StructuralChangeDiagnostic["reason"]>): string {
  switch (reason) {
    case "target": return "target address";
    case "source-parent": return "source parent address";
    case "destination-parent": return "destination parent address";
    case "anchor": return "destination anchor";
    case "illegal-destination": return "illegal destination";
    case "react-override": return "React override";
  }
}

function structuralDiagnosticText(diagnostic: StructuralChangeDiagnostic): string {
  return `${diagnostic.document}: ${diagnostic.status}${diagnostic.reason ? ` (${structuralReasonLabel(diagnostic.reason)})` : ""}`;
}

function changeTargetLabel(change: ChangeRecord, presentation: ChangePresentation): string {
  if (isComponentChange(change)) return change.target.componentName;
  if (isTextContentChange(change)) return change.target.sourceSite.cid;
  if (isTokenChange(change)) return change.tokenName;
  return presentation.groupLabel;
}

function changeActionLabel(change: ChangeRecord, presentation: ChangePresentation): string {
  if (isTextContentChange(change)) return "Changed text";
  return `Changed ${presentation.propertyLabel}`;
}

function RevertButton({
  dataTest,
  dataProperty,
  onClick,
  disabled,
  label = "Revert change",
  tooltip = "Revert",
}: {
  readonly dataTest: string;
  readonly dataProperty?: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly tooltip?: string;
}): ReactElement {
  return (
    <Tooltip content={tooltip} stableTrigger>
      <IconButton
        variant="quiet"
        size="compact"
        className="changes__revert"
        data-test={dataTest}
        data-property={dataProperty}
        label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <IconArrowBackUp
          size="var(--icon-size-small)"
          stroke="var(--icon-stroke-width)"
          aria-hidden="true"
        />
      </IconButton>
    </Tooltip>
  );
}

/** "No changes", "1 change", "3 changes". */
export function changesLabel(total: number): string {
  if (total === 0) return "No changes";
  return `${total} ${total === 1 ? "change" : "changes"}`;
}

/**
 * The count of pending changes beside the copy button; it opens a list of them, each with its own revert. The list
 * spans the whole prompt row it sits in.
 */
export function ChangesMenu(): ReactElement {
  const changes = useChanges();
  const structuralChanges = useSyncExternalStore(
    subscribeStructuralChanges,
    getStructuralChanges,
    getStructuralChanges,
  );
  // Diagnostics update independently of structural state, so they need their own subscriptions.
  useSyncExternalStore(
    subscribeStructuralDiagnostics,
    getStructuralDiagnosticRevision,
    getStructuralDiagnosticRevision,
  );
  useSyncExternalStore(
    subscribeRenderedInstanceDiagnostics,
    getRenderedInstanceDiagnosticRevision,
    getRenderedInstanceDiagnosticRevision,
  );
  useSyncExternalStore(
    subscribeTextProjectionDiagnostics,
    getTextProjectionDiagnosticRevision,
    getTextProjectionDiagnosticRevision,
  );
  const groups = useMemo(() => groupChanges(changes), [changes]);
  const total = countPromptChanges(changes, structuralChanges);

  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Reverting the last change leaves nothing to list.
  useEffect(() => {
    if (total === 0) setOpen(false);
  }, [total]);

  return (
    <BasePopover.Root open={open} onOpenChange={setOpen}>
      <BasePopover.Trigger
        ref={triggerRef}
        className="changes-menu__trigger"
        data-test="changes-toggle"
        disabled={total === 0}
      >
        <span className="changes-menu__label" data-test="changes-count">{changesLabel(total)}</span>
        <IconChevronDown size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
      </BasePopover.Trigger>
      {/* Kept mounted while closed, so the list (and what tests read of it) is there whenever there are changes. */}
      {total > 0 ? <BasePopover.Portal container={portalContainer()} keepMounted>
        <BasePopover.Positioner
          className="inspector-popover__positioner"
          anchor={() => triggerRef.current?.closest(".copy-prompt__row") ?? triggerRef.current}
          side="bottom"
          align="start"
          sideOffset={6}
        >
          <BasePopover.Popup className="inspector-popover__popup changes" data-test="changes-log" aria-label="Changes">
          {groups.length === 0 && structuralChanges.length === 0 ? (
            <div className="changes__empty" data-test="changes-empty">
              No changes yet
            </div>
          ) : (
            <>
              {groups.map((group) => (
                <div className="changes__group" data-test="changes-group" key={group.key} data-cid={group.label}>
                  {group.changes.map((change, i) => {
                    const presentation = presentChange(change);
                    const instanceDiagnostics = isElementChange(change) && change.scope === "rendered-instance"
                      && change.instanceOverride
                      ? getRenderedInstanceChangeDiagnostics(change.instanceOverride.id)
                      : [];
                    const textDiagnostics = change.kind === "text-content"
                      ? getTextContentChangeDiagnostics(change.id)
                      : [];
                    return (
                      <div className="changes__row" data-test="change-row" key={`${group.key}\u0000${presentation.property}\u0000${i}`} data-property={presentation.property}>
                        <div className="changes__summary">
                          <span className="changes__target" data-test="change-target">
                            {changeTargetLabel(change, presentation)}
                          </span>
                          <span className="changes__action" data-test="change-action">
                            {changeActionLabel(change, presentation)}
                          </span>
                        </div>
                        <span className="changes__metadata" aria-hidden="true">
                          <span className="changes__prop">{presentation.propertyLabel}</span>
                          <span className="changes__value">
                            <span className="changes__before">{presentation.before}</span>
                            <span className="changes__arrow">→</span>
                            <span className="changes__after">{presentation.after}</span>
                          </span>
                          {presentation.scope ? (
                            <span className="changes__scope" data-test="change-scope">
                              {presentation.scope === "source-site" ? "All outputs at source site" : "This rendered item only"}
                            </span>
                          ) : null}
                          {presentation.evidence ? (
                            <span className="changes__evidence" data-test="change-evidence">{presentation.evidence}</span>
                          ) : null}
                          <StaleChangeIndicator change={change} />
                          {instanceDiagnostics.map((diagnostic) => (
                            <span
                              className="changes__diagnostic"
                              data-test="instance-diagnostic"
                              data-document={diagnostic.document}
                              data-status={diagnostic.status}
                              key={`${diagnostic.document}:${diagnostic.status}`}
                            >
                              {diagnostic.document}: {diagnostic.status}
                            </span>
                          ))}
                          {textDiagnostics.map((diagnostic) => (
                            <span
                              className="changes__diagnostic"
                              data-test="text-projection-diagnostic"
                              data-document={diagnostic.document}
                              data-status={diagnostic.status}
                              key={`${diagnostic.document}:${diagnostic.status}`}
                            >
                              {diagnostic.document}: {diagnostic.status}
                            </span>
                          ))}
                        </span>
                        <RevertButton
                          dataTest="change-revert"
                          dataProperty={presentation.property}
                          onClick={() => revertChange(change)}
                        />
                      </div>
                    );
                  })}
                </div>
              ))}
              {structuralChanges.map((change) => {
                const text = structuralRowText(change);
                return (
                  <div className="changes__group" data-test="dom-change" key={change.id} data-cid={text.cid}>
                    <div className="changes__row" data-test="dom-change-row" data-action={change.kind}>
                      <div className="changes__summary">
                        <span className="changes__target" data-test="structural-target">
                          {text.target}
                        </span>
                        <span className="changes__action" data-test="structural-action">
                          {text.action}
                        </span>
                      </div>
                      <span className="changes__metadata" aria-hidden="true">
                        <span className="changes__source-site" data-test="structural-source-site">Source site: {text.cid}</span>
                        <span className="changes__prop">{text.operation}</span>
                      <span className="changes__value">
                        <span className="changes__before">{text.before}</span>
                        <span className="changes__arrow">→</span>
                        <span className="changes__after">{text.after}</span>
                      </span>
                      <span className="changes__scope" data-test="structural-scope">This rendered item only</span>
                      {getStructuralChangeDiagnostics(change.id).map((diagnostic) => (
                        <span
                          className="changes__diagnostic"
                          data-test="structural-diagnostic"
                          data-document={diagnostic.document}
                          data-status={diagnostic.status}
                          data-reason={diagnostic.reason}
                          key={`${diagnostic.document}:${diagnostic.status}:${diagnostic.reason ?? ""}`}
                        >
                          {structuralDiagnosticText(diagnostic)}
                        </span>
                      ))}
                      </span>
                      <RevertButton
                        dataTest="dom-change-revert"
                        onClick={() => revertStructuralChange(change.id)}
                      />
                    </div>
                  </div>
                );
              })}
            </>
          )}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal> : null}
    </BasePopover.Root>
  );
}
