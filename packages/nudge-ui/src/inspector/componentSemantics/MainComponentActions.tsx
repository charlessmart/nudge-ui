import type { ReactElement } from "react";
import { Menu } from "@base-ui/react/menu";
import { IconArrowBarToUp, IconComponents } from "@tabler/icons-react";
import { useChanges } from "../drafts/store.ts";
import { openComponent } from "../library/openComponent.ts";
import { useNudgeUiRuntimeConfig } from "../runtime/useRuntimeConfig.ts";
import type { SelectedElement } from "../selection/selectionStore.ts";
import { isComponentSheet } from "../selection/sourceSite.ts";
import { variantChoicesForCell, type VariantChoice } from "../shell/variantScopeState.ts";
import { Button } from "../ui/Button.tsx";
import { usePortalContainer } from "../ui/portalContainer.ts";
import { showToast } from "../ui/Toast.tsx";
import { useComponentProps } from "./ComponentPropsSection.tsx";
import { editsToThisUse, mainComponentOf, pushToMainComponent } from "./mainComponent.ts";
import type { ComponentContract } from "./types.ts";

function PushToComponentButton({ element, component }: { readonly element: HTMLElement; readonly component: ComponentContract }): ReactElement | null {
  const changes = useChanges();
  const portalContainer = usePortalContainer();
  if (editsToThisUse(element, changes).length === 0) return null;
  const choices = variantChoicesForCell(element, [component], component.name);
  const push = ({ scope }: Pick<VariantChoice, "scope">) => {
    if (pushToMainComponent(element, component, scope)) showToast({ title: `Pushed to ${component.name}` });
  };
  const button = (
    <Button
      variant="secondary"
      className="main-component-action"
      data-test="push-to-component"
      onClick={choices.length > 1 ? undefined : () => push({ scope: null })}
    >
      <IconArrowBarToUp size="var(--icon-size-small)" stroke={1.8} aria-hidden="true" />
      <span>Push changes to {component.name}</span>
    </Button>
  );
  if (choices.length === 1) return button;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger render={button} />
      <Menu.Portal container={portalContainer}>
        <Menu.Positioner className="inspector-popover__positioner" side="bottom" align="start" sideOffset={4}>
          <Menu.Popup className="inspector-popover__popup inspector-popover__menu" data-test="push-to-component-menu">
            {choices.map((choice) => (
              <Menu.Item key={choice.id} className="inspector-popover__menu-item" data-test="push-to-component-choice" onClick={() => push(choice)}>
                {choice.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function MainComponentActions({ selected, onEdit = openComponent }: {
  readonly selected: SelectedElement;
  readonly onEdit?: (component: ComponentContract) => void;
}): ReactElement | null {
  const props = useComponentProps(selected);
  const { componentSheet } = useNudgeUiRuntimeConfig();
  const drawnBy = mainComponentOf(selected);
  const component = drawnBy ?? props?.target.contract;
  if (!component || isComponentSheet(selected.domElement.ownerDocument)) return null;
  return (
    <>
      {drawnBy ? <PushToComponentButton element={selected.domElement} component={drawnBy} /> : null}
      {componentSheet === true ? (
        <Button variant="raised" className="main-component-action" data-test="edit-main-component" onClick={() => onEdit(component)}>
          <IconComponents size="var(--icon-size-small)" stroke={1.8} aria-hidden="true" />
          <span>Edit main component</span>
        </Button>
      ) : null}
    </>
  );
}
