/** Custom properties directly under these at-rules are global; `@media`, `@supports` and `@container` deliberately are not. */
export const GLOBAL_TOKEN_AT_RULES = new Set(["theme", "layer", "scope"]);

/**
 * A scoped rule is a theme table only when it has at least this many declarations and all of them
 * are custom properties. That admits theme tables on an application shell while keeping small
 * component-local variable blocks out of the global catalog.
 */
export const MIN_THEME_TABLE_DECLARATIONS = 8;
