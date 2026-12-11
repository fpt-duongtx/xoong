# Controls (`@xoong/controls`)

Accessible controls that every admin and form needs, as custom elements in the Light DOM with plain CSS. The package has no dependency except
`@xoong/core`, so it can be used with or without `@xoong/ui`. What is business-specific (media pickers, block editors, a language switcher with
badges) is built by the application on top of these and on `XoControl`.

```js
import '@xoong/controls';   // registers every element; or import one: '@xoong/controls/tabs'
```
```html
<link rel="stylesheet" href="/@xoong/controls/controls.css">  <!-- optional; one @layer, uses the --xo-* tokens of @xoong/ui with fallbacks -->
```

## `<xo-tabs>`

```html
<xo-tabs label="Article" value="seo">
  <section xo-tab="General">...</section>
  <section xo-tab="SEO" id="seo">...</section>
</xo-tabs>
```

The WAI-ARIA tabs pattern with automatic activation: Left and Right (wrapping), Home and End move and select; only the selected tab is in the tab order.
`xo-tab` is the label, the section `id` is the key (its position without one); `value` selects, `tabs.select(key)` too; `xo-tab-change` fires with `{ value }`.

Panels are hidden, not removed, so their form controls stay in the form. In a `<form xo-submit>`, when a field on another tab is invalid, the form fires
`xo-reveal` and the tab that holds the field is selected before the focus moves there. A tab whose panel has an `aria-invalid="true"` control gets `data-invalid`.

## `<xo-menu>` and `xo-tooltip`

```html
<xo-menu label="Row actions">
  <button xo-menu-trigger>Actions</button>
  <button xo-click="POST /users/{id}/disable">Disable</button>
  <a href="/users/{id}">Open</a>
</xo-menu>

<button xo-tooltip="Save the draft" aria-label="Save">&#128190;</button>
```

The menu button pattern: click, Enter, Space or ArrowDown opens (ArrowUp opens on the last item); arrows wrap, Home and End jump, a letter jumps to the next
item that starts with it, Escape closes (wherever the focus is) and returns to the trigger, Tab closes. Choosing an item closes the menu and runs the item as it is
(`xo-click`, a link, a handler). The list is drawn in the **top layer** when the browser has the Popover API, so a table cell or a scroll area never clips it; the
position is set through the CSS object model, which a strict CSP allows. `xo-menu-open` and `xo-menu-close` fire on the element.

An `<hr>` between items is a divider (`role="separator"`, skipped by the arrow keys); an `<a>` is an item like a button, so "Build your own theme" can be a link at the end of a choice menu.

**A choice menu** (a palette, a sort order, a language): give the items a `value` and the menu a `value`. The items become `menuitemradio` with `aria-checked` (a check mark in the default style), choosing one sets the menu's `value` (an attribute, so CSS can read it, and you can set it from a saved preference) and fires `xo-menu-select` with `{ value }`; choosing the current one fires nothing.

```html
<xo-menu label="Palette" value="calm">
  <button xo-menu-trigger>Palette</button>
  <button value="calm">Calm</button><button value="ember">Ember</button>
</xo-menu>
```

