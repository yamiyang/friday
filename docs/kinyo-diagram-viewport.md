# Kinyo diagram viewport proposal

Friday Chat displays an editable organization tree on a canvas. A team with six direct reports already exceeds the original dialog width. Wide or deep diagrams need a view that opens with every node visible, supports close inspection and preserves drag-and-drop behavior at different scales.

## Proposed component

Add a generic diagram viewport to Kinyo UI. The viewport has a finite screen rectangle and renders a scene in its own coordinate space. Consumers supply content bounds, edge painters and interactive nodes. Friday Chat would continue to supply the hierarchy, avatars and reparenting rules.

- Fit the visible scene to the viewport on demand. Expose reset, scale limits and an initial fit option.
- Pan by dragging the background or using the trackpad. Support pointer-anchored zoom and touch pinch.
- Expose coordinate conversion in both directions. Hit testing, pointer capture, accessibility focus and overlays should use the same transform.
- Keep viewport gestures separate from node gestures. Dragging a node must still deliver local coordinates and drop targets after pan or zoom.
- Keep large scenes usable by clipping or culling off-screen content. Preserve keyboard navigation and fit controls.

## Acceptance scenarios

1. Open a 1,500 by 900 scene in a narrow dialog. All nodes are visible at the initial fit.
2. Zoom over a node. Its point under the cursor stays fixed within one CSS pixel.
3. Pan with an empty region, then drag a node to another visible node. Hit testing and pointer capture continue to follow their rendered positions.
4. Resize the viewport and fit again. Visible content remains inside the new bounds and keyboard focus can move to off-screen nodes.

Friday Chat currently scales cards and connectors and offers a temporary horizontal navigation control in its tree component. A Kinyo implementation would replace that viewport code. The reusable tree layout and organization actions would stay in the application.
