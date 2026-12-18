import type { ReactElement } from "react";
import type { ResolvedProperty, TokenEntry } from "../../css/model/index.ts";
import type { SelectedElement } from "../selection/selectionStore.ts";
import type { EditTarget } from "../selection/editTarget.ts";
import type { StyleSelection } from "../selection/styleSelection.ts";
import { getNudgeUiTokenEntries } from "../runtime/runtimeConfig.ts";
import { SizeSection } from "./SizeSection.tsx";
import { LayoutModeRow, type LayoutAddAction } from "./LayoutModeRow.tsx";
import { GridContainerControls } from "./GridSection.tsx";
import { GridChildSection } from "./GridChildSection.tsx";
import { OFFSET_PRESETS, PositionControls, insetKindFor, showsPositionControls } from "./PositionControls.tsx";
import { MarginFieldIcon, SpacingField, projectSpacing, useSpacingVisibility } from "./SpacingField.tsx";
import {
  FlexAlignmentGrid,
  FlexGapField,
  FlexMainGapField,
  FlexWrapToggle,
  useComputedLayoutValue,
} from "./FlexControls.tsx";
import { useLayoutContext } from "./useLayoutContext.ts";
import { AddFlexWrapperButton, WrapToggle } from "../shell/WrapSelectionAction.tsx";
import { isPageTarget } from "../selection/pageTarget.ts";

export interface LayoutSectionProps {
  element: SelectedElement;
  selection?: StyleSelection | null;
  entries?: TokenEntry[];
  tokenRows?: ResolvedProperty[];
  onAfterEdit?: () => void;
}

export function LayoutSection(props: LayoutSectionProps): ReactElement {
  const { element, selection, entries, tokenRows = [], onAfterEdit } = props;
  const el = element.domElement;
  const editTarget: EditTarget = selection?.target ?? el;
  const allEntries = entries ?? getNudgeUiTokenEntries();
  const { revision, notifyAfterEdit, isFlexContainer, isGridContainer, isFlexChild, isGridChild, position } = useLayoutContext(el, selection);
  const common = { domElement: el, editTarget, selection, revision, onAfterEdit: notifyAfterEdit };
  const spacing = projectSpacing(el, selection, tokenRows);
  const spacingProps = { domElement: el, editTarget, selection, entries: allEntries, tokenRows, onAfterEdit: notifyAfterEdit };
  const showPosition = showsPositionControls(el, position);
  const elements = selection?.domElements ?? [el];
  const marginVisibility = useSpacingVisibility("margin", spacing.margin, elements);
  const insetVisibility = useSpacingVisibility("inset", spacing.inset, elements);
  const insetKind = insetKindFor(selection, position);
  const addActions: LayoutAddAction[] = [
    { key: "margin", label: "Add margin", icon: <MarginFieldIcon />, disabled: marginVisibility.visible, onAdd: marginVisibility.show },
    ...(insetKind ? [{ key: "inset", label: "Add inset", disabled: insetVisibility.visible, onAdd: insetVisibility.show }] : []),
  ];
  const childPlacement = isGridChild
    ? { kind: "grid" as const, controls: <GridChildSection {...common} /> }
    : null;

  const pageTarget = isPageTarget(el);
  return (
    <>
      <div className="editor" data-test="size-section">
        <div className="editor__title">Size</div>
        <SizeSection
          domElement={el}
          editTarget={editTarget}
          selection={selection}
          entries={allEntries}
          tokenRows={tokenRows}
          onAfterEdit={notifyAfterEdit}
          childPlacement={childPlacement}
        />
      </div>
      <div className="editor" data-test="layout-section">
        <div className="editor__title-row">
          <div className="editor__title">Layout</div>
          {pageTarget || elements.length > 1 ? null : <WrapToggle element={el} />}
        </div>
        <div className="layout">
          {!pageTarget && elements.length > 1 ? <AddFlexWrapperButton elements={elements} /> : null}
          <div className="layout__display-group">
            <LayoutModeRow
              {...common}
              isFlexContainer={isFlexContainer}
              isGridContainer={isGridContainer}
              isFlexChild={isFlexChild}
              isGridChild={isGridChild}
              addActions={addActions}
            />
            {isFlexContainer ? <FlexContainerControls {...common} entries={allEntries} tokenRows={tokenRows} /> : null}
            {isGridContainer ? <GridContainerControls {...common} entries={allEntries} tokenRows={tokenRows} /> : null}
            <SpacingField
              property="padding"
              showLabel={false}
              projection={spacing.padding}
              {...spacingProps}
            />
          </div>
          <SpacingField property="margin" projection={spacing.margin} visibility={marginVisibility} {...spacingProps} />
          {showPosition ? <PositionControls {...common} /> : null}
          {insetKind ? (
            <SpacingField
              property="inset"
              projection={spacing.inset}
              visibility={insetVisibility}
              suggestions={insetKind === "anchored" ? OFFSET_PRESETS : undefined}
              {...spacingProps}
            />
          ) : null}
        </div>
      </div>
    </>
  );
}

interface FlexContainerControlsProps {
  domElement: HTMLElement;
  editTarget: EditTarget;
  selection?: StyleSelection | null;
  entries: TokenEntry[];
  tokenRows: ResolvedProperty[];
  revision: number;
  onAfterEdit: () => void;
}

function FlexContainerControls({ entries, tokenRows, ...common }: FlexContainerControlsProps): ReactElement {
  const { domElement, selection, revision } = common;
  const [flexDirection] = useComputedLayoutValue(domElement, "flex-direction", "row", revision);
  const [flexWrap] = useComputedLayoutValue(domElement, "flex-wrap", "nowrap", revision);
  const selectedDirection = selection?.getProperty("flex-direction")?.value;
  const selectedWrap = selection?.getProperty("flex-wrap")?.value;
  const mixedDirection = selectedDirection?.kind === "mixed";
  const sharedDirection = selectedDirection?.kind === "common" ? selectedDirection.value : flexDirection;
  const sharedWrap = selectedWrap?.kind === "common" ? selectedWrap.value : flexWrap;
  const isWrapped = mixedDirection || selectedWrap?.kind === "mixed" || sharedWrap !== "nowrap";
  const mainGap = !mixedDirection && sharedDirection.startsWith("column") ? "row-gap" : "column-gap";
  const lineGap = mainGap === "row-gap" ? "column-gap" : "row-gap";

  return (
    <div className="layout__flex" data-test="layout-flex-container">
      {mixedDirection ? (
        <div className="layout__alignment-grid" data-test="layout-flex-axis-mixed">
          Choose a shared flex direction to edit physical alignment.
        </div>
      ) : (
        <FlexAlignmentGrid {...common} />
      )}
      <div className="layout__flex-gaps" data-test="layout-gap">
        <FlexMainGapField property={mainGap} entries={entries} tokenRows={tokenRows} {...common} />
        {isWrapped ? <FlexGapField property={lineGap} entries={entries} tokenRows={tokenRows} {...common} /> : null}
      </div>
      <div className="layout__flex-toggles">
        <FlexWrapToggle {...common} />
      </div>
    </div>
  );
}
