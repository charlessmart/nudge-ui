import { describe, expect, it } from "vitest";
import type { ComponentContract } from "../componentSemantics/types.ts";
import { buildProjectTree, groupLibraryComponents, hiddenLibraryComponents, searchResults } from "./componentLibrary.ts";

function contract(componentId: string, name: string, file: string, options: string[] = []): ComponentContract {
  return {
    componentId,
    name,
    file,
    props: options.length ? [{ name: "variant", control: "select", options, optional: true }] : [],
    provenance: "typescript",
  };
}

describe("groupLibraryComponents", () => {
  const contracts = [
    contract("src/ds/Button.tsx#Button", "Button", "src/ds/Button.tsx", ["primary", "secondary"]),
    contract("src/ds/Badge.tsx#Badge", "Badge", "src/ds/Badge.tsx"),
    contract("react#Suspense", "Suspense", "react"),
    contract("thinking-orbs#ThinkingOrb", "ThinkingOrb", "thinking-orbs", ["idle", "busy", "done"]),
    contract("src/ds/Button.tsx#Button", "Button", "src/ds/Button.tsx", ["primary", "secondary"]),
  ];

  it("groups project components by folder and packages by module", () => {
    expect(groupLibraryComponents(contracts)).toEqual([
      {
        id: "src/ds",
        label: "src/ds",
        kind: "project",
        components: [
          { componentId: "src/ds/Badge.tsx#Badge", name: "Badge", source: "src/ds/Badge.tsx", variantCount: 1, hidden: false, parts: [] },
          { componentId: "src/ds/Button.tsx#Button", name: "Button", source: "src/ds/Button.tsx", variantCount: 2, hidden: false, parts: [] },
        ],
      },
      {
        id: "thinking-orbs",
        label: "thinking-orbs",
        kind: "package",
        components: [{ componentId: "thinking-orbs#ThinkingOrb", name: "ThinkingOrb", source: "thinking-orbs", variantCount: 3, hidden: false, parts: [] }],
      },
    ]);
  });

  it("lists project folders before packages", () => {
    const groups = groupLibraryComponents([
      contract("lucide-react#XIcon", "XIcon", "lucide-react"),
      contract("src/ui/Card.tsx#Card", "Card", "src/ui/Card.tsx"),
    ]);
    expect(groups.map((group) => group.label)).toEqual(["src/ui", "lucide-react"]);
  });

  it("filters by name case-insensitively", () => {
    expect(groupLibraryComponents(contracts, { query: "  bUT " }).flatMap((group) => group.components.map((component) => component.name)))
      .toEqual(["Button"]);
  });
});

describe("buildProjectTree", () => {
  it("collapses single-child chains and single-component folders", () => {
    const groups = groupLibraryComponents([
      contract("app/components/Navigation/NavItem/NavItem#NavItem", "NavItem", "app/components/Navigation/NavItem/NavItem.tsx"),
      contract("app/components/Navigation/Footer/Footer#Footer", "Footer", "app/components/Navigation/Footer/Footer.tsx"),
      contract("app/components/Navigation/TopBar#TopBar", "TopBar", "app/components/Navigation/TopBar.tsx"),
      contract("app/components/PlayButton/PlayButton#PlayButton", "PlayButton", "app/components/PlayButton/PlayButton.tsx"),
      contract("thinking-orbs#ThinkingOrb", "ThinkingOrb", "thinking-orbs"),
    ]);
    const [top] = buildProjectTree(groups);
    expect(top?.label).toBe("app/components");
    expect(top?.count).toBe(4);
    expect(top?.components.map((component) => component.name)).toEqual(["PlayButton"]);
    expect(top?.folders.map((folder) => [folder.label, folder.components.map((component) => component.name)])).toEqual([
      ["Navigation", ["Footer", "NavItem", "TopBar"]],
    ]);
  });
});

