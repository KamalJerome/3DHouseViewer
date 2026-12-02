# House Viewer

Upload floor plans, correct the detected layout, and explore the resulting house in 3D. The viewer reimplements the interaction set from [pspk001/home](https://github.com/pspk001/home) using geometry generated for the uploaded plans.

## Run

```sh
npm ci
npm run dev
```

- `npm run build` creates `dist/` for static hosting. Run `npm run preview` to test that build.
- `npm run build:standalone` creates `standalone/index.html`. Open that file in a WebGL 2 browser to use the viewer offline. Transfer the file with the included third-party notices when redistributing it.

The [GitHub Pages workflow](.github/workflows/pages.yml) builds the site on pushes to `main` and serves the standalone build as `House-3D-Viewer.html`. It uses GitHub Actions as the Pages publishing source.

## Import and review

1. Upload PNG, JPG, WebP, SVG, PDF, or a previously exported project JSON. Use [the sample floor plan](public/sample-floor-plan.svg) to try the flow.
2. Review the wall, opening, and room overlay. Images each become a level. PDF pages each become a level. Use **Add**, **Remove**, and the order controls to assemble only the relevant levels.
3. Enter the horizontal width and wall height in metres. Levels are centred by default. Use **Align levels** to position one level relative to the next. An unspecified width is estimated from the ground-floor width, which defaults to 12 m. Wall height defaults to 2.8 m.
4. Use **+**, **−**, and **Fit** to resize the plan. Choose **Pan** to drag the zoomed workspace. Use **Draw wall** to add a segment or fill part of an opening. With **Trim wall**, drag along the section to remove. **Erase** removes a whole item, and **Undo** restores the last edit.
5. Place doors and windows by dragging along a wall. You can also edit rooms, stairs, and the floor outline. Stairs run from the bottom endpoint to the top endpoint on the next level, so check where both ends land in the plans.
6. Choose **Open 3D viewer**. Use **Download project** to save the reviewed geometry and settings for later editing.

The browser detects straight horizontal and vertical strokes, guesses openings, and segments enclosed rooms. It reads text from supported SVG/PDF content and uses local English OCR for image labels. Clear, upright drawings with distinct wall strokes work best. Trace diagonal walls, missing lines, and unclear openings in the editor. The plan supplies the horizontal layout. Furniture, finishes, facade, wall heights, the roof, and sun direction use editable parameters or generic defaults where those details are unspecified. Exterior dimensions and room areas depend on the reviewed outline, scale, and wall placement.

Plans, OCR, geometry, and PNG export are processed on the device. The hosted app serves static code and assets. Project JSON contains the geometry and settings, and the source image is kept in the current browser session.

## Explore

| Control | Action |
| --- | --- |
| Exterior | Drag to orbit, scroll or pinch to zoom, right-drag or use two fingers to pan. |
| Dollhouse | Inspect the selected level from above with the walls cut away. |
| Plan | Pan and zoom the orthographic view of the selected level. |
| Walk | Drag to look, use WASD or arrows to move, hold Shift to run, or double-click the visible floor to walk there. Use the joystick on touch devices. Walls and furniture block movement. Drawn stairs connect storeys and the optional roof terrace. |
| Level and rooms | Switch storeys or the roof. Select a room from the list, a label, or the minimap to focus it and see its size, area, and finish. |
| Angle | Set front, left, back, right, or top. Reset returns to the default framing. |
| Wall cut and sun | Adjust section height or move the sun between 7:00 AM and 6:30 PM. |
| Display | Toggle room labels, furniture, or orbit rotation. The corners button hides panels. |
| Save PNG | Export the current model view as a high-resolution PNG. |

Keyboard shortcuts are **1–4** for views, **PgUp/PgDn** for levels, **L** for labels, **F** for furniture, **R** for rotation, and **Esc** to exit Walk or clear the selected room.

## Project JSON

The editor exports this format in metres. Coordinates are `[x, z]`. Positive x points right and positive z points toward the front. Floors are ordered from lowest to highest. A wall opening uses fractional distances along its parent wall. Room polygons may be concave. Each stair leads from its floor to the next floor or the optional roof. JSON can also assign an explicit room finish or override whether a wall is exterior.

```json
{
  "name": "Studio",
  "roof": true,
  "estimated": false,
  "floors": [
    {
      "name": "Ground floor",
      "height": 2.8,
      "outline": [[-3, -2], [3, -2], [3, 2], [-3, 2]],
      "walls": [
        {"a": [-3, -2], "b": [3, -2], "thickness": 0.18, "openings": [{"type": "window", "from": 0.25, "to": 0.65}]},
        {"a": [3, -2], "b": [3, 2], "thickness": 0.18, "openings": []},
        {"a": [3, 2], "b": [-3, 2], "thickness": 0.18, "openings": [{"type": "door", "from": 0.45, "to": 0.62}]},
        {"a": [-3, 2], "b": [-3, -2], "thickness": 0.18, "openings": []}
      ],
      "rooms": [{"name": "Studio", "type": "living", "anchor": [0, 0], "polygon": [[-2.9, -1.9], [2.9, -1.9], [2.9, 1.9], [-2.9, 1.9]]}],
      "stairs": []
    }
  ]
}
```
