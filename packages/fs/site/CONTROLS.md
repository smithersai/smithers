# Grove controls

[Try the gallery](https://grovefs.org/components/) or build the site as described in [README.md](README.md) and open /components/ on that server. No sign-in, model, Git access, pairing or account is involved. Static assets are required on first load. All examples work in memory after load. The sample meter and file rows never read a real project. Reload to reset.

## Source and inventory

The painted surface comes from [controls.css](controls.css). The build includes the homepage leaf and twig SVGs in the workspace stylesheet. It loads no additional image for each button. Use Newsreader italic for titles, Geist for actions and Geist Mono for paths. Use the named color, spacing, hit size, contour and motion tokens in the stylesheet. Keep text and hit boxes stationary. Restrict movement to the decoration and honor reduced motion.

| Surface | Components to exercise |
| --- | --- |
| Workspace entry | Primary folder action, Advanced disclosure, labeled public repository input, secondary submit, status |
| Branch toolbar | Secondary actions, branch selector, naming field, validation, submit and recovery |
| Browser editor | Search, file rows, empty state, editable text and download availability |
| App bar | Navigation, tab storage summary and breakdown, connection state |
| Guided tour | Existing painted CTA, connection dialog, close action, caption and confirmation controls |
| Gallery examples | The shared controls plus choices, toggle switches, panels, tabs, menus, tooltip, dialog, progress, example data table and recovery |

The app bar, tour and connection flow retain their own layout and behavior. The standalone [gallery](components.mjs) exercises [the same DOM factories](controls.mjs) as the editor. Examples of future uses of primitives do not enable new product features.

## Usage

```js
import { button, disclosure, field, input, selector, validation } from "./controls.mjs"

const pick = button("Choose a folder", openPicker, "", { variant: "primary" })
const repo = input("Public GitHub repository", { placeholder: "owner/repository" })
const source = disclosure("Advanced", field("Public GitHub repository", repo))
const open = button("Open repo", null, "", { type: "submit" })
const branches = selector("Select branch", ["main"])
validation(repo, "Enter the repository owner and name.", errorRegion)
```

Pass visible labels as text. Give every icon action an accessible name. Use a native form for submit and a native details element for disclosure. Supply an existing live region to validation and clear it on correction. Keep private input out of messages. Use disabled for unavailable actions and aria-busy for work in progress. Use the native dialog and popover APIs for dismissal and focus return. Menus use a group of actions with normal Tab order. Arrow keys, Home and End also work. Tabs use roving focus with automatic activation.

[The storage meter](../docs/storage.md) is rendered from the same markup in portal.html and storageMeter function on both surfaces. A real workspace passes current Storage totals. The gallery explicitly passes a fixture. Use one meter per page.

Run components.spec.mjs and workspace.spec.mjs through the site's Playwright config. Compare 1280 × 780, 390 × 780 and 320 × 568 screenshots, expanded and collapsed, with and without reduced motion. Check keyboard, hover, active, disabled, invalid, focus and recovery states in the browser before native handoff. Document the build commit and any necessary platform adaptations.
