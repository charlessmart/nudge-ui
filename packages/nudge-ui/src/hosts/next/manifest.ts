import {
  createNudgeUiClientManifest,
  type NudgeUiClientManifest,
  type NudgeUiRuntimeConfig,
} from "../../inspector/clientManifest.ts";
import { stylingSystemLabel } from "../../css/dialects/index.ts";
import { createProjectId } from "../../project/identity.ts";
import { NUDGE_UI_RELOAD_PATH } from "../../transport/index.ts";

export interface NudgeUiManifestInput {
  root: string;
  componentSheet?: boolean;
}

type MutableRuntime = Omit<
  NudgeUiRuntimeConfig,
  "tokenCatalog" | "tokens" | "tokenDiagnostics" | "componentContracts" | "tokenGeneration"
  | "stylingSystem" | "stylingDialects"
> & {
  stylingSystem: string;
  stylingDialects: NudgeUiRuntimeConfig["stylingDialects"];
  tokenCatalog: NudgeUiRuntimeConfig["tokenCatalog"];
  tokens: NudgeUiRuntimeConfig["tokens"];
  tokenDiagnostics: NudgeUiRuntimeConfig["tokenDiagnostics"];
  tokenGeneration: string;
  componentContracts: NudgeUiRuntimeConfig["componentContracts"];
};

export interface NudgeUiManifest extends Omit<NudgeUiClientManifest, "runtime"> {
  readonly runtime: MutableRuntime;
}

export interface NudgeUiTokenSnapshot {
  tokenCatalog: NudgeUiRuntimeConfig["tokenCatalog"];
  tokens: NudgeUiRuntimeConfig["tokens"];
  tokenDiagnostics: NudgeUiRuntimeConfig["tokenDiagnostics"];
  tokenGeneration: string;
  stylingDialects: NudgeUiRuntimeConfig["stylingDialects"];
}

export function nextjsProjectId(root: string): string {
  return createProjectId("nextjs", root);
}

export function buildManifest(input: NudgeUiManifestInput): NudgeUiManifest {
  const runtime: MutableRuntime = {
    projectId: nextjsProjectId(input.root),
    host: "nextjs-react",
    framework: "React",
    stylingSystem: stylingSystemLabel([]),
    stylingDialects: [],
    capabilities: { componentSemantics: true },
    tokenCatalog: [],
    tokens: [],
    tokenDiagnostics: [],
    tokenGeneration: "",
    componentContracts: [],
    ...(input.componentSheet ? { componentSheet: true } : {}),
  };
  return createNudgeUiClientManifest({
    runtime,
    reload: {
      endpoint: NUDGE_UI_RELOAD_PATH,
      strategy: "refresh-manifest",
    },
  });
}