`xo-tooltip` shows a short description after a delay on hover and at once on keyboard focus; it hides on leave, blur, Escape, a press, or when its element is removed,
disabled or scrolled out of view, and the pointer may move onto it (WCAG 1.4.13). It adds its id to `aria-describedby` while shown (an author's own ids stay). It is a
description, not the accessible name: an icon-only button still needs `aria-label`.

```html
<body xo-tooltip-delay="600">                                   <!-- the delay for the page; on a container for what is in it; on one element for it -->
  <button xo-tooltip="Delete" aria-label="Delete">Delete</button>
  <button xo-tooltip="Save" xo-tooltip-placement="bottom" xo-tooltip-delay="0">Save</button>
```

* **The element is not changed.** No wrapper, no child, no class. One shared `<div role="tooltip" class="xo-tooltip">` is drawn `position: fixed` in the top layer
  (Popover API), so an `overflow: hidden` ancestor does not clip it. It flips to the other side at the edge of the viewport and follows a scroll.
* **Delay.** 400 ms by default; `0` shows at once. `xo-tooltip-delay="ms"` on the element or on any ancestor (the nearest wins), or `tooltip.delay = ms` from script
  (`import { tooltip } from '@xoong/controls'`). Moving to the next hinted element within 300 ms of a hint closing shows it at once. Keyboard focus is always at once.
* **Placement.** `xo-tooltip-placement` (element or ancestor): `top` (default), `bottom`, `left`, `right`.
* **Focus from a click or a tap does not show it** (only keyboard focus does), and touch has no hover: a tap shows nothing.
* **Inside a modal `<dialog>`.** A modal is in the top layer and the page behind it is inert, so a hint kept in `<body>` would be covered or unreachable. While the hint
  describes an element in an open dialog, the shared hint element is placed in that dialog (the hinted element is untouched) and returns to `<body>` for any other element.
  The first Escape closes the hint only; the second closes the dialog.

## `<xo-combobox>` and `<xo-tags>`

```html
<xo-combobox name="author" label="Author" placeholder="Choose">
  <option value="1">Ada Lovelace</option>
  <option value="2">Grace Hopper</option>
</xo-combobox>
<xo-combobox name="topics" multiple>...</xo-combobox>
<xo-tags name="keywords" placeholder="Add a keyword"></xo-tags>
```

Both are `XoControl`s: they have `name`, `required`, `disabled`, `value`, validity, `dirty` and `touched`, and they work in `<form xo-submit>` like a native field. The value is a
string, or an array of strings with `multiple` and for `<xo-tags>`.

* **Options:** `<option>` children (`selected` sets the start value), or `el.options = ['a', { value: 'b', label: 'B', disabled: true }]`, or the field's schema: `enum` for a single
  choice, an array of an `enum` for several.
* **From the API:** `options-op="listCategories" option-value="id" option-label="name.en"` (needs `@xoong/data/view`). The operation is a GET (an operationId or `/path`); `p-<name>` attributes are its parameters, as on `<xo-view>`. The list is the response or its `items` (or `data`); the two paths default to `value`/`id` and `label`/`name`. The options come from the shared cache, so a mutation of that list (a category added elsewhere on the page) refreshes them, and chips show the labels of a saved value.
* **`creatable`** lets the person add a value that is not in the list. **`remote`** leaves the filtering to you: listen to `xo-search` (`detail.query`) and set `el.options`.
* **Keys:** ArrowDown and ArrowUp open and move (the focus stays in the input, `aria-activedescendant` follows), Enter picks, Escape closes, Backspace on an empty field removes the
  last chip; in `<xo-tags>` Enter or a comma adds the typed text and leaving the field commits it. Enter never submits the form while the list is open.
* The inner field's own `input` and `change` events do not leave the control; the control fires its own, like any `XoControl`.
* Style `.xo-chip`, `.xo-combobox-list [role=option]`, `.xo-active`.

### In a generated form

The `<xo-form>` generator draws a control for any node with a `widget` hint that is a tag name, and gives it its `schema`, `hints` and the form model. For an array or object node
the control replaces the row editor:

```json
{ "fields": { "Page.topics": { "widget": "xo-combobox" }, "Page.keywords": { "widget": "xo-tags" }, "Page.role": { "widget": "xo-combobox" } } }
```

or `x-xoong-widget: xo-tags` in the OpenAPI document.

## More controls

Each is its own entry point (`@xoong/controls/accordion`, ...) and is registered by `import '@xoong/controls'`. Form controls are `XoControl`s: `name`, `value`, `required`, `disabled`, validity, dirty/touched, reset.

| Element | What it is | Value / events |
|---|---|---|
| `<xo-switch name label checked size="sm" busy>` | One setting on or off (ARIA switch) | boolean; `input`, `change` |
| `<xo-date name label min max range week-start>` | Date field with a calendar popover; typing works; arrows, PageUp/Down, Home/End, Escape | `YYYY-MM-DD`, with `range` `{ start, end }`; `change` |
| `<xo-time name label step min max>` | Hour and minute selects | `HH:mm`; `change` |
| `<xo-slider name label min max step labels>` | Native range with the filled track; `labels="Low,Medium,High"` for screen readers | number; `input`, `change` |
| `<xo-stepper name label min max step>` | Number with minus/plus, spinbutton semantics, clamped | number; `change` |
| `<xo-password name label autocomplete>` | Password field with a show/hide button (`aria-pressed`) | string |
| `<xo-copy value label>` | Read-only value with Copy, then "Copied" | `copied` |
| `<xo-file name accept max-size multiple hint>` | Drop zone and file input, thumbnail, Remove, `el.progress = 0.4` | `File` (array with `multiple`); `xo-file-reject` `{ file, reason }` |
| `<xo-accordion single>` | Native `<details>` as an accordion; arrows move between summaries | `xo-accordion-change` |
| `<xo-popover anchor label>` | Panel opened by the button before it; Escape and outside click close it | `open()`, `close()`; `xo-popover-open`, `xo-popover-close` |
| `<xo-command shortcut label>` | Command palette (Ctrl/Cmd+K): children are the commands (`data-group`, `data-value`) | `xo-command-run` `{ value, label }` |
| `<xo-chart type="bar\|line" label unit data>` | Bar or line chart from data, plus a table of the same numbers; bars are focusable | `el.rows = [...]` |
| `<xo-consent categories storage>` | Cookie consent bar that remembers the choice; `xo-consent-open` on any element shows it again | `el.choices`; `xo-consent` |
| `<xo-range-slider name label min max step value="20,70">` | Two native range inputs on one track; thumbs cannot cross | `[min, max]`; `change` |
| `<xo-segmented name label multiple clearable>` | Buttons where one (or several) is chosen: `<button value>` children, `aria-pressed` | string or array; `change` |
| `<xo-split-button more>` | Main button (first child) and a menu of the other children | the children's own clicks |
| `<xo-textarea name label maxlength rows>` | Textarea with a counter and a thin progress bar; over the limit it is invalid, text is kept | string |
| `<xo-stat label value delta delta-label series trend>` | KPI tile: value, change with arrow and sign, sparkline | none |
| `<xo-otp name label length>` | One box per digit; paste splits; Backspace goes back | digit string; `complete` |
| `<xo-inline-edit name value label>` | Text renamed in place: Enter saves, Escape cancels | string; `save`, `cancel` |
| `<xo-avatar name src size status>`, `<xo-avatars max>` | Initials or a picture; a stack with a "+N" badge | none |
| `<xo-progress value max label thin>`, `<xo-spinner label size>` | Progress bar (indeterminate without `value`), loading spinner | none |
| `<xo-steps current label>` | Progress through a flow; the children are the titles; `aria-current=step`, a check on done steps | none |
| `<xo-drawer heading label side="end\|start" size="sm\|md\|lg" dismiss>` | Side sheet on a modal `<dialog>`; `xo-open="#id"`, `xo-close`, Escape; header and `slot="footer"` pinned, body scrolls | `show()`, `close(value)`, `open()` |
| `<xo-breadcrumb label items max>` | Trail of `<a>` children or JSON `items`; last is `aria-current=page`; middle folds into an "..." menu | none |
| `<xo-alert kind="info\|success\|warning\|danger" heading dismissible live>` | Inline banner (the kit's `.notice`); `slot="action"`; `role=alert` for warning and danger | `xo-dismiss` |
| `<xo-skeleton lines shape="text\|circle\|rect" width height label>` | Loading placeholder, hidden from screen readers with one "Loading" status | none |
| `<xo-tree label data selectable multiple expanded selected>` | WAI-ARIA tree: nested `<ul>` or JSON; arrows, Home/End, `*`, type-ahead; checkboxes with a mixed parent | `selected`, `setChildren(id, nodes)`; `xo-tree-select`, `xo-tree-toggle`, `xo-tree-load` |
| `<xo-color name label alpha swatches>` | Swatch button, native picker, validated hex field, presets | `#rrggbb` (`#rrggbbaa` with `alpha`); `input`, `change` |
| `<xo-rating name label max half clearable>` | Stars as native radios; hover preview; Delete clears | number 0 to `max`; `input`, `change` |
| `<xo-theme-toggle storage>` | Light/dark switch: sets `data-theme` on `<html>`, saved, follows the system until chosen | `xo-theme-change` `{ theme }` |

Put this in the `<head>` before the first paint so the saved theme does not flash: `try { const t = localStorage.getItem('xoong-theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch {}`

## `<xo-image>`

An image that loads lazily, keeps its space and has a placeholder and an error state. `alt` is required (`alt=""` for decoration; `xoong check` warns, XO242).

```html
<xo-image src="/img/cover.jpg" alt="The harbour at dusk" width="1200" height="800"></xo-image>
<xo-image src="{cover.url}" alt="{cover.alt}" ratio="16/9" fit="cover" fallback="/img/none.svg"
          srcset="/s.jpg 480w, /l.jpg 1200w" sizes="(min-width: 60rem) 50vw, 100vw"></xo-image>
<xo-image src="/hero.jpg" alt="" priority></xo-image>
```

| You want | Use |
|---|---|
| No layout jump | `width` + `height`, or `ratio="16/9"`: the box is sized before the picture arrives |
| Lazy loading | the default (`loading="lazy"`, `decoding="async"`); `priority` for the one image above the fold (eager, high fetch priority) |
| Responsive sources | `srcset` and `sizes`, passed to the img |
| How it fills the box | `fit="cover"` (default) or `contain`; `position="top"` |
| A broken image | `fallback="/img/none.svg"` is tried once, then the alt text is shown in the box |

`data-state` is `empty`, `loading`, `loaded` or `error`; style it, for example `xo-image[data-state="loading"]` is the skeleton. A `src` that changes (in an `<xo-view>`) loads again. `load` and `error` are re-fired on the element (they do not bubble). Fit and position are set with the custom properties `--xo-image-fit` and `--xo-image-position`, through the CSS object model, so a strict CSP is fine.

## `<xo-carousel>`

A row of slides you move through: cards, a banner, testimonials, a gallery. The slides are its children.

```html
<xo-carousel label="Services" items="3" counter>
  <article>...</article>
  <article>...</article>
</xo-carousel>
```

It is built on the platform: the slides sit in a scroll container with CSS scroll snap, so touch swiping, the wheel, momentum and keyboard scrolling are the browser's own, and the buttons only ask the container to scroll. It follows the WAI-ARIA carousel pattern: a region with `aria-roledescription="carousel"`, slides as groups ("2 of 5"), labelled previous and next buttons, and, when it plays by itself, a pause button, a pause while the pointer or the focus is inside and no movement under `prefers-reduced-motion`. Slides completely out of view are `inert`, so Tab never lands on something that is not on screen; a slide that peeks stays usable.

| Form | How |
|---|---|
| Cards, several at a time | `items="3"`, or `--xo-carousel-items` in CSS with media queries; `counter`; the gap is `--xo-carousel-gap` |
| Banner, testimonials | one slide (the default), `dots`, `autoplay="6000"`, `loop` |
| Peek | `items="1.15"` |
| Responsive settings | `--xo-carousel-items`, `--xo-carousel-gap` and `--xo-carousel-autoplay` (milliseconds, `0` stops it) are read from the style, on connect and when the carousel resizes: set them in media or container queries. The attribute is the default; the CSS property wins when it is set |
| Gallery with thumbnails | `dots`, and `data-thumb="url"` on a slide gives that picture to its button |
| Slides from data | `xo-each` on the slide, inside an `<xo-view>`; the carousel follows its children |

`index` is the first visible slide; `next()`, `prev()`, `goTo(i)`, `play()` and `pause()` move it, and `xo-carousel-change` fires with `{ index, count }`. Keys on the scroll area: Left and Right, Home and End. `no-arrows` hides the arrows; `loop` makes Next at the end return to the first slide (a rewind, not a copy of the slides).

Not included on purpose: crossfade and 3D styles, an endless loop made of cloned slides, and a continuously scrolling logo strip. They need a different mechanism than scroll snap, and the last two are hard for keyboard and screen reader users (a CSS animation does the logo strip well). Style `.xo-carousel-track`, `.xo-carousel-controls`, `.xo-carousel-dots`, `.xo-carousel-count`.

## Building elements for your own package

The pieces a package of widgets (a media library, a block editor) usually needs:

* **Children are not there yet.** The parser connects an element before its children exist. `await this.ready()` in `connected()` resolves when they can be read (at once for an element made after load).
* **Props are attribute to property.** Setting `el.value = x` changes the signal, not the attribute; call `setAttribute('value', x)` when CSS or a test should see it (the controls here do).
* **Dynamic style under a strict CSP.** `style="..."` is blocked, so a template binds the CSS object model: `html\`<div style:--x=${() => v.value} style:width=${() => w.value}></div>\`` (a `null` removes the property). Write property names in lower case.
* **A dialog that returns a result.** `const answer = await dialog.open()` resolves when it closes, with the `returnValue`: `<button xo-close value="done">`, `dialog.close('done')`, or an empty string for Escape and Cancel.
* **The form model.** `form.model` exists once the binder attached; the form fires `xo-form-ready` (`detail: { model }`) at that moment, and a child control that needs the model listens for it (and reads `form.model` if it connected later).
* **Words of your package.** Ship `text('rainlet.crop.title', 'Crop')` in the code (the English default needs nothing else), and register translations under your own prefix with `addMessages('vi', { 'rainlet.crop.title': 'Cắt ảnh' })` from `@xoong/i18n`; `xoong i18n extract` lists the keys.
* **Tooling.** `xoong check` and the editor data know the `xo-*` syntax. Elements of other prefixes (`rl-*`) are left alone: no false errors, and no completion for them yet.

## Languages

Strings (`Remove {label}`, `No results`, `Add "{value}"`) are `xoong.controls.*` keys of the built-in catalog (Vietnamese included).