describe("library roles", () => {
  const wrapper = { ...contract("src/theme#ThemeProvider", "ThemeProvider", "src/theme.tsx"), role: "wrapper" as const };
  const contracts = [
    wrapper,
    { ...contract("@liveblocks/react#RoomProvider", "RoomProvider", "@liveblocks/react"), role: "wrapper" as const },
    contract("src/ui/Card#Card", "Card", "src/ui/Card.tsx"),
    contract("app/(shop)/cart/page#CartPage", "CartPage", "app/(shop)/cart/page.tsx"),
    contract("app/layout#RootLayout", "RootLayout", "app/layout.tsx"),
    contract("app/routes/settings#Settings", "Settings", "app/routes/settings.tsx"),
    contract("app/components/Nav#Nav", "Nav", "app/components/Nav.tsx"),
  ];

  it("hides wrappers unless asked and lists them apart", () => {
    const names = (options = {}): string[] =>
      groupLibraryComponents(contracts, options).flatMap((group) => group.components.map((component) => component.name));
    expect(names()).not.toContain("ThemeProvider");
    expect(names()).not.toContain("RoomProvider");
    expect(names({ includeWrappers: true })).toEqual(expect.arrayContaining(["ThemeProvider", "RoomProvider"]));
    expect(hiddenLibraryComponents([...contracts, wrapper])).toHaveLength(2);
  });

  it("separates route pages and layouts from components", () => {
    const groups = groupLibraryComponents(contracts);
    expect(groups.map((group) => [group.kind, group.label])).toEqual([
      ["project", "app/components"],
      ["project", "src/ui"],
      ["page", "app"],
      ["page", "app/(shop)/cart"],
      ["page", "app/routes"],
    ]);
    const pages = buildProjectTree(groups, "page");
    expect(pages.map((folder) => [folder.id, folder.label, folder.count])).toEqual([["page:app", "app", 3]]);
    const projectNames = buildProjectTree(groups).flatMap((folder) => folder.components.map((component) => component.name));
    expect(projectNames).toEqual(["Card", "Nav"]);
  });
});

describe("library visibility", () => {
  const provider: ComponentContract = { ...contract("pkg#SettingsProvider", "SettingsProvider", "pkg", ["a", "b"]), role: "wrapper" };
  const typedLookalike = contract("pkg#ErrorBoundary", "ErrorBoundary", "pkg", ["a", "b"]);
  const manifestLookalike: ComponentContract = { ...contract("pkg#RoomProvider", "RoomProvider", "pkg", ["a", "b"]), provenance: "package-manifest" };
  const card = contract("src/ui/Card#Card", "Card", "src/ui/Card.tsx", ["a", "b"]);
  const all = [provider, typedLookalike, manifestLookalike, card];
  const names = (options = {}): string[] =>
    groupLibraryComponents(all, options).flatMap((group) => group.components.map((component) => component.name)).sort();

  it("trusts a contract's own role, and a name only where no types were read", () => {
    expect(names()).toEqual(["Card", "ErrorBoundary"]);
    expect(hiddenLibraryComponents(all).map((component) => component.name)).toEqual(["RoomProvider", "SettingsProvider"]);
  });

  it("lets the user hide a detected component and restore a detected wrapper", () => {
    const visibility = { hidden: ["src/ui/Card#Card"], shown: ["pkg#SettingsProvider"] };
    expect(names({ visibility })).toEqual(["ErrorBoundary", "SettingsProvider"]);
    expect(hiddenLibraryComponents(all, visibility).map((component) => component.name)).toEqual(["Card", "RoomProvider"]);
  });

  it("marks hidden components when they are listed", () => {
    const listed = groupLibraryComponents(all, { includeWrappers: true, visibility: { hidden: ["src/ui/Card#Card"] } })
      .flatMap((group) => group.components);
    expect(listed.filter((component) => component.hidden).map((component) => component.name).sort())
      .toEqual(["Card", "RoomProvider", "SettingsProvider"]);
  });

  it("prefers hidden when a component is in both lists", () => {
    expect(names({ visibility: { hidden: ["src/ui/Card#Card"], shown: ["src/ui/Card#Card"] } })).toEqual(["ErrorBoundary"]);
  });
});

