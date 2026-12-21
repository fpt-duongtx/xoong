// @ts-check
/**
 * The names of xoong's declarative HTML syntax. `xoong check` validates against these lists and
 * llms.txt documents them; a test keeps the runtime (data/src/view.js) and both in step.
 */

/** Attributes understood inside <xo-view>. */
export const XO_ATTRIBUTES = ['xo-each', 'xo-if', 'xo-click', 'xo-submit', 'xo-body', 'xo-keep', 'xo-param', 'xo-refresh', 'xo-optimistic', 'xo-select', 'xo-selected', 'xo-with', 'xo-confirm', 'xo-notice', 'xo-then', 'xo-add', 'xo-remove', 'xo-move', 'xo-drag', 'xo-t', 'xo-define', 'xo-use', 'xo-src', 'xo-srcset'];

/** Custom elements shipped by xoong. */
export const XO_ELEMENTS = ['xo-view'];

/** Attributes of @xoong/core that work on any element. */
export const XO_CORE_ATTRIBUTES = ['xo-inview', 'xo-can', 'xo-can-else', 'xo-from', 'xo-primary']; // xo-can and xo-can-else: ADR-0024, handled by @xoong/auth on any element; xo-from and xo-primary: ADR-0019, read by the renderer of @xoong/ssr, not by the browser

/** Attributes and elements that come with @xoong/ui (the admin set). */
export const XO_UI_ATTRIBUTES = ['xo-open', 'xo-close', 'xo-confirm-title', 'xo-confirm-ok', 'xo-confirm-cancel', 'xo-confirm-kind', 'xo-route', 'xo-layout', 'xo-outlet', 'xo-guard', 'xo-current'];
export const XO_UI_ELEMENTS = ['xo-table', 'xo-form', 'xo-dialog', 'xo-toast', 'xo-router', 'xo-pager'];

/** The layout elements of @xoong/ui's xoong.css: no script, they are drawn by CSS from their attributes. */
export const XO_LAYOUT_ELEMENTS = ['xo-stack', 'xo-row', 'xo-grid', 'xo-center'];

/** Attributes and elements of @xoong/controls and @xoong/richtext. */
export const XO_CONTROL_ATTRIBUTES = ['xo-tab', 'xo-menu-trigger', 'xo-tooltip', 'xo-tooltip-delay', 'xo-tooltip-placement', 'xo-consent-open'];
export const XO_CONTROL_ELEMENTS = ['xo-tabs', 'xo-menu', 'xo-combobox', 'xo-tags', 'xo-richtext', 'xo-carousel', 'xo-switch', 'xo-date', 'xo-time', 'xo-slider', 'xo-stepper', 'xo-password', 'xo-copy', 'xo-image', 'xo-theme-toggle', 'xo-accordion', 'xo-popover', 'xo-consent', 'xo-file', 'xo-command', 'xo-chart', 'xo-range-slider', 'xo-segmented', 'xo-split-button', 'xo-textarea', 'xo-stat', 'xo-otp', 'xo-avatar', 'xo-avatars', 'xo-progress', 'xo-spinner', 'xo-steps', 'xo-inline-edit', 'xo-drawer', 'xo-breadcrumb', 'xo-alert', 'xo-skeleton', 'xo-tree', 'xo-color', 'xo-rating', 'xo-offline-status'];
