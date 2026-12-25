export const REACT_COMMITS = "nudge-ui.react-commits";

/**
 * React reports to the hook its DevTools use, if that is there before React loads. This runs first, so that the
 * inspector can start later and still know every renderer and every tree drawn so far. It extends a hook that is
 * already there and never replaces it.
 */
export const REACT_RENDERER_CAPTURE_SCRIPT = [
  "(function(w){",
  `var h=w.__REACT_DEVTOOLS_GLOBAL_HOOK__,key=Symbol.for("${REACT_COMMITS}");`,
  "if(!h){var n=0;h=w.__REACT_DEVTOOLS_GLOBAL_HOOK__={renderers:new Map(),supportsFiber:true,",
  "inject:function(i){var id=n++;h.renderers.set(id,i);return id},",
  "onScheduleFiberRoot:function(){},onCommitFiberRoot:function(){},onCommitFiberUnmount:function(){}}}",
  "if(h[key]||typeof h.inject!=='function'||!(h.renderers instanceof Map))return;",
  "var c=h[key]={roots:new Map(),listeners:new Set(),count:0},inject=h.inject,commit=h.onCommitFiberRoot;",
  "h.inject=function(i){var id=inject.apply(this,arguments);if(!h.renderers.has(id))h.renderers.set(id,i);return id};",
  "h.onCommitFiberRoot=function(id,root){",
  "if(typeof commit==='function')commit.apply(this,arguments);",
  "c.count+=1;if(root.current&&root.current.child)c.roots.set(root,id);else c.roots.delete(root);",
  "c.listeners.forEach(function(l){l(root)})}",
  "})(window);",
].join("");

/** For pages whose head no host could fill. React must not have loaded yet, or there is nothing left to capture. */
export function captureReactRenderers(): void {
  const script = document.createElement("script");
  script.textContent = REACT_RENDERER_CAPTURE_SCRIPT;
  document.head.append(script);
  script.remove();
}