describe("component parts", () => {
  const file = (path: string, ...names: string[]): ComponentContract[] => names.map((name) => contract(`${path}#${name}`, name, path));
  const all = [
    ...file("src/ui/alert.tsx", "AlertTitle", "Alert"),
    ...file("src/ui/alert-dialog.tsx", "AlertDialogFooter", "AlertDialog"),
    ...file("src/ui/sidebar.tsx", "Sidebar", "SidebarMenu", "SidebarMenuItem"),
    ...file("src/ui/table.tsx", "Tab", "Table", "TableRow"),
    ...file("src/ui/pickers.tsx", "DatePicker", "TimePicker"),
    ...file("lucide-react", "Cloud", "CloudRain"),
  ];
  const outline = (components: ReturnType<typeof hiddenLibraryComponents>) =>
    components.map((component) => [component.name, component.parts.map((part) => part.name)]);
  const listed = (contracts: ComponentContract[], options = {}) =>
    outline(groupLibraryComponents(contracts, options).flatMap((group) => group.components));

  it("folds a component's parts from the same file under it, one level deep", () => {
    expect(listed(all)).toEqual([
      ["Alert", ["AlertTitle"]],
      ["AlertDialog", ["AlertDialogFooter"]],
      ["DatePicker", []],
      ["Sidebar", ["SidebarMenu", "SidebarMenuItem"]],
      ["Tab", []],
      ["Table", ["TableRow"]],
      ["TimePicker", []],
      ["Cloud", []],
      ["CloudRain", []],
    ]);
    expect(buildProjectTree(groupLibraryComponents(all))[0]?.count).toBe(7);
  });

  it("folds the contents of a component's own folder under it", () => {
    const expected = [["Modal", ["CloseButton", "Footer", "ModalHeader"]]];
    expect(listed([
      ...file("src/ui/modal/index.tsx", "Modal"),
      ...file("src/ui/modal/footer.tsx", "Footer"),
      ...file("src/ui/modal/modal-header.tsx", "ModalHeader"),
      ...file("src/ui/modal/components/close-button.tsx", "CloseButton"),
    ])).toEqual(expected);
    expect(listed([
      ...file("src/ui/Modal/Modal.tsx", "Mod", "Modal"),
      ...file("src/ui/Modal/Footer/Footer.tsx", "Footer"),
      ...file("src/ui/Modal/Footer/FooterActions.tsx", "FooterActions"),
      ...file("src/ui/Modal/Header/index.tsx", "ModalHeader"),
    ])).toEqual([["Modal", ["Footer", "FooterActions", "Mod", "ModalHeader"]]]);
  });

  it("keeps components apart when their folder is not named after one of them", () => {
    const separate = (...contracts: ComponentContract[]) =>
      expect(listed(contracts).every(([, parts]) => parts!.length === 0)).toBe(true);
    separate(...file("src/ui/Card.tsx", "Card"), ...file("src/ui/CardList.tsx", "CardList"));
    separate(...file("src/app/app.tsx", "App"), ...file("src/app/theme-toggle.tsx", "ThemeToggle"));
    separate(...file("src/theme-provider/index.tsx", "ThemeProvider"), ...file("src/theme-provider/toggle.tsx", "Toggle"));
    separate(...file("src/pages/settings/index.tsx", "Settings"), ...file("src/pages/settings/row.tsx", "Row"));
    separate(...file("src/dashboard/Dashboard.tsx", "Dashboard"), ...file("src/dashboard/widgets/Chart.tsx", "Chart"));
  });

  it("finds parts through their component, after components that match themselves", () => {
    const search = (query: string) => outline(searchResults(groupLibraryComponents(all, { query }), query));
    expect(search("menuitem")).toEqual([["Sidebar", ["SidebarMenuItem"]]]);
    expect(search("ta")).toEqual([["Tab", []], ["Table", ["TableRow"]]]);
    expect(search("ti")).toEqual([["TimePicker", []], ["Alert", ["AlertTitle"]]]);
  });

  it("lists a component detected as a wrapper when its parts render UI", () => {
    const [item, media] = file("src/ui/item.tsx", "Item", "ItemMedia");
    const wrapper = { ...item!, role: "wrapper" as const };
    expect(listed([wrapper, media!])).toEqual([["Item", ["ItemMedia"]]]);
    expect(listed([wrapper, { ...media!, role: "wrapper" }])).toEqual([]);
  });

  it("hides parts along with their component, except those the user kept", () => {
    const sidebar = all.filter((entry) => entry.file.endsWith("sidebar.tsx"));
    const hidden = ["src/ui/sidebar.tsx#Sidebar"];
    expect(listed(sidebar, { visibility: { hidden } })).toEqual([]);
    expect(outline(hiddenLibraryComponents(sidebar, { hidden }))).toEqual([["Sidebar", ["SidebarMenu", "SidebarMenuItem"]]]);
    expect(listed(sidebar, { visibility: { hidden, shown: ["src/ui/sidebar.tsx#SidebarMenu"] } })).toEqual([["SidebarMenu", []]]);
  });
});
