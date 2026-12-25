import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createContractTasks } from "../../compiler/projectComponentContractsWorker.ts";
import { createComponentCatalog } from "./catalog.ts";
import { reactComponentFramework } from "./react.ts";
import { MAX_TYPE_AWARE_ROOTS, type ContractRunner } from "./typeAwareContracts.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** Runs the tasks in this process and notes them. */
function inProcess(overrides: Partial<ReturnType<typeof createContractTasks>> = {}) {
  const tasks = { ...createContractTasks(), ...overrides };
  const ran: Array<{ task: string; files: string[] }> = [];
  const run = async (task: keyof typeof tasks, ...args: unknown[]): Promise<unknown> => {
    const sources = args.at(-1) as ReadonlyArray<{ file?: string }>;
    ran.push({ task, files: sources.map(({ file }) => file ?? "") });
    // SAFETY: the catalog passes each task its own arguments.
    return (tasks[task] as (...values: unknown[]) => unknown)(...args);
  };
  return { ran, createContractRunner: () => ({ run, dispose: () => undefined }) as ContractRunner };
}

function catalogFor(root: string, runner = inProcess(), typeAware = false, warn: (message: string) => void = () => undefined) {
  return createComponentCatalog({ ...reactComponentFramework, createContractRunner: runner.createContractRunner }, {
    root: () => root,
    isHostSource: (file) => !relative(root, file).startsWith(".."),
    catalogPath: (file) => relative(root, file),
    warn,
  }, { typeAware });
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 500));

const BUTTON = 'export function Button({ tone }: { tone?: "primary" | "quiet" }) {\n  return <button data-tone={tone} />;\n}\n';

describe("createComponentCatalog", () => {
  it("reads every adapter source under the root and skips dependency and Nudge folders", async () => {
    const root = mkdtempSync(join(tmpdir(), "catalog-"));
    roots.push(root);
    write(root, "src/Button.tsx", BUTTON);
    write(root, "node_modules/pkg/Button.tsx", BUTTON);
    write(root, ".nudge/next/Button.tsx", BUTTON);
    const catalog = catalogFor(root);
    await catalog.readProject();
    expect(catalog.contracts().map((contract) => contract.componentId)).toEqual(["src/Button#Button"]);
  });

  it("reads a burst of loaded sources once, after it, and only those", async () => {
    const root = mkdtempSync(join(tmpdir(), "catalog-loaded-"));
    roots.push(root);
    write(root, "src/Unused.tsx", BUTTON);
    const runner = inProcess();
    const catalog = catalogFor(root, runner);
    const onChange = vi.fn();
    catalog.onContractsChanged(onChange);
    const file = join(root, "src/Button.tsx");
    catalog.observe(file, BUTTON.replace("tone", "to"));
    catalog.observe(file, BUTTON);
    expect(runner.ran).toEqual([]);

    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(runner.ran).toEqual([{ task: "readSources", files: [file] }]);
    expect(catalog.contracts().map((contract) => contract.componentId)).toEqual(["src/Button#Button"]);
    expect(catalog.isComplete()).toBe(false);

    const contracts = catalog.contracts();
    catalog.observe(file, BUTTON);
    catalog.observe(file, `${BUTTON}\n`);
    await settled();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(catalog.contracts()).toBe(contracts);
  });

  it("reads only what changed when the project is read again", async () => {
    const root = mkdtempSync(join(tmpdir(), "catalog-again-"));
    roots.push(root);
    write(root, "src/Button.tsx", BUTTON);
    const runner = inProcess();
    const catalog = catalogFor(root, runner);
    await catalog.readProject();
    expect(catalog.isComplete()).toBe(true);
    write(root, "src/Chip.tsx", BUTTON.replaceAll("Button", "Chip"));
    await catalog.readProject();
    expect(runner.ran.map(({ files }) => files)).toEqual([[join(root, "src/Button.tsx")], [join(root, "src/Chip.tsx")]]);
    expect(catalog.contracts()).toHaveLength(2);
  });

  it("warns once and keeps syntactic contracts when the type checker fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "catalog-types-"));
    roots.push(root);
    const warn = vi.fn();
    const typeContracts = vi.fn(() => { throw new Error("boom\nstack"); });
    const catalog = catalogFor(root, inProcess({ typeContracts }), true, warn);
    const file = join(root, "src/Button.tsx");
    catalog.observe(file, BUTTON);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    catalog.observe(file, BUTTON.replaceAll("Button", "Chip"));
    await vi.waitFor(() => expect(catalog.contracts().map((contract) => contract.name)).toEqual(["Chip"]));
    await settled();
    expect(typeContracts).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter(([message]) => String(message).includes("boom"))).toHaveLength(1);
  });

  it("goes by the source of a changed file that the type checker no longer covers", async () => {
    const root = mkdtempSync(join(tmpdir(), "catalog-cap-"));
    roots.push(root);
    const tasks = createContractTasks();
    const typeContracts = vi.fn((_: string, requests: Parameters<typeof tasks.typeContracts>[1]) =>
      requests.filter(({ file }) => /Button|Chip/.test(file)).flatMap(({ file, catalogPath }) =>
        tasks.readSources([{ file, catalogPath, code: BUTTON.replace("quiet", "typed") }])[0]!.contracts));
    const catalog = catalogFor(root, inProcess({ typeContracts }), true);
    const tones = () => catalog.contracts().map(({ file, props }) => [file, props[0]?.options]);
    const [button, chip] = ["src/deep/er/Button.tsx", "src/deep/er/Chip.tsx"];
    catalog.observe(join(root, button), BUTTON);
    catalog.observe(join(root, chip), BUTTON);
    await vi.waitFor(() => expect(tones()).toEqual([[button, ["primary", "typed"]], [chip, ["primary", "typed"]]]));

    for (let index = 0; index < MAX_TYPE_AWARE_ROOTS; index += 1) catalog.observe(join(root, `${index}.tsx`), "export {};");
    catalog.observe(join(root, button), BUTTON.replace("quiet", "bold"));
    await vi.waitFor(() => expect(typeContracts).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(tones()).toEqual([[button, ["primary", "bold"]], [chip, ["primary", "typed"]]]));
  });

  it("forgets sources a later reading no longer finds", async () => {
    const root = mkdtempSync(join(tmpdir(), "catalog-rescan-"));
    roots.push(root);
    write(root, "src/a/Button.tsx", BUTTON);
    write(root, "src/b/Chip.tsx", BUTTON.replaceAll("Button", "Chip"));
    const catalog = catalogFor(root);
    await catalog.readProject();
    expect(catalog.contracts()).toHaveLength(2);

    rmSync(join(root, "src/a"), { recursive: true });
    await catalog.readProject();
    expect(catalog.contracts().map((contract) => contract.componentId)).toEqual(["src/b/Chip#Chip"]);
  });

  it("keeps hand-written metadata ahead of what package types say", () => {
    const root = mkdtempSync(join(tmpdir(), "catalog-metadata-"));
    roots.push(root);
    const catalog = createComponentCatalog(reactComponentFramework, {
      root: () => root,
      isHostSource: () => true,
      catalogPath: (file) => relative(root, file),
      warn: () => undefined,
    }, {
      typeAware: false,
      componentMetadata: [{ componentId: "@ui/kit#Chip", name: "Chip", file: "@ui/kit", props: [], provenance: "typescript" }],
    });
    expect(catalog.contracts()).toEqual([
      { componentId: "@ui/kit#Chip", name: "Chip", file: "@ui/kit", props: [], provenance: "package-manifest" },
    ]);
  });
});
