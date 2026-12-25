import { markModule } from "../../compiler/index.ts";
import type { ComponentFrameworkAdapter } from "./adapter.ts";
import { reactComponentFramework } from "./react.ts";

export const REACT_NATIVE_PRIMITIVE_MODULES: readonly string[] = ["react-native", "react-native-web"];

export function createReactNativeComponentFramework(
  primitiveModules: readonly string[] = REACT_NATIVE_PRIMITIVE_MODULES,
): ComponentFrameworkAdapter {
  return {
    ...reactComponentFramework,
    label: "React Native",
    // Metro has no sheet entry yet; the library lists components but opens no sheets.
    sheetModule: null,
    primitiveModules,
    instrument(code, id, root, options) {
      return markModule(code, id, root, { ...options, primitiveModules });
    },
  };
}

export const reactNativeComponentFramework = createReactNativeComponentFramework();
