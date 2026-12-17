# The Courier

The swallow carries a turned page in its upper wing. The fork in its tail should stay open even at toolbar size. Keep it facing left, like the engraving on the site.

Both apps import [courier.css](courier.css). Use a decorative `<span className="courier" aria-hidden />` next to the name. Set its width and let the aspect ratio determine the height. The root theme selects the ink or paper version. Add `courier-small` at 16–24 px. At smaller sizes use the site favicon. Leave at least a quarter of the mark’s width clear on all sides.

For the web wordmark use Fraunces 520, optical size 105, softness 24 and wonky forms on. Set the bird to 1.32 em. Keep the name as live text.

The two square exports include their own backgrounds. The desktop icon also includes the outer transparent margin. To refresh them with librsvg, run these commands from the repo root.

```sh
rsvg-convert -w 1024 assets/brand/icon.svg -o apps/desktop/build/icon.png
rsvg-convert -w 64 assets/brand/favicon.svg -o apps/web/public/icon.png
```

Check the installer icon, the welcome screen, the vault switcher and both site themes. Refresh the tour screenshots and sharing image when the artwork changes.
